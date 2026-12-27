/**
 * Starting a season, and the question that locks the roster.
 *
 * These are the end-to-end answers M3 could not write: `seasons` and `rounds` did not
 * exist, so `isSeasonInProgress` returned a hardcoded false and every route test that
 * needed a locked roster had to mock it. The rules themselves were always real --
 * `canJoinLeague` and friends are tested exhaustively against both answers in core --
 * so what is new here is the *answer*, not the rule.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { mutableClock, planRound, toWallTime } from '@movie-league/core'
import { createTestDb, type TestDb } from '../testing/pglite'
import { rejectionMessage } from '../testing/rejection'
import { leagueMembers, leagues, profiles, rounds, seasons } from '../schema'
import { createLeague } from './leagues'
import { joinLeague, kickMember } from './roster'
import { getRunningSeason, isSeasonInProgress, SeasonError, startSeason } from './seasons'

let harness: TestDb
let leagueId: string

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ada = id(1)
const grace = id(2)
const alan = id(3)
const katherine = id(4)

const timeZone = 'America/New_York'
const opensAt = new Date('2027-01-04T15:00:00Z')

const settings = {
  plannedRounds: 6,
  dropLowest: true,
  prompt: 'best heist movie',
  opensAt,
}

beforeEach(async () => {
  harness = await createTestDb()

  for (const [userId, displayName] of [
    [ada, 'Ada'],
    [grace, 'Grace'],
    [alan, 'Alan'],
    [katherine, 'Katherine'],
  ] as const) {
    await harness.db.insert(profiles).values({ id: userId, displayName })
  }

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    commissionerId: ada,
    timeZone,
    inviteCode: 'ABC234',
  })
  leagueId = league.id
})

afterEach(async () => {
  await harness.close()
})

const fillRoster = async () => {
  await joinLeague(harness.db, { leagueId, userId: grace })
  await joinLeague(harness.db, { leagueId, userId: alan })
}

describe('startSeason', () => {
  it('refuses a league of fewer than three active members', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })

    await expect(startSeason(harness.db, { leagueId, ...settings })).rejects.toThrow(SeasonError)
    expect(await harness.db.select().from(seasons)).toHaveLength(0)
  })

  it('does not count a departed member toward the three', async () => {
    await fillRoster()
    await kickMember(harness.db, { leagueId, userId: alan })

    await expect(startSeason(harness.db, { leagueId, ...settings })).rejects.toThrow(SeasonError)
  })

  it('creates the season and round 1 together', async () => {
    await fillRoster()
    const { season, round } = await startSeason(harness.db, { leagueId, ...settings })

    expect(season.number).toBe(1)
    expect(season.plannedRounds).toBe(6)
    expect(season.dropLowest).toBe(true)
    expect(season.status).toBeNull()
    expect(round.index).toBe(1)
    expect(round.prompt).toBe('best heist movie')
    expect(round.status).toBe('active')
  })

  it('lays round 1 out from the duration template, in the league time zone', async () => {
    await fillRoster()
    const { round } = await startSeason(harness.db, { leagueId, ...settings })
    const planned = planRound(opensAt, timeZone)

    expect(round.submissionClosesAt.toISOString()).toBe(planned.submissionClosesAt.toISOString())
    expect(round.votingOpensAt.toISOString()).toBe(planned.votingOpensAt.toISOString())
    expect(round.votingClosesAt.toISOString()).toBe(planned.votingClosesAt.toISOString())
    expect(toWallTime(round.submissionClosesAt, timeZone).hour).toBe(20)
  })

  it('anchors the backstop on round 1s own deadline', async () => {
    await fillRoster()
    const { round } = await startSeason(harness.db, { leagueId, ...settings })

    expect(round.originalSubmissionDeadline.toISOString()).toBe(
      round.submissionClosesAt.toISOString(),
    )
  })

  it('records settings_locked_at as the instant round 1 opens', async () => {
    // Descriptive only -- the derivation reads round 1's opens_at. The two must
    // nonetheless agree, because a reader could reasonably believe either.
    await fillRoster()
    const { season, round } = await startSeason(harness.db, { leagueId, ...settings })

    expect(season.settingsLockedAt?.toISOString()).toBe(round.opensAt.toISOString())
  })

  it('refuses a second season while one is running', async () => {
    await fillRoster()
    await startSeason(harness.db, { leagueId, ...settings })

    await expect(startSeason(harness.db, { leagueId, ...settings })).rejects.toThrow(SeasonError)
  })

  it('numbers the next season after the previous one ended', async () => {
    await fillRoster()
    const first = await startSeason(harness.db, { leagueId, ...settings })
    await harness.db
      .update(seasons)
      .set({ status: 'complete', endedAt: new Date('2027-06-01T00:00:00Z') })
      .where(eq(seasons.id, first.season.id))

    const second = await startSeason(harness.db, { leagueId, ...settings })
    expect(second.season.number).toBe(2)
  })

  it('writes nothing at all when round 1 cannot be created', async () => {
    // The season row and round 1 are one transaction. A season with no round would
    // lock the roster and then have nothing to open.
    await fillRoster()
    expect(
      await rejectionMessage(startSeason(harness.db, { leagueId, ...settings, plannedRounds: 99 })),
    ).toMatch(/seasons_planned_rounds_in_bounds/)
    expect(await harness.db.select().from(seasons)).toHaveLength(0)
    expect(await harness.db.select().from(rounds)).toHaveLength(0)
  })

  it('refuses a league that does not exist', async () => {
    await expect(startSeason(harness.db, { leagueId: id(99), ...settings })).rejects.toThrow(
      SeasonError,
    )
  })
})

describe('isSeasonInProgress', () => {
  const clock = () => mutableClock(new Date('2027-01-04T14:00:00Z'))

  it('is false for a league that has never started one', async () => {
    expect(await isSeasonInProgress(harness.db, leagueId, clock().now())).toBe(false)
  })

  it('is false while round 1 is still scheduled', async () => {
    // The roster is open right up to the instant round 1 opens. A commissioner who
    // schedules a season for next week can still kick someone this week.
    await fillRoster()
    await startSeason(harness.db, { leagueId, ...settings })

    expect(await isSeasonInProgress(harness.db, leagueId, new Date('2027-01-04T14:59:59Z'))).toBe(
      false,
    )
  })

  it('is true from the moment round 1 opens', async () => {
    await fillRoster()
    await startSeason(harness.db, { leagueId, ...settings })

    expect(await isSeasonInProgress(harness.db, leagueId, opensAt)).toBe(true)
  })

  it('is false again once the season is complete', async () => {
    // SPEC.md: the commissioner's powers are available before round 1 and BETWEEN
    // seasons. A finished season must therefore stop locking the roster.
    await fillRoster()
    const { season } = await startSeason(harness.db, { leagueId, ...settings })
    await harness.db
      .update(seasons)
      .set({ status: 'complete', endedAt: new Date('2027-06-01T00:00:00Z') })
      .where(eq(seasons.id, season.id))

    expect(await isSeasonInProgress(harness.db, leagueId, new Date('2027-07-01T00:00:00Z'))).toBe(
      false,
    )
  })

  it('is false again once the season is abandoned', async () => {
    await fillRoster()
    const { season } = await startSeason(harness.db, { leagueId, ...settings })
    await harness.db
      .update(seasons)
      .set({ status: 'abandoned', endedAt: new Date('2027-03-01T00:00:00Z') })
      .where(eq(seasons.id, season.id))

    expect(await isSeasonInProgress(harness.db, leagueId, new Date('2027-04-01T00:00:00Z'))).toBe(
      false,
    )
  })

  it('does not answer for a different league', async () => {
    // One league's season must not lock another's roster. The join is on league_id
    // and a missing one would be invisible with a single league under test.
    await fillRoster()
    await startSeason(harness.db, { leagueId, ...settings })

    const other = await createLeague(harness.db, {
      name: 'Sunday Matinee',
      commissionerId: katherine,
      timeZone: 'Europe/London',
      inviteCode: 'XYZ789',
    })

    expect(await isSeasonInProgress(harness.db, other.id, opensAt)).toBe(false)
  })
})

describe('getRunningSeason', () => {
  it('is null before a season starts', async () => {
    expect(await getRunningSeason(harness.db, leagueId)).toBeNull()
  })

  it('returns the running one, and nothing once it ends', async () => {
    await fillRoster()
    const { season } = await startSeason(harness.db, { leagueId, ...settings })
    expect((await getRunningSeason(harness.db, leagueId))?.id).toBe(season.id)

    await harness.db
      .update(seasons)
      .set({ status: 'complete', endedAt: new Date('2027-06-01T00:00:00Z') })
      .where(eq(seasons.id, season.id))

    expect(await getRunningSeason(harness.db, leagueId)).toBeNull()
  })
})

describe('the roster, once round 1 has opened', () => {
  /**
   * SPEC.md § "Roster is locked": no joins, no leaves, no removals once round 1 opens.
   * The rule lives in core and the enforcement in the routes; what these prove is that
   * the fact those rules consult is now a real one. The route-level refusals are in
   * apps/web/tests/api/roster.test.ts.
   */
  beforeEach(async () => {
    await fillRoster()
    await startSeason(harness.db, { leagueId, ...settings })
  })

  it('reports locked at the instant round 1 opens, and open a moment before', async () => {
    const clock = mutableClock(new Date('2027-01-04T14:59:59Z'))
    expect(await isSeasonInProgress(harness.db, leagueId, clock.now())).toBe(false)

    clock.set(opensAt)
    expect(await isSeasonInProgress(harness.db, leagueId, clock.now())).toBe(true)
  })

  it('stays locked for the whole season, not just the first round', async () => {
    expect(await isSeasonInProgress(harness.db, leagueId, new Date('2027-05-01T00:00:00Z'))).toBe(
      true,
    )
  })

  it('still has a roster of three to lock', async () => {
    const members = await harness.db
      .select()
      .from(leagueMembers)
      .where(eq(leagueMembers.leagueId, leagueId))

    expect(members.filter((member) => member.status === 'active')).toHaveLength(3)
    expect(await harness.db.select().from(leagues)).toHaveLength(1)
  })
})
