import { getLeagueForMember } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { isUuid, notFound, ok, unauthorized } from '@/lib/api/respond'
import { serialiseLeagueDetail } from '@/lib/api/leagues'

/**
 * **A strict subset of SPEC.md's contract for this route.** SPEC § API outline specifies
 * "league detail + current round + standings"; M1 returns detail only, because `seasons`
 * and `rounds` do not exist until M4. M4 adds the other two here rather than adding a
 * second endpoint.
 */
interface Context {
  params: Promise<{ id: string }>
}

export async function GET(_request: Request, context: Context): Promise<Response> {
  const userId = await getSessionUserId()
  if (!userId) return unauthorized()

  const { id } = await context.params
  if (!isUuid(id)) return notFound()

  const league = await getLeagueForMember(getDb(), id, userId)
  if (!league) return notFound()

  return ok({ league: serialiseLeagueDetail(league) })
}
