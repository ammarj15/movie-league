import { validateLeagueName, validateTimeZone } from '@movie-league/core'
import { createLeague, getLeagueForMember, listLeaguesForUser } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import {
  badRequest,
  badRequestFrom,
  created,
  ok,
  readJsonBody,
  serviceUnavailable,
  stringField,
  unauthorized,
} from '@/lib/api/respond'
import { serialiseLeague } from '@/lib/api/leagues'
import { withFreshInviteCode } from '@/lib/api/roster'

export async function GET(_request: Request): Promise<Response> {
  const userId = await getSessionUserId()
  if (!userId) return unauthorized()

  const leagues = await listLeaguesForUser(getDb(), userId)
  return ok({ leagues: leagues.map(serialiseLeague) })
}

export async function POST(request: Request): Promise<Response> {
  const userId = await getSessionUserId()
  if (!userId) return unauthorized()

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const rawName = stringField(body, 'name')
  const rawTimeZone = stringField(body, 'timeZone')
  if (rawName === null) return badRequest('name is required')
  if (rawTimeZone === null) return badRequest('timeZone is required')

  let name: string
  let timeZone: string
  try {
    name = validateLeagueName(rawName)
    timeZone = validateTimeZone(rawTimeZone)
  } catch (error) {
    return badRequestFrom(error)
  }

  // max_members is never taken from the request. SPEC.md caps a league at 5 and the
  // column defaults to it; accepting a client value would make the cap advisory.
  const db = getDb()
  const league = await withFreshInviteCode((inviteCode) =>
    createLeague(db, { name, timeZone, commissionerId: userId, inviteCode }),
  )
  if (!league) return serviceUnavailable('could not allocate an invite code')

  const detail = await getLeagueForMember(db, league.id, userId)
  if (!detail) throw new Error('league created but not readable by its commissioner')

  return created({ league: serialiseLeague(detail) })
}
