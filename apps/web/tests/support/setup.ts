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

vi.mock('@/lib/db', async () => {
  const { state } = await import('./state')
  return { getDb: () => state.db }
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
          verifyOtp: () => Promise.resolve(state.auth.verifyOtp),
        },
      }),
  }
})
