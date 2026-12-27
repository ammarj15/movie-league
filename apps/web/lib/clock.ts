/**
 * The wall clock, as a seam.
 *
 * Route handlers call `getClock()` rather than `new Date()`, the same way they call
 * `getDb()` rather than importing a connection -- and for the same reason: it is the
 * seam the tests replace, which is what lets a whole season run in milliseconds.
 *
 * This is the only place in the app that reads the real time. `packages/core` cannot
 * (lint forbids it), and the query layer takes `now` as an argument.
 */

import type { Clock } from '@movie-league/core'

const systemClock: Clock = { now: () => new Date() }

export function getClock(): Clock {
  return systemClock
}

/** Shorthand for the overwhelmingly common case: one instant, at the top of a handler. */
export const now = (): Date => getClock().now()
