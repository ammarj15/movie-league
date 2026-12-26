/**
 * The Supabase client, used for authentication only.
 *
 * Nothing in this app reads or writes league data through Supabase: that goes through
 * Drizzle over Postgres. This client holds the publishable key and exists to send and
 * verify sign-in codes and to carry the session cookie.
 */

import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { supabasePublishableKey, supabaseUrl } from '../env'

export async function createSupabaseServerClient() {
  // Next 16's cookies() is async.
  const cookieStore = await cookies()

  return createServerClient(supabaseUrl(), supabasePublishableKey(), {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options)
          }
        } catch {
          // Server Components cannot set cookies. Harmless: proxy.ts refreshes the
          // session on every request, so the write that matters already happened there.
        }
      },
    },
  })
}
