import { maxSeasonRounds, validatePrompt } from '@movie-league/core'
import { getSeason, getSeasonLeagueId, setPlannedPrompts } from '@movie-league/db'
import { getDb } from '@/lib/db'
import {
  badRequest,
  badRequestFrom,
  conflict,
  forbidden,
  isUuid,
  notFound,
  ok,
  readJsonBody,
} from '@/lib/api/respond'
import { resolveSeason, serialiseSeason } from '@/lib/api/seasons'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * The commissioner rewording the rest of the season.
 *
 * `planned_prompts` holds prompts for rounds that have not been written yet -- rounds
 * materialise one at a time, so there is no row to put round 5's question on in
 * January. See `packages/db/src/schema.ts` for why it is a queue and not a column per
 * round, and DECISIONS.md for the phase-derivation trap that rules the alternative out.
 *
 * **This can only ever change a round nobody has seen.** A round that exists owns its
 * own prompt and is edited through `PATCH /api/rounds/:id`, which refuses once the
 * round has opened -- "rewriting it would change the question after the answers". The
 * queue is strictly ahead of that boundary, which is what makes a whole-list write safe
 * here where it would not be there.
 *
 * The whole list at once, and not one entry: every finalisation pops the head, so an
 * index into this queue means something different next month. A commissioner editing
 * "the rest of the season" is looking at the list, and the list is what they send back.
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params
  if (!isUuid(id)) return notFound()

  // Reached through the season so a non-member gets the same 404 as everywhere, before
  // anything about this season is read back to them.
  const leagueId = await getSeasonLeagueId(getDb(), id)
  if (!leagueId) return notFound()

  const resolved = await resolveSeason(leagueId)
  if (!resolved.ok) return resolved.response
  if (!resolved.context.actorIsCommissioner) {
    return forbidden('Only the commissioner can change the rounds ahead.')
  }

  const season = await getSeason(getDb(), id)
  if (!season) return notFound()
  // A finished season has no rounds left to word, and writing a queue onto one would
  // leave rows nothing will ever read. 409 rather than 400: the request is fine, the
  // season is in a state that refuses it.
  if (season.status !== null) {
    return conflict('season_over', 'This season has finished.')
  }

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const sent = body.plannedPrompts
  if (!Array.isArray(sent) || sent.some((one) => typeof one !== 'string')) {
    return badRequest('plannedPrompts must be a list of strings.')
  }

  /**
   * The queue the client was looking at when it started editing.
   *
   * Required, not optional. Finalisation is lazy and fires on any member's page load,
   * so the head of this queue can be taken between the render that filled the form and
   * the Save that submits it -- and a blind write would put a prompt the league has
   * just played back at the front. See `setPlannedPrompts`.
   */
  const expected = body.expectedPrompts
  if (!Array.isArray(expected) || expected.some((one) => typeof one !== 'string')) {
    return badRequest('expectedPrompts must be the list of prompts you were shown.')
  }

  const queued = dropTrailingBlanks(sent as string[])

  // The same ceiling the season POST enforces, which this route was missing: a season
  // cannot run past `maxSeasonRounds`, so neither can a plan for one. Without it the
  // route whose whole job is editing this array would accept an unbounded text[].
  if (queued.length > maxSeasonRounds - 1) {
    return badRequest(`A season runs to at most ${maxSeasonRounds} rounds.`)
  }
  // A blank with a worded round after it is refused rather than closed up: the queue is
  // positional, so dropping round 3's gap would move round 4's prompt onto round 3 and
  // hand back a season worded one round out of step with the one that was sent.
  if (queued.some((one) => one.trim().length === 0)) {
    return badRequest('A round cannot be left blank with a worded round after it.')
  }

  let prompts: string[]
  try {
    prompts = queued.map(validatePrompt)
  } catch (error) {
    return badRequestFrom(error)
  }

  const result = await setPlannedPrompts(getDb(), id, prompts, expected as string[])

  // Four outcomes, each with its own answer. They come back as a result rather than as
  // exceptions because three of them are ordinary states a client has to render
  // differently -- and because catching one error class for all of them meant a season
  // deleted under the request was reported as "the rounds ahead changed", a sentence
  // about something that did not happen.
  if (result.outcome === 'no_such_season') return notFound()
  if (result.outcome === 'season_over') {
    return conflict('season_over', 'This season has finished.')
  }
  if (result.outcome === 'moved_on') {
    // The compare-and-swap lost. 409 rather than 400: nothing about the request was
    // malformed, the season simply moved on underneath it. Reload rather than retry --
    // a retry would carry the same stale list and overwrite the same way.
    return conflict('prompts_moved_on', 'The rounds ahead changed. Reload and try again.')
  }

  return ok({ season: serialiseSeason(result.season) })
}

/**
 * Everything up to the last non-blank entry. The form renders a field per unwritten
 * round whether or not it has been filled in, so "I have thought three rounds ahead"
 * arrives as three prompts and three empty strings.
 */
function dropTrailingBlanks(values: readonly string[]): string[] {
  let end = values.length
  while (end > 0 && (values[end - 1] ?? '').trim().length === 0) end -= 1
  return values.slice(0, end)
}
