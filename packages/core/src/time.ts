/**
 * Calendar arithmetic in a league's own time zone.
 *
 * SPEC.md § Durations: "All durations are added in league-local calendar terms, then
 * converted to UTC -- '+21 days' means the same wall-clock hour 21 local days later, not
 * 504 fixed hours." Adding fixed hours to an absolute instant drifts every deadline to
 * 19:00 or 21:00 across a DST boundary, which is exactly the bug the DST tests exist to
 * catch.
 *
 * This is hand-rolled on `Intl`, which carries the zone database the platform already
 * ships. `Temporal` would express all of it in a line each, and is the right answer the
 * moment Node has it -- this project runs on Node 22, where `globalThis.Temporal` is
 * undefined. The alternative was a polyfill, and `packages/core` has no runtime
 * dependencies for good reasons (see DECISIONS.md).
 */

/** League-local wall-clock fields. `month` is 1-12, as a human writes it. */
export interface WallTime {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly second: number
}

const minute = 60_000

/**
 * `hourCycle: 'h23'` is not decoration. The en-US default under `hour12: false` renders
 * local midnight as **24**, which would silently put every midnight on the day before.
 */
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  // Constructing a DateTimeFormat is the expensive part of all of this, and the phase
  // function calls it several times per round per request.
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

/** Read an instant as the wall-clock time a member in the league's zone would see. */
export function toWallTime(instant: Date, timeZone: string): WallTime {
  const fields: Record<string, number> = {}
  for (const part of formatterFor(timeZone).formatToParts(instant)) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value)
  }

  return {
    year: fields.year ?? 0,
    month: fields.month ?? 1,
    day: fields.day ?? 1,
    hour: fields.hour ?? 0,
    minute: fields.minute ?? 0,
    second: fields.second ?? 0,
  }
}

/** The same fields, read as though they were UTC. The pivot for every conversion below. */
const asIfUtc = (wall: WallTime): number =>
  Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)

/**
 * Carry an out-of-range field into the next one: day 42 of February is 14 March.
 *
 * `addLocalDays` and `deadlineAfter` both build their target by adding to `day` and
 * leaving the result unnormalised, because `Date.UTC` carries it anyway. That is fine
 * for the pivot -- and was a bug everywhere the raw fields were then COMPARED against a
 * real wall time, which is normalised by construction and so could never match. See
 * DECISIONS.md.
 */
function normaliseWall(wall: WallTime): WallTime {
  const carried = new Date(asIfUtc(wall))
  return {
    year: carried.getUTCFullYear(),
    month: carried.getUTCMonth() + 1,
    day: carried.getUTCDate(),
    hour: carried.getUTCHours(),
    minute: carried.getUTCMinutes(),
    second: carried.getUTCSeconds(),
  }
}

/**
 * Minutes to **add to UTC** to get local time: -300 for New York in January, +630 for
 * Lord Howe in winter. Derived by differencing rather than by parsing a `longOffset`
 * name, so a zone on a half-hour or quarter-hour offset needs no special case.
 */
export function offsetMinutesAt(instant: Date, timeZone: string): number {
  return (asIfUtc(toWallTime(instant, timeZone)) - instant.getTime()) / minute
}

const sameWallTime = (a: WallTime, b: WallTime): boolean =>
  a.year === b.year &&
  a.month === b.month &&
  a.day === b.day &&
  a.hour === b.hour &&
  a.minute === b.minute &&
  a.second === b.second

/**
 * Turn league-local wall-clock fields into the instant they name.
 *
 * The common case is one guess and one correction: read the fields as if they were UTC,
 * look up the offset near that instant, subtract it, and confirm the offset did not
 * change across the move. Twice a year it does, and then the wall time is either
 * **ambiguous** (the clocks went back, so it happens twice) or **nonexistent** (they
 * went forward, so it never happens):
 *
 * - Ambiguous: take the **earlier** instant. A deadline falls at the first moment it
 *   can, rather than collecting an extra hour from an accident of the calendar.
 * - Nonexistent: shift **forward** by the width of the gap, which is what reading the
 *   fields with the pre-transition offset gives. The other obvious choice -- shifting
 *   back -- would pull a deadline earlier, and SPEC.md never lets a deadline move in
 *   that direction.
 *
 * Both only arise when `deadlineHourLocal` collides with a transition, which no zone
 * currently does at 20:00. They are handled and tested anyway: this is a general
 * conversion, the zone database changes by political decision rather than by rule, and
 * an unhandled gap here would produce a deadline silently an hour out.
 */
export function fromWallTime(input: WallTime, timeZone: string): Date {
  // Normalised FIRST, because the round-trip check below compares against it. A caller
  // passing `{month: 2, day: 42}` is asking for 14 March, and `toWallTime` will only
  // ever answer in carried form.
  const wall = normaliseWall(input)
  const pivot = asIfUtc(wall)
  const day = 24 * 60 * minute

  // Both offsets a transition near this wall time could possibly be in, sampled a day
  // either side rather than at the pivot itself. Probing only near the pivot is the
  // obvious shortcut and is wrong: for an ambiguous wall time the pivot and its first
  // correction can both land on the *same* side of the transition, in which case the
  // search converges on a perfectly valid instant that happens to be the later of the
  // two -- the opposite of the stated policy, and silently so.
  //
  // A day's reach assumes no zone changes offset twice within 48 hours, which no zone
  // in the IANA database has done in the era this league operates in.
  const before = offsetMinutesAt(new Date(pivot - day), timeZone)
  const after = offsetMinutesAt(new Date(pivot + day), timeZone)
  if (before === after) return new Date(pivot - before * minute)

  const candidates = [pivot - before * minute, pivot - after * minute]
  const valid = candidates.filter((candidate) =>
    sameWallTime(toWallTime(new Date(candidate), timeZone), wall),
  )

  // One match is the ordinary near-a-transition case; two means the wall time happens
  // twice, and the earlier instant wins.
  if (valid.length > 0) return new Date(Math.min(...valid))

  // Neither reads back: the wall time falls in a gap. A gap only ever comes from the
  // offset jumping forward, so the smaller offset is the one in force before the
  // transition, and using it lands past the gap by exactly the gap's width.
  return new Date(pivot - Math.min(before, after) * minute)
}

/** Add days in the league's calendar, holding the local wall-clock time fixed. */
export function addLocalDays(instant: Date, days: number, timeZone: string): Date {
  const wall = toWallTime(instant, timeZone)
  // Date.UTC normalises an out-of-range day, so month and year ends need no arithmetic
  // of their own: day 38 of January is 7 February.
  return fromWallTime({ ...wall, day: wall.day + days }, timeZone)
}

/**
 * The deadline `days` local days after `anchor`, at the league's deadline hour.
 *
 * SPEC.md § Durations generates deadlines at 20:00 league-local so that "tonight" means
 * the same day to everyone in the league's zone and a deadline never lands while the
 * whole group is asleep. The rule is exactly that -- the deadline hour, `days` local
 * days on -- and not "at least `days` × 24 hours away".
 *
 * **So a window can be up to four hours short of its nominal length**, and only ever
 * that: the shortfall is `anchor's local time − 20:00`, which is non-zero only when the
 * anchor falls between the deadline hour and midnight. Every round but the first chains
 * from a 20:00 instant and is exact, so this reaches one submission window, in a season
 * started late in the evening, which auto-extends anyway if it does not fill. Pushing to
 * the next day instead would turn that case into a window of nearly *four* days, a
 * larger distortion in the other direction, and would make the deadline no longer the
 * date a member can compute in their head. See DECISIONS.md.
 *
 * The guard below is therefore not that rule: it only keeps the result strictly after
 * the anchor, which matters if a duration is ever configured to 0.
 */
export function deadlineAfter(
  anchor: Date,
  days: number,
  timeZone: string,
  hourLocal: number,
): Date {
  const wall = toWallTime(anchor, timeZone)
  const atHour = (offset: number): Date =>
    fromWallTime(
      { ...wall, day: wall.day + offset, hour: hourLocal, minute: 0, second: 0 },
      timeZone,
    )

  const deadline = atHour(days)
  return deadline.getTime() > anchor.getTime() ? deadline : atHour(days + 1)
}

/** The later of two instants. Named, because SPEC.md's rules are stated in terms of it. */
export const latest = (a: Date, b: Date): Date => (a.getTime() >= b.getTime() ? a : b)

/** The earlier of two instants. */
export const earliest = (a: Date, b: Date): Date => (a.getTime() <= b.getTime() ? a : b)

/**
 * Whether a deadline really falls at the league's deadline hour.
 *
 * Every deadline generated from the duration template does -- that is the point of
 * `deadlineAfter`, and the UI says so beside each one. A deadline that came from
 * somewhere else does not: when a round closes early, the chain is measured from the
 * moment the last member submitted, so voting opens at 19:36 local and a note reading
 * "set 20:00" is simply false. Asking the calendar is the only way to tell, because by
 * then the two kinds of deadline are the same type.
 */
export const isAtDeadlineHour = (
  instant: Date,
  timeZone: string,
  deadlineHour: number,
): boolean => {
  const wall = toWallTime(instant, timeZone)
  return wall.hour === deadlineHour && wall.minute === 0 && wall.second === 0
}
