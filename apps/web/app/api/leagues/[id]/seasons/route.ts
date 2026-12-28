import { validateLeagueName, validateSeasonSettings } from '@movie-league/core'
import { SeasonError, startSeason } from '@movie-league/db'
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
import { resolveSeason, serialiseCurrentRound, serialiseSeason } from '@/lib/api/seasons'

interface Context {
  params: Promise<{ id: string }>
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
