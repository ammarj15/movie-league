/**
 * The league's clock, as a file on disk.
 *
 * `lib/clock.ts` reads this file on every call when `E2E_CLOCK_FILE` names it, which is
 * what lets a six-round season -- five months of deadlines -- run in a few seconds
 * against a server that was built for production and knows nothing about tests.
 *
 * A file rather than a control endpoint for the reason given there: Next makes no
 * promise that a route handler and a Server Component share a module instance, so a
 * variable set over HTTP could be invisible to the page that read it. A path is the same
 * path from every bundle -- **and from every process**, which matters just as much here:
 * Playwright runs each spec in a worker of its own, and this is how a spec moves a clock
 * that the global setup created.
 *
 * Only ever moved **forward** within one spec. `mutableClock` in `packages/core` refuses
 * to rewind, and while nothing here enforces that, a round whose deadline un-passes is
 * not a state the app is written to survive.
 */

import { readFileSync, writeFileSync } from 'node:fs'

/**
 * Where the season starts.
 *
 * A Monday at 14:00 UTC, matching `testClockStart` in the vitest harness, so a fixture
 * date that appears in both suites means the same day of the week in both. Afternoon
 * rather than evening: SPEC.md § Durations notes that a season started between the
 * deadline hour and midnight gets a submission window up to four hours short, and that
 * is a rule worth testing deliberately rather than tripping over by accident.
 */
export const seasonStart = new Date('2027-01-04T14:00:00.000Z')

export interface LeagueClock {
  /** The instant the server currently believes it is. */
  now(): Date
  /** Jump to an absolute instant. */
  set(instant: Date): void
  /** Jump forward, in whole days. Returns the new instant. */
  advanceDays(days: number): Date
}

export function leagueClock(path: string): LeagueClock {
  const now = () =>
    new Date(String((JSON.parse(readFileSync(path, 'utf8')) as { now: string }).now))

  const set = (instant: Date) => {
    writeFileSync(path, JSON.stringify({ now: instant.toISOString() }))
  }

  return {
    now,
    set,
    advanceDays: (days) => {
      // Plain 24-hour days. Deadlines are generated in league-local calendar terms by
      // `packages/core`, which is where DST is reasoned about; this is a test moving a
      // wall clock, and the leagues these specs create sit in UTC on purpose.
      const instant = new Date(now().getTime() + days * 86_400_000)
      set(instant)
      return instant
    },
  }
}
