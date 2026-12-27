import { canJoinLeague, LeagueError, validateInviteCode } from '@movie-league/core'
import {
  getJoinTarget,
  isConstraintViolation,
  isSeasonInProgress,
  joinLeague,
  leagueCapacityConstraint,
} from '@movie-league/db'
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
import { freshLeague } from '@/lib/api/roster'

/**
 * Redeem an invite code.
 *
 * A code that is the wrong shape gets the same 404 as a well-formed code no league
 * holds. Answering 400 for one and 404 for the other would tell someone working
 * through guesses which of them were worth making.
 */
export async function POST(request: Request): Promise<Response> {
  const userId = await getSessionUserId()
  if (!userId) return unauthorized()

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const raw = stringField(body, 'inviteCode')
  if (raw === null) return badRequest('inviteCode is required')

  let inviteCode: string
  try {
    inviteCode = validateInviteCode(raw)
  } catch (error) {
    if (error instanceof LeagueError) return notFound()
    throw error
  }

  const db = getDb()
  const target = await getJoinTarget(db, inviteCode, userId)
  if (!target) return notFound()

  const decision = canJoinLeague({
    activeMembers: target.activeMembers,
    maxMembers: target.league.maxMembers,
    seasonInProgress: await isSeasonInProgress(db, target.league.id),
    alreadyActiveMember: target.alreadyActiveMember,
  })

  if (decision.outcome === 'already_member') {
    return ok({ league: await freshLeague(target.league.id, userId) })
  }

  if (decision.outcome === 'refused') {
    return decision.reason === 'full'
      ? conflict('league_full', 'This league is full.')
      : conflict('season_underway', 'This league has a season under way, so its roster is locked.')
  }

  try {
    await joinLeague(db, { leagueId: target.league.id, userId })
  } catch (error) {
    // The count above and the insert are not one operation, so the last seat can go to
    // someone else in between. The trigger is what actually holds the cap; this turns
    // its rejection into the same answer the check above would have given.
    if (isConstraintViolation(error, leagueCapacityConstraint)) {
      return conflict('league_full', 'This league is full.')
    }
    throw error
  }

  return created({ league: await freshLeague(target.league.id, userId) })
}
