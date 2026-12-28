import { validateLeagueName, validateSeasonSettings } from '@movie-league/core'
import { listSeasons, SeasonError, startSeason } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import {
  badRequest,
  badRequestFrom,
  conflict,
  created,
  forbidden,
  readJsonBody,
  stringField,
} from '@/lib/api/respond'
import { ok } from '@/lib/api/respond'
import { resolveRoster } from '@/lib/api/roster'
import { resolveSeason, serialiseCurrentRound, serialiseSeason } from '@/lib/api/seasons'
import { buildStandings } from '@/lib/api/standings'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * Every season this league has played, newest first, each with its final table.
 *
 * **Not in SPEC.md § API outline**, which lists only the POST below. PLAN.md M8 asks
 * for a "past-seasons archive" and an archive needs a read, so SPEC.md is amended
 * rather than the route being smuggled in. It sits here rather than as a field on
 * `GET /api/leagues/:id` because the league page wants one table and this grows by one
 * every few months.
 *
 * Nothing is withheld that is not withheld elsewhere: a finalised round's results are
 * public to the league the moment they are written, and `buildStandings` reads nothing
 * but `round_results`. A non-member gets 404 from `resolveRoster`, as everywhere.
 */
export async function GET(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRoster(id)
  if (!resolved.ok) return resolved.response

  // Resolved for its side effect: this is a read that needs results, so it finalises a
  // round whose voting has closed before the tables below are built. Without it the
  // archive can show a season one round staler than the league page does, which is
  // precisely the "every read of a closed round finalises it" claim failing quietly.
  await resolveSeason(id)

  const db = getDb()
  const seasons = await listSeasons(db, id)

  return ok({
    seasons: await Promise.all(
      seasons.map(async (season) => ({
        ...serialiseSeason(season),
        endedAt: season.endedAt === null ? null : season.endedAt.toISOString(),
        championIds: season.championIds,
        standings: await buildStandings(db, season),
      })),
    ),
  })
}

/**
 * Configure and start a season. The moment round 1 opens is the moment the roster and
 * drop-lowest lock, so this is also where a league stops being editable.
 *
 * SPEC.md § API outline: "Round 1 opens for submissions IMMEDIATELY unless `opens_at`
 * is given". M4 does not accept one -- there is no UI for scheduling a season into the
 * future, and a parameter nothing sends is a parameter nothing tests. The query layer
 * takes `opensAt`, so adding it later is a field, not a redesign.
 */
export async function POST(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveSeason(id)
  if (!resolved.ok) return resolved.response

  const { league, actorIsCommissioner } = resolved.context
  if (!actorIsCommissioner) {
    return forbidden('Only the commissioner can start a season.')
  }

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const prompt = stringField(body, 'prompt')
  if (prompt === null) return badRequest('A prompt for round 1 is required.')

  const dropLowest = body.dropLowest
  if (typeof dropLowest !== 'boolean') return badRequest('dropLowest must be true or false.')

  const plannedRounds = body.plannedRounds
  if (typeof plannedRounds !== 'number') return badRequest('plannedRounds must be a number.')

  let settings
  try {
    // A prompt is a free-text line shown on every round page, so it gets the same
    // normalisation and the same control-character refusal a league name does.
    settings = {
      ...validateSeasonSettings({
        plannedRounds,
        dropLowest,
        activeMembers: league.memberCount,
      }),
      prompt: validateLeagueName(prompt),
    }
  } catch (error) {
    return badRequestFrom(error)
  }

  let season
  try {
    season = (await startSeason(getDb(), { leagueId: league.id, ...settings, opensAt: now() }))
      .season
  } catch (error) {
    if (error instanceof SeasonError) return conflict('cannot_start', error.message)
    throw error
  }

  // Re-read through the same resolver a page load uses, so the client is told the
  // round's derived phase rather than left to work it out from the timestamps.
  const after = await resolveSeason(league.id)
  if (!after.ok || !after.context.current) {
    throw new Error('the season was created but its round could not be read back')
  }

  return created({
    season: serialiseSeason(season),
    round: serialiseCurrentRound(after.context.current, after.context.mySubmission),
  })
}
