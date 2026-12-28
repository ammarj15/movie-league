/**
 * Mocks the seams, for every test file. Registering them here rather than per file
 * keeps the three specifiers in one place: if a route starts resolving its database
 * from somewhere else, exactly one file needs to know.
 *
 * The factories import the state by dynamic `import()` so they run after it exists --
 * `vi.mock` is hoisted above the static imports, and a factory that closed over a
 * top-level binding would read it in its temporal dead zone.
 */

import { vi } from 'vitest'

/**
 * The TMDB token is NOT a seam -- the proxy is the thing under test, and the tests stub
 * `fetch` so the real client builds the URL and sets the header. What it needs is a
 * value to put there, and a recognisable one, so a test can assert it never appears in
 * anything we send back.
 */
process.env.TMDB_READ_ACCESS_TOKEN = 'test-tmdb-token'

vi.mock('@/lib/db', async () => {
  const { state } = await import('./state')
  return { getDb: () => state.db }
})

vi.mock('@/lib/clock', async () => {
  const { state } = await import('./state')
  return { getClock: () => state.clock, now: () => state.clock.now() }
})

vi.mock('@/lib/auth', async () => {
  const { state } = await import('./state')
  return { getSessionUserId: () => Promise.resolve(state.userId) }
})

vi.mock('@/lib/supabase/server', async () => {
  const { state } = await import('./state')
  return {
    createSupabaseServerClient: () =>
      Promise.resolve({
        auth: {
          signInWithOtp: () => Promise.resolve(state.auth.signInWithOtp),
          // Takes the arguments, because which `type` is sent is the whole point of
          // the first-sign-in bug: a mock that ignores them accepts anything and the
          // route can hardcode the wrong one forever.
          verifyOtp: (args: { type: string }) =>
            Promise.resolve(
              typeof state.auth.verifyOtp === 'function'
                ? (state.auth.verifyOtp as (a: { type: string }) => unknown)(args)
                : state.auth.verifyOtp,
            ),
        },
      }),
  }
})
