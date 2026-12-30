/**
 * The two things a route resolves for itself -- the database and the caller's identity --
 * made settable from a test. Everything else about a handler is exercised for real.
 *
 * A plain object, not `vi.hoisted`: hoisted values cannot be re-exported, and the mock
 * factories in setup.ts reach this module by dynamic import, so there is no hoisting
 * order to get wrong.
 */

import {
  mutableClock,
  type EmailMessage,
  type MutableClock,
  type SendOutcome,
} from '@movie-league/core'
import type { Db } from '@movie-league/db'

/**
 * The clock starts on a fixed instant rather than the real one, so a test that forgets
 * to set it still runs against a date that cannot drift. 2027-01-04 is a Monday, which
 * is when the fixtures in packages/core open their round 1.
 */
export const testClockStart = new Date('2027-01-04T14:00:00Z')

/**
 * The notifier seam: every message the tick tried to send, and what the provider said
 * back.
 *
 * `outcome` is a function rather than a value so a test can refuse one address and
 * accept the rest, which is the case the claim-and-release rule exists for. It
 * defaults to `'sent'`, which is what every test that is not about failure wants.
 */
export const notifier: {
  sent: EmailMessage[]
  outcome: (message: EmailMessage) => SendOutcome
} = {
  sent: [],
  outcome: () => 'sent',
}

export const state: {
  db: Db
  userId: string | null
  clock: MutableClock
  auth: { signInWithOtp: unknown; verifyOtp: unknown; signOutCalls: (string | null)[] }
  notifier: typeof notifier
} = {
  db: null as unknown as Db,
  userId: null,
  clock: mutableClock(testClockStart),
  auth: { signInWithOtp: null, verifyOtp: null, signOutCalls: [] },
  notifier,
}

/** Forget every message, and go back to accepting all of them. */
export const resetNotifier = () => {
  state.notifier = { sent: [], outcome: () => 'sent' }
}

export const asUser = (userId: string | null) => {
  state.userId = userId
}

/**
 * Move the clock the routes read.
 *
 * A **fresh** clock each call, which deliberately does let a test jump backwards --
 * `mutableClock` refuses to rewind, and that guard is for a single timeline, not for a
 * test setting up an unrelated scenario. An earlier version of this comment claimed the
 * opposite; it was simply wrong about its own code.
 */
export const atTime = (instant: Date) => {
  state.clock = mutableClock(instant)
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
