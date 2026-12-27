import { canCommissionerLeave } from '@movie-league/core'
import { commissionerLeave, deleteLeague } from '@movie-league/db'
import { getDb } from '@/lib/db'
import {
  badRequest,
  conflict,
  forbidden,
  ok,
  readJsonBody,
  uuidField,
} from '@/lib/api/respond'
import { freshLeague, isActiveMember, resolveRoster } from '@/lib/api/roster'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * Leaving a league. **Commissioner only** -- ordinary members have no way out except
 * being kicked, which is a product decision recorded in DECISIONS.md.
 *
 * A successor is required whenever anyone else is left behind, so this route can never
 * produce a league with members and no owner. A commissioner alone in their league
 * takes it with them.
 *
 * The body is optional: the sole-member case has nothing to say, and requiring
 * `{}` from a DELETE would be ceremony.
 */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRoster(id)
  if (!resolved.ok) return resolved.response

  const { league, userId, seasonInProgress, actorIsCommissioner } = resolved.context

  const body = await readJsonBody(request)
  const successorId = body === null ? null : uuidField(body, 'successorId')

  const decision = canCommissionerLeave({
    actorIsCommissioner,
    seasonInProgress,
    otherActiveMembers: league.members.filter((member) => member.userId !== userId).length,
    successor:
      successorId === null
        ? null
        : {
            isActiveMember: isActiveMember(league, successorId),
            isActor: successorId === userId,
          },
  })

  if (decision.outcome === 'refused') {
    switch (decision.reason) {
      case 'not_commissioner':
        return forbidden('Only the commissioner can leave. Ask them to remove you instead.')
      case 'season_underway':
        return conflict(
          'season_underway',
          'You cannot leave while a season is running. Wait until it ends.',
        )
      case 'successor_required':
        return badRequest(
          'Choose a member to hand the league over to before you leave.',
          'successor_required',
        )
      case 'successor_not_a_member':
        return badRequest('That person is not a member of this league.')
      case 'successor_is_self':
        return badRequest('Choose someone other than yourself to hand the league over to.')
    }
  }

  if (decision.outcome === 'delete_league') {
    await deleteLeague(getDb(), league.id)
    return ok({ deleted: true })
  }

  // Unreachable: `successor_required` above is exactly the case where this is null.
  // The compiler cannot see that the decision and the id move together, and a throw
  // here would turn a future refactor that breaks the pairing into a 500.
  if (successorId === null) return badRequest('Choose a member to hand the league over to.')

  await commissionerLeave(getDb(), { leagueId: league.id, userId, successorId })

  // Read as the successor, not as the caller. The departing commissioner is no longer
  // an active member, so `getLeagueForMember` now answers them exactly as it answers a
  // stranger -- which is correct, and would make a read as themselves throw.
  return ok({ deleted: false, league: await freshLeague(league.id, successorId) })
}
