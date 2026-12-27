import {
  inviteCodeUniqueConstraint,
  isConstraintViolation,
  rotateInviteCode,
} from '@movie-league/db'
import { getDb } from '@/lib/db'
import { forbidden, ok, serviceUnavailable } from '@/lib/api/respond'
import { freshLeague, newInviteCode, resolveRoster } from '@/lib/api/roster'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * Rotate the invite code, retiring whatever link has been forwarded around.
 *
 * Allowed while a season is running, unlike every other route in this group. Rotation
 * is not a roster change: it cannot admit anyone, because joining is refused outright
 * once round 1 opens. Taking it away mid-season would only stop a commissioner acting
 * on a link they think has leaked.
 */
export async function POST(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRoster(id)
  if (!resolved.ok) return resolved.response

  const { league, userId, actorIsCommissioner } = resolved.context
  if (!actorIsCommissioner) {
    return forbidden('Only the commissioner can change the invite code.')
  }

  const rotated = await rotateToFreshCode(league.id)
  if (!rotated) return serviceUnavailable('could not allocate an invite code')

  return ok({ league: await freshLeague(league.id, userId) })
}

/**
 * At 32^6 codes a collision will not happen, but the unique index exists precisely so
 * it does not have to be relied on. Retried rather than caught once: a second
 * collision is exactly as unlikely as the first.
 */
const codeAttempts = 5

async function rotateToFreshCode(leagueId: string): Promise<boolean> {
  for (let attempt = 0; attempt < codeAttempts; attempt += 1) {
    try {
      await rotateInviteCode(getDb(), leagueId, newInviteCode())
      return true
    } catch (error) {
      if (!isConstraintViolation(error, inviteCodeUniqueConstraint)) throw error
    }
  }

  return false
}
