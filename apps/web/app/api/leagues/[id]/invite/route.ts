import { canRotateInviteCode } from '@movie-league/core'
import { rotateInviteCode } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { forbidden, ok, serviceUnavailable } from '@/lib/api/respond'
import { freshLeague, resolveRoster, withFreshInviteCode } from '@/lib/api/roster'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * Rotate the invite code, retiring whatever link has been forwarded around.
 *
 * Whether this is allowed -- including the fact that it stays allowed mid-season,
 * unlike every other roster power -- is decided by `canRotateInviteCode` in core, not
 * by an `if` here. See DECISIONS.md.
 */
export async function POST(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRoster(id)
  if (!resolved.ok) return resolved.response

  const { league, userId, seasonInProgress, actorIsCommissioner } = resolved.context

  const decision = canRotateInviteCode({ actorIsCommissioner, seasonInProgress })
  if (!decision.ok) return forbidden('Only the commissioner can change the invite code.')

  const rotated = await withFreshInviteCode((inviteCode) =>
    rotateInviteCode(getDb(), league.id, inviteCode),
  )
  if (rotated === null) return serviceUnavailable('could not allocate an invite code')

  return ok({ league: await freshLeague(league.id, userId) })
}
