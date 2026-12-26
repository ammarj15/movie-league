import { ensureProfile } from '@movie-league/db'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getDb } from '@/lib/db'
import { badRequest, json, ok, readJsonBody, stringField } from '@/lib/api/respond'

/**
 * Exchange a 6-digit code for a session, and make sure the profile exists.
 *
 * The profile is created here rather than by a trigger on `auth.users`: the display name
 * is the member's to choose, SPEC.md's sign-in flow says first sign-in creates a profile
 * with one, and a trigger would have to invent it in SQL. The fallback below is a
 * placeholder the member is immediately asked to replace -- `needsDisplayName` is how the
 * client knows to ask.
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

  const fallbackName = email.split('@')[0] ?? 'Member'
  const profile = await ensureProfile(getDb(), data.user.id, fallbackName)

  return ok({
    userId: profile.id,
    displayName: profile.displayName,
    needsDisplayName: profile.displayName === fallbackName,
  })
}
