import { describe, expect, it } from 'vitest'
import { fixedClock, mutableClock } from './clock'

/**
 * The `Clock` port, which is what keeps `new Date()` out of this package and out of the
 * route handlers. Nothing here reads the real time -- the instant always arrives from the
 * caller, which is the whole point.
 */

const start = new Date('2027-01-04T15:00:00Z')

describe('a fixed clock', () => {
  it('answers the instant it was given, every time', () => {
    const clock = fixedClock(start)
    expect(clock.now().toISOString()).toBe(start.toISOString())
    expect(clock.now().toISOString()).toBe(start.toISOString())
  })

  it('cannot be moved by mutating what it handed out', () => {
    // `Date` is mutable, so a caller that does `clock.now().setUTCHours(0)` would
    // otherwise reach into the clock and move it -- and in a fake clock driving a
    // season test, that failure would look like a scheduling bug.
    const clock = fixedClock(start)
    clock.now().setUTCFullYear(1999)
    expect(clock.now().toISOString()).toBe(start.toISOString())
  })

  it('cannot be moved by mutating the instant it was constructed from', () => {
    const seed = new Date(start)
    const clock = fixedClock(seed)
    seed.setUTCFullYear(1999)
    expect(clock.now().toISOString()).toBe(start.toISOString())
  })
})

describe('a mutable clock', () => {
  it('starts where it was told to', () => {
    expect(mutableClock(start).now().toISOString()).toBe(start.toISOString())
  })

  it('advances by a duration in milliseconds', () => {
    const clock = mutableClock(start)
    clock.advance(36 * 3_600_000)
    expect(clock.now().toISOString()).toBe('2027-01-06T03:00:00.000Z')
  })

  it('accumulates advances rather than restarting from the beginning', () => {
    const clock = mutableClock(start)
    clock.advance(3_600_000)
    clock.advance(3_600_000)
    expect(clock.now().toISOString()).toBe('2027-01-04T17:00:00.000Z')
  })

  it('jumps straight to an instant, which is how a test lands on a deadline', () => {
    const clock = mutableClock(start)
    clock.set(new Date('2027-02-01T01:00:00Z'))
    expect(clock.now().toISOString()).toBe('2027-02-01T01:00:00.000Z')
  })

  it('refuses to go backwards', () => {
    // A season test that silently rewound would assert the phases of a timeline
    // nobody will ever live through. Jumping back is always a mistake in the test,
    // so it fails loudly rather than producing a plausible-looking pass.
    const clock = mutableClock(start)
    expect(() => clock.advance(-1)).toThrow()
    expect(() => clock.set(new Date(start.getTime() - 1))).toThrow()
    expect(clock.now().toISOString()).toBe(start.toISOString())
  })

  it('allows a zero-length advance, which lands exactly on a boundary', () => {
    const clock = mutableClock(start)
    clock.advance(0)
    expect(clock.now().toISOString()).toBe(start.toISOString())
  })
})
