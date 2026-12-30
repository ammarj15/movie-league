import { validateDisplayName } from '@movie-league/core'
import { getProfile, setDisplayName } from '@movie-league/db'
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

/**
 * Who the caller is, by the name everybody else sees.
 *
 * Added in beta for the header's account menu. SPEC.md § API outline listed only the
 * PATCH, because until there was a menu nothing needed to ASK -- every page that
 * rendered a name was a Server Component holding the profile row already.
 *
 * The menu cannot be. `app/shell.tsx` is rendered by two `'use client'` files, so it
 * ships to the browser, and a profile read inside it would have taken `@/lib/db` along
 * -- which is what `client-boundary.test.ts` refused. So the menu asks over HTTP, like
 * a mobile client would, which is the architecture rule working rather than being
 * worked around.
 *
 * Carries nothing but the id and the name: the id is the caller's own, and the name is
 * on every roster in every league they are in.
 */
export async function GET(): Promise<Response> {
  const userId = await getSessionUserId()
  if (!userId) return unauthorized()

  const profile = await getProfile(getDb(), userId)
  if (!profile) return notFound()

  return ok({ userId: profile.id, displayName: profile.displayName })
}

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
