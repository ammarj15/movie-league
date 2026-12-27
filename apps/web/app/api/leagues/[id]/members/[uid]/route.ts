import { canKickMember } from '@movie-league/core'
import { kickMember } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { conflict, forbidden, isUuid, notFound, ok } from '@/lib/api/respond'
import { freshLeague, isActiveMember, resolveRoster } from '@/lib/api/roster'

interface Context {
  params: Promise<{ id: string; uid: string }>
}

/**
 * The commissioner kicking a member. The only way a membership ends other than the
 * commissioner's own departure -- ordinary members cannot leave of their own accord.
 * See DECISIONS.md.
 */
export async function DELETE(_request: Request, context: Context): Promise<Response> {
  const { id, uid } = await context.params

  const resolved = await resolveRoster(id)
  if (!resolved.ok) return resolved.response

  const { league, userId, seasonInProgress, actorIsCommissioner } = resolved.context

  const decision = canKickMember({
    actorIsCommissioner,
    // A malformed id names nobody, which is the same thing as naming a non-member.
    targetIsActiveMember: isUuid(uid) && isActiveMember(league, uid),
    targetIsActor: uid === userId,
    seasonInProgress,
  })

  if (!decision.ok) {
    switch (decision.reason) {
      case 'not_commissioner':
        return forbidden('Only the commissioner can remove a member.')
      case 'season_underway':
        return conflict(
          'season_underway',
          'The roster is locked while a season is running. Wait until it ends.',
        )
      case 'target_not_a_member':
        // Indistinguishable from "no such person", on purpose.
        return notFound()
      case 'target_is_self':
        return conflict(
          'cannot_kick_yourself',
          'To leave, hand the league over to another member first.',
        )
    }
  }

  await kickMember(getDb(), { leagueId: league.id, userId: uid })

  return ok({ league: await freshLeague(league.id, userId) })
}
