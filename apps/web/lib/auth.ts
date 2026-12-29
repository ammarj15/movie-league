/**
 * Who is calling.
 *
 * `getUser()` rather than `getSession()` or `getClaims()`: it revalidates the token with
 * the auth server instead of trusting what the cookie says. The cookie is attacker-
 * supplied data, and every visibility rule in SPEC.md is built on this answer being
 * right.
 */

import { cache } from 'react'
import { createSupabaseServerClient } from './supabase/server'

/**
 * Wrapped in React's `cache`, which memoises per request and not across them.
 *
 * `getUser()` is an HTTP call to Supabase's auth server, and beta put a second caller
 * on every page: the header's account menu needs to know whose it is, and the page
 * itself has always needed the same answer for its membership check. Two round trips to
 * ask one question, on a connection pool deliberately sized `max: 1`.
 *
 * The scope is a single server request, so this is a deduplication and never a cache in
 * the dangerous sense -- it cannot carry one visitor's identity into another's render,
 * and it cannot hold a revoked session past the request that read it. Which is the
 * whole reason the memo lives here, around the revalidating call, rather than anybody
 * being tempted to reach for `getClaims()` and trust the cookie instead.
 */
export const getSessionUserId = cache(async (): Promise<string | null> => {
  const supabase = await createSupabaseServerClient()
  const { data, error } = await supabase.auth.getUser()

  if (error || !data.user) return null
  return data.user.id
})
