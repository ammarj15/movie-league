import { fallbackDisplayName } from '@movie-league/core'
import { ensureProfile } from '@movie-league/db'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getDb } from '@/lib/db'
import { badRequest, json, ok, readJsonBody, stringField } from '@/lib/api/respond'
import { isOtp, otpMaxLength, otpMinLength } from '@/lib/otp'

/**
 * Exchange a sign-in code for a session, and make sure the profile exists.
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
  if (!token || !isOtp(token)) {
    return badRequest(`a code of ${otpMinLength} to ${otpMaxLength} digits is required`)
  }

  const supabase = await createSupabaseServerClient()
  const user = await verifyEitherTokenType(supabase, email, token)

  // Carries its own message: the shared fallback for a 401 is "you are signed out",
  // which is the opposite of what happened here.
  if (!user) {
    return json({ error: 'invalid_code', message: 'That code is wrong or has expired.' }, 401)
  }

  const { profile, created } = await ensureProfile(getDb(), user.id, fallbackDisplayName(email))

  return ok({
    userId: profile.id,
    displayName: profile.displayName,
    // Reported by the insert, not guessed from the name. Someone who deliberately chose
    // their email's local part as their display name must not be asked again every time.
    needsDisplayName: created,
  })
}

/**
 * Verify a sign-in code without knowing whether its owner already existed.
 *
 * `signInWithOtp` issues two different kinds of token and does not tell the caller which.
 * For a returning member it is an email OTP, verified with `type: 'email'`. For a
 * brand-new address the same call also creates the account, so Supabase sends the
 * **Confirm sign up** email and issues a signup token, verified with `type: 'signup'` --
 * and `'email'` is rejected outright. Hardcoding either one breaks half the sign-ins, and
 * the half `'email'` breaks is everybody's first ever attempt.
 *
 * Returning members are the common case, so they are tried first; a first sign-in costs
 * one extra round trip. A rejected attempt does not consume the token.
 */
async function verifyEitherTokenType(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  email: string,
  token: string,
): Promise<{ id: string } | null> {
  for (const type of ['email', 'signup'] as const) {
    const { data, error } = await supabase.auth.verifyOtp({ email, token, type })
    if (!error && data.user) return data.user
  }

  return null
}
