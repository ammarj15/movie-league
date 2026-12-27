import { canTransferCommissioner } from '@movie-league/core'
import { transferCommissioner } from '@movie-league/db'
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

/** The commissioner handing the role to another member and staying in the league. */
export async function POST(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRoster(id)
  if (!resolved.ok) return resolved.response

  const { league, userId, seasonInProgress, actorIsCommissioner } = resolved.context

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const successorId = uuidField(body, 'userId')
  if (successorId === null) return badRequest('userId is required')

  const decision = canTransferCommissioner({
    actorIsCommissioner,
    successorIsActiveMember: isActiveMember(league, successorId),
    successorIsActor: successorId === userId,
    seasonInProgress,
  })

  if (!decision.ok) {
    switch (decision.reason) {
      case 'not_commissioner':
        return forbidden('Only the commissioner can hand the league over.')
      case 'season_underway':
        return conflict(
          'season_underway',
          'The league cannot change hands while a season is running.',
        )
      case 'successor_not_a_member':
        return badRequest('That person is not a member of this league.')
      case 'successor_is_self':
        return badRequest('You are already the commissioner.')
    }
  }

  await transferCommissioner(getDb(), {
    leagueId: league.id,
    fromUserId: userId,
    toUserId: successorId,
  })

  // Re-read, so the outgoing commissioner is told their own new role rather than the
  // one they held when they sent the request.
  return ok({ league: await freshLeague(league.id, userId) })
}
