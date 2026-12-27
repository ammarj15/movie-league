import { ok } from '@/lib/api/respond'
import { resolveRoster } from '@/lib/api/roster'
import { serialiseLeagueDetail } from '@/lib/api/leagues'

/**
 * **A strict subset of SPEC.md's contract for this route.** SPEC § API outline specifies
 * "league detail + current round + standings"; M3 returns detail only, because `seasons`
 * and `rounds` do not exist until M4. M4 adds the other two here rather than adding a
 * second endpoint — and `resolveRoster` already resolves the season state it will need.
 */
interface Context {
  params: Promise<{ id: string }>
}

export async function GET(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  // Session, uuid shape and membership in one place, so the 404-not-403 rule is the
  // same function every route in this group calls rather than a habit each repeats.
  const resolved = await resolveRoster(id)
  if (!resolved.ok) return resolved.response

  return ok({ league: serialiseLeagueDetail(resolved.context.league) })
}
