/**
 * Who is calling.
 *
 * `getUser()` rather than `getSession()` or `getClaims()`: it revalidates the token with
 * the auth server instead of trusting what the cookie says. The cookie is attacker-
 * supplied data, and every visibility rule in SPEC.md is built on this answer being
 * right.
 */

import { createSupabaseServerClient } from './supabase/server'

export async function getSessionUserId(): Promise<string | null> {
  const supabase = await createSupabaseServerClient()
  const { data, error } = await supabase.auth.getUser()

  if (error || !data.user) return null
  return data.user.id
}
