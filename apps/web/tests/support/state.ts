/**
 * The two things a route resolves for itself -- the database and the caller's identity --
 * made settable from a test. Everything else about a handler is exercised for real.
 *
 * A plain object, not `vi.hoisted`: hoisted values cannot be re-exported, and the mock
 * factories in setup.ts reach this module by dynamic import, so there is no hoisting
 * order to get wrong.
 */

import type { Db } from '@movie-league/db'

export const state: {
  db: Db
  userId: string | null
  auth: { signInWithOtp: unknown; verifyOtp: unknown }
} = {
  db: null as unknown as Db,
  userId: null,
  auth: { signInWithOtp: null, verifyOtp: null },
}

export const asUser = (userId: string | null) => {
  state.userId = userId
}

/** A request with a JSON body, the only shape any M1 route accepts. */
export const jsonRequest = (body: unknown, method = 'POST'): Request =>
  new Request('http://localhost/api', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

export const getRequest = (url = 'http://localhost/api'): Request => new Request(url)

/** Next 16 hands route handlers their params as a promise. */
export const params = <T extends Record<string, string>>(value: T) => ({
  params: Promise.resolve(value),
})

export interface ReadResponse {
  readonly status: number
  readonly body: unknown
  /** The response exactly as it goes over the wire, for leak assertions. */
  readonly raw: string
}

export async function read(response: Response): Promise<ReadResponse> {
  const raw = await response.text()
  return { status: response.status, body: raw.length > 0 ? JSON.parse(raw) : null, raw }
}
