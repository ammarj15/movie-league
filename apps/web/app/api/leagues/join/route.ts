import { isConstraintViolation, joinLeague, leagueCapacityConstraint } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import {
  badRequest,
  conflict,
  created,
  notFound,
  ok,
  readJsonBody,
  stringField,
  unauthorized,
} from '@/lib/api/respond'
import { joinRefusalMessage, resolveJoin } from '@/lib/api/join'
import { freshLeague } from '@/lib/api/roster'

/**
 * Redeem an invite code.
 *
 * What the code means is worked out by `resolveJoin`, shared with the `/join/<code>`
 * page so the confirmation someone sees and the answer they get on pressing the
 * button cannot disagree.
 */
export async function POST(request: Request): Promise<Response> {
  const userId = await getSessionUserId()
  if (!userId) return unauthorized()

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const raw = stringField(body, 'inviteCode')
  if (raw === null) return badRequest('inviteCode is required')

  const view = await resolveJoin(raw, userId)

  // A code of the wrong shape and a code no league holds get the same answer, so the
  // pair cannot be used to find out which guesses were well formed.
  if (view.state === 'unknown_code') return notFound()

  if (view.state === 'already_member') {
    return ok({ league: await freshLeague(view.league.id, userId) })
  }

  if (view.state === 'refused') {
    const code = view.reason === 'full' ? 'league_full' : 'season_underway'
    return conflict(code, joinRefusalMessage(view.reason))
  }

  try {
    await joinLeague(getDb(), { leagueId: view.league.id, userId })
  } catch (error) {
    // The count behind `resolveJoin` and this insert are not one operation, so the
    // last seat can go to someone else in between. The trigger is what actually holds
    // the cap; this turns its rejection into the answer the check would have given,
    // so a lost race is indistinguishable from arriving at a full league.
    if (isConstraintViolation(error, leagueCapacityConstraint)) {
      return conflict('league_full', joinRefusalMessage('full'))
    }
    throw error
  }

  return created({ league: await freshLeague(view.league.id, userId) })
}
