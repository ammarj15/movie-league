import { fallbackDisplayName } from '@movie-league/core'
import { ensureProfile } from '@movie-league/db'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getDb } from '@/lib/db'
import { badRequest, json, ok, readJsonBody, stringField } from '@/lib/api/respond'

/**
 * Exchange a 6-digit code for a session, and make sure the profile exists.
 *
 * The profile is created here rather than by a trigger on `auth.users`: the display name
 * is the member's to choose, SPEC.md's sign-in flow says first sign-in creates a profile
 * with one, and a trigger would have to invent it in SQL. The fallback is a placeholder
 * the member is immediately asked to replace -- `needsDisplayName` is how the client
 * knows to ask.
 *
 * The fallback goes through `fallbackDisplayName`, which sanitises rather than validates.
 * It must not be able to fail: the session is already established by the time we get
 * here, and a 400 would lock someone out over a legal address. Skipping it would put an
 * unbounded, control-character-bearing string on the roster every other member sees,
 * since nothing server-side forces the name step to be completed.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const email = stringField(body, 'email')?.trim()
  const token = stringField(body, 'token')?.trim()

  if (!email) return badRequest('email is required')
  if (!token || !/^\d{6}$/u.test(token)) return badRequest('a 6-digit code is required')

  const supabase = await createSupabaseServerClient()
  const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'email' })

  if (error || !data.user) return json({ error: 'invalid_code' }, 401)

  const { profile, created } = await ensureProfile(
    getDb(),
    data.user.id,
    fallbackDisplayName(email),
  )

  return ok({
    userId: profile.id,
    displayName: profile.displayName,
    // Reported by the insert, not guessed from the name. Someone who deliberately chose
    // their email's local part as their display name must not be asked again every time.
    needsDisplayName: created,
  })
}
