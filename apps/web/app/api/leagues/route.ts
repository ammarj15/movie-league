import {
  formatInviteCode,
  inviteCodeBytesNeeded,
  validateLeagueName,
  validateTimeZone,
} from '@movie-league/core'
import {
  createLeague,
  getLeagueForMember,
  inviteCodeUniqueConstraint,
  isConstraintViolation,
  listLeaguesForUser,
  type LeagueRow,
} from '@movie-league/db'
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
  const league = await createLeagueWithFreshCode(db, { name, timeZone, commissionerId: userId })
  if (!league) return serviceUnavailable('could not allocate an invite code')

  const detail = await getLeagueForMember(db, league.id, userId)
  if (!detail) throw new Error('league created but not readable by its commissioner')

  return created({ league: serialiseLeague(detail) })
}

/**
 * At 32^6 codes against a few dozen leagues a collision will not happen -- but the unique
 * index exists precisely so that it cannot be relied on, and an unhandled one would be a
 * 500 on an otherwise valid request. Retried rather than caught once, because a second
 * collision is as unlikely as the first.
 */
const codeAttempts = 5

async function createLeagueWithFreshCode(
  db: ReturnType<typeof getDb>,
  input: { name: string; timeZone: string; commissionerId: string },
): Promise<LeagueRow | null> {
  for (let attempt = 0; attempt < codeAttempts; attempt += 1) {
    try {
      return await createLeague(db, { ...input, inviteCode: newInviteCode() })
    } catch (error) {
      if (!isConstraintViolation(error, inviteCodeUniqueConstraint)) throw error
    }
  }

  return null
}

/** Cryptographic bytes from the platform; core turns them into a code. */
function newInviteCode(): string {
  return formatInviteCode(crypto.getRandomValues(new Uint8Array(inviteCodeBytesNeeded)))
}
