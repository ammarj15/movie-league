import { canCommissionerLeave } from '@movie-league/core'
import { commissionerLeave, deleteLeague } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { badRequest, conflict, forbidden, ok, readJsonBody, uuidField } from '@/lib/api/respond'
import { isActiveMember, resolveRoster } from '@/lib/api/roster'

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

  // "Absent" and "present but unusable" must not collapse into the same value. They
  // did, and the consequence was severe: for a commissioner with no other members,
  // naming nobody means *delete the league*, so a typo in successorId was read as a
  // request to destroy it.
  //
  // Only a field that is not there at all counts as "there is nobody to name". An
  // explicit null is a client that tried to name someone and came up empty, which is
  // a mistake to report rather than a decision to act on.
  const names = body !== null && 'successorId' in body
  const successorId = names ? uuidField(body, 'successorId') : null

  if (names && successorId === null) {
    return badRequest('successorId must be the user id of a member.')
  }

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

  // No league body. The caller stopped being an active member one statement ago, so
  // the only view available to build is the successor's -- which would report
  // `myRole: 'commissioner'` and the roster and the invite code to someone who has
  // just left. The status and `deleted` say everything the caller needs.
  return ok({ deleted: false })
}
