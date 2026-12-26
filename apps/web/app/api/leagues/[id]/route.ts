import { getLeagueForMember } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { notFound, ok, unauthorized } from '@/lib/api/respond'
import { serialiseLeagueDetail } from '@/lib/api/leagues'

interface Context {
  params: Promise<{ id: string }>
}

export async function GET(_request: Request, context: Context): Promise<Response> {
  const userId = await getSessionUserId()
  if (!userId) return unauthorized()

  const { id } = await context.params

  // Checked before the query rather than after it fails: Postgres rejects a malformed
  // uuid at parse time, and letting that become a 500 would tell a caller that their
  // guess was at least well-formed -- a smaller oracle than 403, but an oracle.
  if (!isUuid(id)) return notFound()

  const league = await getLeagueForMember(getDb(), id, userId)
  if (!league) return notFound()

  return ok({ league: serialiseLeagueDetail(league) })
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isUuid = (value: string): boolean => uuidPattern.test(value)
