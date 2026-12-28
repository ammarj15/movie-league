import { describe, expect, it } from 'vitest'
import {
  addLocalDays,
  deadlineAfter,
  fromWallTime,
  isAtDeadlineHour,
  offsetMinutesAt,
  toWallTime,
} from './time'

/**
 * Every fixture below is a real transition, checked against the platform's own zone data
 * before it was written down rather than recalled:
 *
 *   America/New_York   spring forward 2027-03-14, 02:00 -> 03:00 (-5h becomes -4h)
 *                      fall back      2027-11-07, 02:00 -> 01:00 (-4h becomes -5h)
 *   Australia/Lord_Howe spring forward 2027-10-03, 02:00 -> 02:30 (+10:30 becomes +11)
 *                      fall back      2027-04-04, 02:00 -> 01:30 (+11 becomes +10:30)
 *
 * Lord Howe earns its place by shifting **thirty** minutes. An implementation that assumes
 * an hour passes every New York test and fails every one of these.
 */
const ny = 'America/New_York'
const lordHowe = 'Australia/Lord_Howe'

const at = (iso: string): Date => new Date(iso)

describe('reading an instant as league-local wall-clock fields', () => {
  it('decomposes a UTC instant into the league time zone', () => {
    expect(toWallTime(at('2027-01-15T20:00:00Z'), ny)).toEqual({
      year: 2027,
      month: 1,
      day: 15,
      hour: 15,
      minute: 0,
      second: 0,
    })
  })

  it('reads midnight as hour 0, not hour 24', () => {
    // Intl's default hour cycle for en-US renders local midnight as "24" under
    // hour12: false, which silently puts every midnight on the previous day. The
    // implementation must ask for h23.
    const wall = toWallTime(at('2027-01-15T05:30:00Z'), ny)
    expect(wall.hour).toBe(0)
    expect(wall.day).toBe(15)
  })

  it('crosses the date line in the right direction', () => {
    const wall = toWallTime(at('2027-01-15T20:00:00Z'), lordHowe)
    expect(wall).toEqual({ year: 2027, month: 1, day: 16, hour: 7, minute: 0, second: 0 })
  })
})

describe('the offset a zone is keeping at an instant', () => {
  it('is minutes to add to UTC to get local time', () => {
    expect(offsetMinutesAt(at('2027-01-15T12:00:00Z'), ny)).toBe(-300)
    expect(offsetMinutesAt(at('2027-07-15T12:00:00Z'), ny)).toBe(-240)
  })

  it('handles a zone whose offset is not a whole hour', () => {
    expect(offsetMinutesAt(at('2027-01-15T12:00:00Z'), lordHowe)).toBe(660)
    expect(offsetMinutesAt(at('2027-06-15T12:00:00Z'), lordHowe)).toBe(630)
  })
})

describe('turning league-local wall-clock fields back into an instant', () => {
  const wall = (
    year: number,
    month: number,
    day: number,
    hour: number,
    minute = 0,
  ): Parameters<typeof fromWallTime>[0] => ({ year, month, day, hour, minute, second: 0 })

  it('round-trips an ordinary instant', () => {
    const instant = at('2027-01-15T20:00:00Z')
    expect(fromWallTime(toWallTime(instant, ny), ny).toISOString()).toBe(instant.toISOString())
  })

  it('round-trips through a zone that is half an hour off the hour', () => {
    const instant = at('2027-06-15T09:30:00Z')
    expect(fromWallTime(toWallTime(instant, lordHowe), lordHowe).toISOString()).toBe(
      instant.toISOString(),
    )
  })

  describe('a wall time that happens twice, when the clocks go back', () => {
    // 2027-11-07 01:30 in New York exists at 05:30Z (still on -4) and again at
    // 06:30Z (now on -5). The policy is the EARLIER instant: a deadline should
    // fall at the first moment it can, not get an extra hour from an accident of
    // the calendar.
    it('takes the earlier of the two instants', () => {
      expect(fromWallTime(wall(2027, 11, 7, 1, 30), ny).toISOString()).toBe(
        '2027-11-07T05:30:00.000Z',
      )
    })

    it('takes the earlier instant in a half-hour zone too', () => {
      // 2027-04-04 01:45 at Lord Howe exists at 14:45Z on the 3rd (+11) and again
      // at 15:15Z (+10:30).
      expect(fromWallTime(wall(2027, 4, 4, 1, 45), lordHowe).toISOString()).toBe(
        '2027-04-03T14:45:00.000Z',
      )
    })
  })

  describe('a wall time that never happens, when the clocks go forward', () => {
    // The policy is to shift FORWARD by the width of the gap, which is what you get
    // by reading the nonexistent wall time with the offset in force before the
    // transition. Shifting backward would be the other obvious choice and is wrong
    // here: it would quietly pull a deadline earlier, which is the one direction
    // SPEC.md never allows a deadline to move.
    it('shifts forward by the hour that was skipped', () => {
      const instant = fromWallTime(wall(2027, 3, 14, 2, 30), ny)
      expect(instant.toISOString()).toBe('2027-03-14T07:30:00.000Z')
      expect(toWallTime(instant, ny).hour).toBe(3)
      expect(toWallTime(instant, ny).minute).toBe(30)
    })

    it('shifts forward by the half hour that was skipped', () => {
      const instant = fromWallTime(wall(2027, 10, 3, 2, 15), lordHowe)
      expect(instant.toISOString()).toBe('2027-10-02T15:45:00.000Z')
      expect(toWallTime(instant, lordHowe)).toMatchObject({ day: 3, hour: 2, minute: 45 })
    })
  })
})

describe('adding days in league-local calendar terms', () => {
  it('keeps the local wall-clock time across a spring-forward boundary', () => {
    // SPEC.md § Durations: "+21 days" means the same wall-clock hour 21 local days
    // later, not 504 fixed hours. 2027-03-01 20:00 in New York is on -5; 21 days
    // later the zone is on -4, so the instants are 21x24 MINUS one hour apart.
    const start = fromWallTime({ year: 2027, month: 3, day: 1, hour: 20, minute: 0, second: 0 }, ny)
    const end = addLocalDays(start, 21, ny)

    expect(toWallTime(end, ny)).toEqual({
      year: 2027,
      month: 3,
      day: 22,
      hour: 20,
      minute: 0,
      second: 0,
    })
    expect(end.getTime() - start.getTime()).toBe((21 * 24 - 1) * 3_600_000)
  })

  it('keeps the local wall-clock time across a fall-back boundary', () => {
    const start = fromWallTime(
      { year: 2027, month: 10, day: 25, hour: 20, minute: 0, second: 0 },
      ny,
    )
    const end = addLocalDays(start, 21, ny)

    expect(toWallTime(end, ny).hour).toBe(20)
    expect(end.getTime() - start.getTime()).toBe((21 * 24 + 1) * 3_600_000)
  })

  it('handles a half-hour transition', () => {
    const start = fromWallTime(
      { year: 2027, month: 9, day: 20, hour: 20, minute: 0, second: 0 },
      lordHowe,
    )
    const end = addLocalDays(start, 21, lordHowe)

    expect(toWallTime(end, lordHowe).hour).toBe(20)
    expect(end.getTime() - start.getTime()).toBe(21 * 24 * 3_600_000 - 30 * 60_000)
  })

  it('is the identity for zero days', () => {
    const instant = at('2027-01-15T20:00:00Z')
    expect(addLocalDays(instant, 0, ny).toISOString()).toBe(instant.toISOString())
  })

  it('rolls over month and year boundaries', () => {
    const start = fromWallTime(
      { year: 2027, month: 12, day: 28, hour: 20, minute: 0, second: 0 },
      ny,
    )
    expect(toWallTime(addLocalDays(start, 7, ny), ny)).toMatchObject({
      year: 2028,
      month: 1,
      day: 4,
    })
  })
})

describe('generating a deadline at the league-local deadline hour', () => {
  const hour = 20

  it('lands at the deadline hour, the given number of local days on', () => {
    // 09:00 on the 15th, three days on, is 20:00 on the 18th -- 3d11h of window.
    const anchor = at('2027-01-15T14:00:00Z')
    const deadline = deadlineAfter(anchor, 3, ny, hour)

    expect(toWallTime(deadline, ny)).toEqual({
      year: 2027,
      month: 1,
      day: 18,
      hour: 20,
      minute: 0,
      second: 0,
    })
  })

  it('gives exactly the stated number of days when the anchor is already at the hour', () => {
    // Every round after the first chains from a 20:00 instant, so this is the
    // common case: the window is exactly N local days and nothing is pushed.
    const anchor = fromWallTime({ year: 2027, month: 1, day: 15, hour, minute: 0, second: 0 }, ny)
    const deadline = deadlineAfter(anchor, 3, ny, hour)

    expect(toWallTime(deadline, ny)).toMatchObject({ day: 18, hour })
    expect(deadline.getTime() - anchor.getTime()).toBe(3 * 24 * 3_600_000)
  })

  it('still lands on the Nth day when the anchor is past the deadline hour', () => {
    // The rule is "the deadline hour, three local days on", not "at least 72
    // hours away". A season started at 23:00 gets 2d21h to submit in. That is
    // the whole cost, it is bounded by the four hours between the deadline hour
    // and midnight, and it reaches only the first round of a season -- every
    // later round chains from a 20:00 instant and is exact.
    const anchor = fromWallTime(
      { year: 2027, month: 1, day: 15, hour: 23, minute: 0, second: 0 },
      ny,
    )
    const deadline = deadlineAfter(anchor, 3, ny, hour)

    expect(toWallTime(deadline, ny)).toMatchObject({ day: 18, hour })
    expect(deadline.getTime() - anchor.getTime()).toBe((3 * 24 - 3) * 3_600_000)
  })

  it('is bounded: the shortfall never exceeds the gap to midnight', () => {
    // Swept across every hour of a day, so the claim in the comment above is
    // measured rather than asserted once at a convenient value.
    for (let startHour = 0; startHour < 24; startHour += 1) {
      const anchor = fromWallTime(
        { year: 2027, month: 1, day: 15, hour: startHour, minute: 0, second: 0 },
        ny,
      )
      const elapsed = deadlineAfter(anchor, 3, ny, hour).getTime() - anchor.getTime()
      expect(elapsed).toBeGreaterThan((3 * 24 - 4) * 3_600_000)
      expect(elapsed).toBeLessThanOrEqual((3 * 24 + 20) * 3_600_000)
    }
  })

  it('agrees with addLocalDays whenever the anchor is at the deadline hour', () => {
    // The two must not drift apart: the submission deadline is generated by
    // deadlineAfter and everything downstream of it by addLocalDays, and both
    // are supposed to mean the same thing.
    const anchor = fromWallTime({ year: 2027, month: 3, day: 1, hour, minute: 0, second: 0 }, ny)
    expect(deadlineAfter(anchor, 21, ny, hour).toISOString()).toBe(
      addLocalDays(anchor, 21, ny).toISOString(),
    )
  })
})

/**
 * The sweep that should have existed from the start.
 *
 * Every DST test above happens to avoid the path production actually uses. `addLocalDays`
 * and `deadlineAfter` build their target by adding to the `day` field and leaving it
 * out of range -- day 42 of February -- so a bug in handling that is invisible to any
 * test whose arithmetic stays inside one month, or whose result lands clear of a
 * transition. The original pair of tests did both.
 *
 * This sweeps every start date across a DST month in two zones with different shift
 * widths and asserts the only thing that matters: the deadline hour never moves. It
 * fails on 2027-03-14 against the implementation that shipped an hour earlier.
 */
describe('the deadline hour survives every crossing', () => {
  const hour = 20

  const sweep = (timeZone: string, year: number, month: number, days: number) => {
    const offenders: string[] = []
    for (let day = 1; day <= 31; day += 1) {
      const anchor = fromWallTime({ year, month, day, hour, minute: 0, second: 0 }, timeZone)
      // A day that does not exist in this month rolls into the next one; harmless,
      // it just makes the sweep slightly longer than the month.
      for (const landed of [
        addLocalDays(anchor, days, timeZone),
        deadlineAfter(anchor, days, timeZone, hour),
      ]) {
        const wall = toWallTime(landed, timeZone)
        if (wall.hour !== hour || wall.minute !== 0) {
          offenders.push(
            `${year}-${month}-${day} +${days}d -> ${wall.day}/${wall.month} ${wall.hour}:${String(wall.minute).padStart(2, '0')}`,
          )
        }
      }
    }
    return offenders
  }

  it.each([
    ['America/New_York', 2027, 2, 21],
    ['America/New_York', 2027, 3, 21],
    ['America/New_York', 2027, 10, 21],
    ['America/New_York', 2027, 11, 21],
    // The 30-day backstop step, which overflows a month almost every time.
    ['America/New_York', 2027, 2, 30],
    ['America/New_York', 2027, 10, 30],
    // Thirty-minute shifts, where an hour-shaped assumption survives New York.
    ['Australia/Lord_Howe', 2027, 3, 21],
    ['Australia/Lord_Howe', 2027, 9, 21],
    ['Australia/Lord_Howe', 2027, 3, 30],
  ])('%s, from every day of month %i, +%i local days', (timeZone, year, month, days) => {
    expect(sweep(timeZone as string, year as number, month as number, days as number)).toEqual([])
  })
})

describe('whether a deadline sits at the league deadline hour', () => {
  // The UI prints "set 20:00 <zone>" beside a deadline, and that note has to be true.
  // Every deadline generated from the duration template is at that hour; a round that
  // closed early measures its chain from the moment the last member submitted, so its
  // voting deadline lands at whatever minute that was. The live run for M5 found the
  // note printed beside 7:36 PM.
  const ny = 'America/New_York'

  it('is true for a deadline the template generated', () => {
    expect(isAtDeadlineHour(deadlineAfter(at('2027-01-04T15:00:00Z'), 3, ny, 20), ny, 20)).toBe(
      true,
    )
  })

  it('is false for an instant that merely shares the hour', () => {
    // 20:30 local is still "8 PM", and the note would still be wrong.
    expect(isAtDeadlineHour(new Date('2027-01-08T01:30:00Z'), ny, 20)).toBe(false)
  })

  it('is false for a chain measured from an early close', () => {
    // The third film landed 2027-01-05 19:36 local, so voting opens at 19:36, not 20:00.
    const closedEarly = addLocalDays(new Date('2027-01-06T00:36:08Z'), 21, ny)
    expect(isAtDeadlineHour(closedEarly, ny, 20)).toBe(false)
  })

  it("answers in the league zone, not the reader's", () => {
    // 20:00 in New York is 01:00 in London: the same instant, and only one of the two
    // answers is the one the note is about.
    const deadline = deadlineAfter(at('2027-01-04T15:00:00Z'), 3, ny, 20)
    expect(isAtDeadlineHour(deadline, ny, 20)).toBe(true)
    expect(isAtDeadlineHour(deadline, 'Europe/London', 20)).toBe(false)
  })
})
