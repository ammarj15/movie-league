import { validateDisplayName } from '@movie-league/core'
import { setDisplayName } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import {
  badRequest,
  badRequestFrom,
  notFound,
  ok,
  readJsonBody,
  stringField,
  unauthorized,
} from '@/lib/api/respond'

export async function PATCH(request: Request): Promise<Response> {
  const userId = await getSessionUserId()
  if (!userId) return unauthorized()

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const raw = stringField(body, 'displayName')
  if (raw === null) return badRequest('displayName is required')

  let displayName: string
  try {
    displayName = validateDisplayName(raw)
  } catch (error) {
    return badRequestFrom(error)
  }

  const profile = await setDisplayName(getDb(), userId, displayName)
  if (!profile) return notFound()

  return ok({ userId: profile.id, displayName: profile.displayName })
}
