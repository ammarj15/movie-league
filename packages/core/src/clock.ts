/**
 * The Clock port.
 *
 * Every phase, deadline and extension in this league is a function of "now", and "now"
 * is the one input that cannot be made up. So it is an argument, never an ambient fact:
 * `packages/core` has no access to the wall clock at all (lint enforces it), route
 * handlers resolve a clock the same way they resolve a database handle, and a test
 * drives a whole season by moving a fake one.
 *
 * There is deliberately no system clock in this file. The real adapter needs
 * `new Date()`, which belongs outside this package -- see `apps/web/lib/clock.ts`.
 */

export interface Clock {
  now(): Date
}

/**
 * A clock stopped at one instant.
 *
 * Both the instant handed in and the instant handed out are copied. `Date` is mutable,
 * so without the copies a caller doing `clock.now().setUTCHours(0)` would reach inside
 * and move the clock -- and in a season test that failure reads as a scheduling bug
 * rather than as the aliasing mistake it is.
 */
export function fixedClock(instant: Date): Clock {
  const fixed = instant.getTime()
  return { now: () => new Date(fixed) }
}

export interface MutableClock extends Clock {
  /** Move forward by a duration in milliseconds. */
  advance(milliseconds: number): void
  /** Jump straight to an instant, which is how a test lands exactly on a deadline. */
  set(instant: Date): void
}

/**
 * The fake clock the tests run seasons on.
 *
 * It refuses to go backwards. A test that rewound would assert the phases of a timeline
 * nobody can live through, and every such rewind is a mistake in the test rather than a
 * scenario worth covering -- clock skew is handled by deriving phase from stored
 * timestamps, not by pretending time reverses.
 */
export function mutableClock(start: Date): MutableClock {
  let current = start.getTime()

  const set = (instant: Date): void => {
    const next = instant.getTime()
    // An invalid Date is NaN, and NaN fails every comparison -- including the one
    // below, which would let it through and leave the clock permanently broken
    // somewhere downstream rather than here.
    if (!Number.isFinite(next)) throw new Error('a clock cannot be set to an invalid date')
    if (next < current) {
      throw new Error(
        `a clock cannot go backwards: ${new Date(current).toISOString()} -> ${instant.toISOString()}`,
      )
    }
    current = next
  }

  return {
    now: () => new Date(current),
    set,
    advance: (milliseconds) => {
      set(new Date(current + milliseconds))
    },
  }
}
