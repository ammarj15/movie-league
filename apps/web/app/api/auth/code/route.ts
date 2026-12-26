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
  await supabase.auth.signInWithOtp({ email })

  return ok({ sent: true })
}

// Deliberately loose. The authority on whether an address exists is the mail that does
// or does not arrive; a stricter pattern here only rejects valid unusual addresses.
const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)
