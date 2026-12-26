import { createSupabaseServerClient } from '@/lib/supabase/server'
import { badRequest, ok, readJsonBody, stringField } from '@/lib/api/respond'

/**
 * Send a 6-digit sign-in code.
 *
 * The response is the same whatever Supabase says. Reporting "no such user" would turn
 * this endpoint into an oracle for whether any given email address has an account here,
 * and the league is private by design. A delivery failure is equally invisible to the
 * caller -- they are told a code was sent, and asked for it on the next screen.
 */
export async function POST(request: Request): Promise<Response> {
  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const email = stringField(body, 'email')?.trim()
  if (!email || !isEmail(email)) return badRequest('a valid email address is required')

  const supabase = await createSupabaseServerClient()
  const { error } = await supabase.auth.signInWithOtp({ email })

  // Logged, never returned. The caller must not be able to tell a delivery failure from
  // a success -- that is the oracle this route exists to avoid -- but swallowing the
  // error entirely makes a misconfigured sender indistinguishable from a slow inbox.
  // Before custom SMTP, Supabase's built-in sender refuses every address outside your
  // Supabase organisation, and this line is the only place that will say so.
  if (error) console.error('[auth/code] Supabase refused to send:', error.message)

  return ok({ sent: true })
}

// Deliberately loose. The authority on whether an address exists is the mail that does
// or does not arrive; a stricter pattern here only rejects valid unusual addresses.
const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)
