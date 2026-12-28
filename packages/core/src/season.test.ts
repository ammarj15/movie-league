import { describe, expect, it } from 'vitest'
import { mutableClock } from './clock'
import { LeagueError } from './league'
import {
  effectiveDeadlines,
  roundPhase,
  type RoundPhase,
  type RoundSchedule,
  type RoundState,
  type RoundTimes,
} from './round'
import { canAppendRound, planRound, validateSeasonSettings } from './season'
import { toWallTime } from './time'

const ny = 'America/New_York'

describe('planning a round from the duration template', () => {
  it('generates the deadline it is waiting for at the league-local deadline hour', () => {
    const times = planRound(new Date('2027-01-04T15:00:00Z'), ny)

    expect(times.opensAt.toISOString()).toBe('2027-01-04T15:00:00.000Z')
    // Three local days on, at 20:00 in New York.
    expect(times.submissionClosesAt.toISOString()).toBe('2027-01-08T01:00:00.000Z')
  })

  it('writes the two voting timestamps as a floor, not as a prediction', () => {
    // They are the EARLIEST those deadlines could ever fall -- 21 and 25 local days
    // past `opens_at`, where they would land if every member submitted the instant
    // the round opened. `effectiveDeadlines` takes max(stored, derived), so a value
    // written here can only ever hold a deadline open. Writing the template's own
    // prediction instead would hold every round open past its early close, cancelling
    // SPEC.md § "A phase ends when its work is done" for any league that keeps up.
    const times = planRound(new Date('2027-01-04T15:00:00Z'), ny)

    expect(times.votingOpensAt.toISOString()).toBe('2027-01-25T15:00:00.000Z')
    expect(times.votingClosesAt.toISOString()).toBe('2027-01-29T15:00:00.000Z')
    expect(times.votingOpensAt.getTime()).toBeLessThan(
      new Date('2027-01-29T01:00:00.000Z').getTime(),
    )
  })

  it('anchors the backstop by copying the submission deadline', () => {
    // `original_submission_deadline` is what the 30-day backstop counts from, so a
    // plan that forgot to set it would make the round expire from the epoch.
    const times = planRound(new Date('2027-01-04T15:00:00Z'), ny)
    expect(times.originalSubmissionDeadline.toISOString()).toBe(
      times.submissionClosesAt.toISOString(),
    )
  })

  it('puts the submission deadline at 20:00 in the league time zone', () => {
    const times = planRound(new Date('2027-07-04T15:00:00Z'), ny)
    expect(toWallTime(times.submissionClosesAt, ny)).toMatchObject({
      hour: 20,
      minute: 0,
      second: 0,
    })
  })

  it('puts every deadline a member is ever shown at 20:00, floors included', () => {
    // The floors are at whatever hour the round opened, which is the point of them;
    // what a member reads is the EFFECTIVE chain, and that is generated from the
    // submission deadline and therefore always at the deadline hour.
    const times = planRound(new Date('2027-07-04T15:00:00Z'), ny)
    const schedule = effectiveDeadlines(
      {
        status: 'active',
        prompt: 'p',
        timeZone: ny,
        times,
        submittedAt: [],
        activeMembers: 5,
        ballotsCast: 0,
      },
      times.opensAt,
    )

    for (const deadline of [
      schedule.submissionCloses,
      schedule.votingOpens,
      schedule.votingCloses,
    ]) {
      expect(toWallTime(deadline, ny)).toMatchObject({ hour: 20, minute: 0, second: 0 })
    }
  })
})

describe('season settings', () => {
  const settings = { plannedRounds: 6, dropLowest: true, activeMembers: 3 }

  it('accepts the whole legal range', () => {
    for (const plannedRounds of [4, 5, 6, 7, 8]) {
      expect(validateSeasonSettings({ ...settings, plannedRounds }).plannedRounds).toBe(
        plannedRounds,
      )
    }
  })

  it('rejects a season shorter than four rounds or longer than eight', () => {
    expect(() => validateSeasonSettings({ ...settings, plannedRounds: 3 })).toThrow(LeagueError)
    expect(() => validateSeasonSettings({ ...settings, plannedRounds: 9 })).toThrow(LeagueError)
  })

  it('rejects a round count that is not a whole number', () => {
    expect(() => validateSeasonSettings({ ...settings, plannedRounds: 6.5 })).toThrow(LeagueError)
  })

  it('rejects a league of fewer than three active members', () => {
    // SPEC.md § "Starting a season requires 3 members": a round needs 3
    // submissions, so a 2-person league could never run one.
    expect(() => validateSeasonSettings({ ...settings, activeMembers: 2 })).toThrow(LeagueError)
    expect(validateSeasonSettings({ ...settings, activeMembers: 3 }).plannedRounds).toBe(6)
  })

  it('carries drop-lowest through as given', () => {
    expect(validateSeasonSettings({ ...settings, dropLowest: false }).dropLowest).toBe(false)
  })
})

describe('adding a round mid-season', () => {
  it('allows it until planned_rounds reaches the hard maximum of eight', () => {
    // The gate is `planned_rounds`, not how many `rounds` rows exist. SPEC.md:
    // "Adding a round updates planned_rounds; attempting to exceed 8 is rejected."
    // A replacement for a cancelled round is appended WITHOUT touching it, which is
    // how a season's round indexes can pass 8 while the rounds that score stay at 8.
    expect(canAppendRound(4)).toBe(true)
    expect(canAppendRound(7)).toBe(true)
    expect(canAppendRound(8)).toBe(false)
  })
})

/**
 * SPEC.md's M4 verification: a full season, run in milliseconds by advancing a fake
 * clock and asserting the phase at each boundary. Nothing persists anything and no
 * scheduler exists; the phases come out of the timestamps and the clock alone.
 *
 * The chain crosses the 2027-03-14 spring-forward boundary in round 3, which is the
 * point of starting it in January: round 3's watching window is 21 local days and
 * therefore **503** absolute hours, not 504. An implementation adding fixed hours
 * keeps every deadline a notch off 20:00 from there on and fails the last assertion.
 */
describe('a six-round season, driven by a fake clock', () => {
  const filled = (times: RoundTimes): RoundState => ({
    status: 'active',
    prompt: 'best heist movie',
    timeZone: ny,
    times,
    // Three films, all in on the day the round opened.
    submittedAt: [0, 1, 2].map((n) => new Date(times.opensAt.getTime() + (n + 1) * 3_600_000)),
    // Five active members, so three films is a round still waiting on two people.
    // This test is about the calendar -- chaining six rounds across a DST boundary --
    // and a league that closed early would never reach the deadlines being asserted.
    // The early close has its own tests in round.test.ts.
    activeMembers: 5,
    // And nobody has voted, for the same reason: a round whose ballots were all in
    // would skip the voting window this test walks through.
    ballotsCast: 0,
  })

  it('walks scheduled -> submitting -> watching -> voting -> awaiting, six times', () => {
    const clock = mutableClock(new Date('2027-01-04T14:00:00Z'))
    const walked: RoundPhase[] = []
    let opensAt = new Date('2027-01-04T15:00:00Z')
    const plans: RoundTimes[] = []
    const schedules: RoundSchedule[] = []

    // Only round 1 is ever observed before it opens. Every later round opens at the
    // instant its predecessor's voting closed -- chained, never overlapping -- so
    // there is no moment at which round 2 exists and is not yet open.
    expect(roundPhase(filled(planRound(opensAt, ny)), clock.now())).toBe('scheduled')

    for (let index = 1; index <= 6; index += 1) {
      const times = planRound(opensAt, ny)
      plans.push(times)
      const state = filled(times)
      // The EFFECTIVE chain, which is what a member is shown and what the round
      // actually runs on. The stored voting timestamps are floors -- the earliest
      // those deadlines could fall -- and walking those would be asserting against a
      // schedule nobody ever sees.
      const schedule = effectiveDeadlines(state, times.opensAt)
      schedules.push(schedule)

      for (const boundary of [
        times.opensAt,
        schedule.submissionCloses,
        schedule.votingOpens,
        schedule.votingCloses,
      ]) {
        clock.set(boundary)
        walked.push(roundPhase(state, clock.now()))
      }

      opensAt = schedule.votingCloses
    }

    expect(walked).toEqual(
      Array.from({ length: 6 }).flatMap(() => [
        'submitting',
        'watching',
        'voting',
        'awaiting_finalisation',
      ]),
    )

    // Round N+1 opens the moment round N's voting closes: chained, never overlapping.
    expect(plans.slice(1).map((times) => times.opensAt.toISOString())).toEqual(
      schedules.slice(0, -1).map((schedule) => schedule.votingCloses.toISOString()),
    )

    // Every deadline in the whole season sits at 20:00 league-local, DST or not.
    for (const schedule of schedules) {
      for (const deadline of [
        schedule.submissionCloses,
        schedule.votingOpens,
        schedule.votingCloses,
      ]) {
        expect(toWallTime(deadline, ny).hour).toBe(20)
      }
    }

    // The DST proof: round 3 watches across spring forward and loses an absolute
    // hour; every other round's watching window is a flat 504.
    const watchingHours = schedules.map(
      (schedule) =>
        (schedule.votingOpens.getTime() - schedule.submissionCloses.getTime()) / 3_600_000,
    )
    expect(watchingHours).toEqual([504, 504, 503, 504, 504, 504])
  })
})
