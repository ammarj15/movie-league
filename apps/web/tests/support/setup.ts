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

/**
 * The tick's four non-seams, for the same reason as the TMDB token: they are values
 * the code under test puts into something, not collaborators it calls. The cron secret
 * is compared by the route, and the site URL ends up in every link an email carries --
 * so both are recognisable enough that a test can assert on them.
 */
process.env.CRON_SECRET = 'test-cron-secret'
process.env.NEXT_PUBLIC_SITE_URL = 'https://movie-league.test'
process.env.RESEND_API_KEY = 'test-resend-key'
process.env.EMAIL_FROM = 'Movie League <league@movie-league.test>'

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

/**
 * The notifier is a seam exactly as the clock and the database are: the Resend adapter
 * is a `fetch` to somebody else's server, and what these tests are about is which
 * messages were handed to it and what happens when it says no.
 */
vi.mock('@/lib/notifier', async () => {
  const { state } = await import('./state')
  return {
    getNotifier: () => ({
      send: (message: { to: string; subject: string; text: string; html: string }) => {
        state.notifier.sent.push(message)
        return Promise.resolve(state.notifier.outcome(message))
      },
    }),
  }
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
          // Records its argument for the same reason `verifyOtp` does. The scope is
          // the whole decision here: Supabase defaults to `'global'`, which revokes
          // every refresh token the user holds, so pressing "Sign out" on a laptop
          // would sign them out of their phone. A mock that swallowed the argument
          // would let that default come back without a test noticing.
          signOut: (args?: { scope?: string }) => {
            state.auth.signOutCalls.push(args?.scope ?? null)
            return Promise.resolve({ error: null })
          },
        },
      }),
  }
})
