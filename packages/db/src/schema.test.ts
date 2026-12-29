/**
 * What the database itself refuses to store. These are not tests of our query functions:
 * each one writes a row that violates a constraint and asserts Postgres rejects it, so
 * the guarantee survives a future query that forgets to check.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from './testing/pglite'
import { rejectionMessage } from './testing/rejection'
import { eq } from 'drizzle-orm'
import { leagueMembers, leagues, profiles, roundResults, rounds, seasons } from './schema'

let harness: TestDb

beforeEach(async () => {
  harness = await createTestDb()
})

afterEach(async () => {
  await harness.close()
})

const tables = [
  'profiles',
  'leagues',
  'league_members',
  'seasons',
  'rounds',
  'films',
  'submissions',
  'watches',
  'votes',
  'round_results',
  'notifications',
] as const

const seedProfile = async (id: string, displayName: string) => {
  await harness.db.insert(profiles).values({ id, displayName })
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe('row level security', () => {
  it('is enabled on every table', async () => {
    const { rows } = await harness.client.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
       ORDER BY relname`,
    )

    const byName = new Map(rows.map((row) => [row.relname, row.relrowsecurity]))
    for (const table of tables) {
      expect(byName.get(table), `${table} must have RLS enabled`).toBe(true)
    }
  })

  it('has no policies at all', async () => {
    // Zero policies with RLS on is a blanket deny for every role that does not bypass
    // it -- which is every role the browser could ever hold. A policy appearing here
    // later would be a permission granted to clients, so this asserts the count across
    // the whole schema rather than per table.
    const { rows } = await harness.client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_policies WHERE schemaname = 'public'`,
    )

    expect(rows[0]?.count).toBe(0)
  })

  it('returns no rows to a role that does not bypass it, even one granted SELECT', async () => {
    // The catalog assertions above prove the configuration; this proves the behaviour,
    // which is the thing SPEC.md § Visibility rule 6 actually claims. Note the explicit
    // GRANT: a role with SELECT on every table still reads nothing, because RLS is on
    // and there are no policies. Without this test the suite stays green if a later
    // migration hands the anon role a grant -- the catalog would look unchanged.
    await harness.db.insert(profiles).values({ id: id(1), displayName: 'Ada' })
    await harness.db.insert(leagues).values({
      name: 'Thursday Film Club',
      commissionerId: id(1),
      timeZone: 'Europe/London',
      inviteCode: 'ABC234',
    })

    await harness.client.exec(`
      CREATE ROLE anon NOLOGIN;
      GRANT USAGE ON SCHEMA public TO anon;
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;
    `)

    await harness.client.exec('SET ROLE anon')
    try {
      for (const table of tables) {
        const { rows } = await harness.client.query(`SELECT * FROM ${table}`)
        expect(rows, `${table} must be unreadable by anon`).toEqual([])
      }
    } finally {
      await harness.client.exec('RESET ROLE')
    }

    // ...and the rows really were there, so the emptiness above is RLS and not an
    // empty database.
    expect(await harness.db.select().from(leagues)).toHaveLength(1)
  })

  it('leaves no table in the schema without RLS', async () => {
    // Catches a table added by a later milestone that forgets .enableRLS(), which is
    // the realistic way this protection gets lost.
    const { rows } = await harness.client.query<{ relname: string }>(
      `SELECT relname FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
         AND NOT relrowsecurity
         AND relname <> '__drizzle_migrations'`,
    )

    expect(rows.map((row) => row.relname)).toEqual([])
  })
})

describe('leagues', () => {
  beforeEach(async () => {
    await seedProfile(id(1), 'Ada')
  })

  const league = (overrides: Partial<typeof leagues.$inferInsert> = {}) => ({
    name: 'Thursday Film Club',
    commissionerId: id(1),
    timeZone: 'Europe/London',
    inviteCode: 'ABC234',
    ...overrides,
  })

  it('rejects a duplicate invite code', async () => {
    await harness.db.insert(leagues).values(league())

    expect(
      await rejectionMessage(harness.db.insert(leagues).values(league({ name: 'Another' }))),
    ).toMatch(/leagues_invite_code_unique/)
  })

  it('rejects a commissioner who has no profile', async () => {
    expect(
      await rejectionMessage(harness.db.insert(leagues).values(league({ commissionerId: id(99) }))),
    ).toMatch(/leagues_commissioner_id_profiles_id_fk/)
  })

  it('defaults max_members to the configured league cap', async () => {
    const [row] = await harness.db.insert(leagues).values(league()).returning()
    expect(row?.maxMembers).toBe(5)
  })

  it.each([2, 6, 0, -1])('rejects max_members of %i', async (maxMembers) => {
    expect(
      await rejectionMessage(harness.db.insert(leagues).values(league({ maxMembers }))),
    ).toMatch(/leagues_max_members_in_bounds/)
  })
})

describe('league members', () => {
  let leagueId: string

  beforeEach(async () => {
    await seedProfile(id(1), 'Ada')
    await seedProfile(id(2), 'Grace')
    const [row] = await harness.db
      .insert(leagues)
      .values({
        name: 'Thursday Film Club',
        commissionerId: id(1),
        timeZone: 'Europe/London',
        inviteCode: 'ABC234',
      })
      .returning()
    leagueId = row!.id
  })

  it('rejects the same member joining twice', async () => {
    await harness.db.insert(leagueMembers).values({ leagueId, userId: id(1) })

    expect(
      await rejectionMessage(harness.db.insert(leagueMembers).values({ leagueId, userId: id(1) })),
    ).toMatch(/league_members_league_id_user_id_pk/)
  })

  it('allows the same person in two different leagues', async () => {
    const [other] = await harness.db
      .insert(leagues)
      .values({
        name: 'Sunday Matinee',
        commissionerId: id(2),
        timeZone: 'UTC',
        inviteCode: 'XYZ789',
      })
      .returning()

    await harness.db.insert(leagueMembers).values({ leagueId, userId: id(1) })
    await harness.db.insert(leagueMembers).values({ leagueId: other!.id, userId: id(1) })

    const rows = await harness.db.select().from(leagueMembers)
    expect(rows).toHaveLength(2)
  })

  it('rejects a role outside the enum', async () => {
    expect(
      await rejectionMessage(
        harness.client.query(
          `INSERT INTO league_members (league_id, user_id, role) VALUES ($1, $2, 'admin')`,
          [leagueId, id(1)],
        ),
      ),
    ).toMatch(/invalid input value for enum "?member_role/)
  })

  it('rejects a departed member with no departure time', async () => {
    expect(
      await rejectionMessage(
        harness.client.query(
          `INSERT INTO league_members (league_id, user_id, status) VALUES ($1, $2, 'departed')`,
          [leagueId, id(1)],
        ),
      ),
    ).toMatch(/league_members_departed_at_matches_status/)
  })

  it('rejects an active member who carries a departure time', async () => {
    expect(
      await rejectionMessage(
        harness.db
          .insert(leagueMembers)
          .values({ leagueId, userId: id(1), status: 'active', departedAt: new Date() }),
      ),
    ).toMatch(/league_members_departed_at_matches_status/)
  })

  it('accepts a departed member with a departure time', async () => {
    await harness.db
      .insert(leagueMembers)
      .values({ leagueId, userId: id(1), status: 'departed', departedAt: new Date() })

    const rows = await harness.db.select().from(leagueMembers)
    expect(rows[0]?.status).toBe('departed')
  })

  it('removes memberships when the league goes, but keeps the profiles', async () => {
    await harness.db.insert(leagueMembers).values({ leagueId, userId: id(1) })
    await harness.client.query(`DELETE FROM leagues WHERE id = $1`, [leagueId])

    expect(await harness.db.select().from(leagueMembers)).toHaveLength(0)
    expect(await harness.db.select().from(profiles)).toHaveLength(2)
  })
})

describe('league capacity', () => {
  let leagueId: string

  beforeEach(async () => {
    // Six profiles against a cap of five, so the sixth has somewhere to come from.
    for (let n = 1; n <= 6; n += 1) await seedProfile(id(n), `Member ${n}`)

    const [row] = await harness.db
      .insert(leagues)
      .values({
        name: 'Thursday Film Club',
        commissionerId: id(1),
        timeZone: 'Europe/London',
        inviteCode: 'ABC234',
      })
      .returning()
    leagueId = row!.id
  })

  const addMembers = async (count: number, from = 1) => {
    for (let n = from; n < from + count; n += 1) {
      await harness.db.insert(leagueMembers).values({ leagueId, userId: id(n) })
    }
  }

  it('accepts members up to the cap', async () => {
    await addMembers(5)
    expect(await harness.db.select().from(leagueMembers)).toHaveLength(5)
  })

  it('rejects the member that would exceed the cap', async () => {
    await addMembers(5)

    // Written directly against the table, not through a query function. Capacity is a
    // race -- two people redeeming the last seat both read "4 of 5" and both insert --
    // so it has to hold in the database, where a lock can serialise them, rather than
    // in a check some future route forgets to make.
    expect(
      await rejectionMessage(harness.db.insert(leagueMembers).values({ leagueId, userId: id(6) })),
    ).toMatch(/league_members_capacity/)

    expect(await harness.db.select().from(leagueMembers)).toHaveLength(5)
  })

  it('respects a league with a smaller cap of its own', async () => {
    await harness.client.query(`UPDATE leagues SET max_members = 3 WHERE id = $1`, [leagueId])
    await addMembers(3)

    expect(
      await rejectionMessage(harness.db.insert(leagueMembers).values({ leagueId, userId: id(4) })),
    ).toMatch(/league_members_capacity/)
  })

  it('does not count departed members against the cap', async () => {
    await addMembers(5)
    await harness.client.query(
      `UPDATE league_members SET status = 'departed', departed_at = now()
       WHERE league_id = $1 AND user_id = $2`,
      [leagueId, id(5)],
    )

    await harness.db.insert(leagueMembers).values({ leagueId, userId: id(6) })

    const active = await harness.db
      .select()
      .from(leagueMembers)
      .where(eq(leagueMembers.status, 'active'))
    expect(active).toHaveLength(5)
  })

  it('rejects reactivating a departed member into a league that filled up meanwhile', async () => {
    // The join route reactivates rather than inserts, so an UPDATE has to be guarded
    // exactly as an INSERT is. A trigger on INSERT alone would let the whole rule be
    // walked around by anyone who had once left.
    await addMembers(5)
    await harness.client.query(
      `UPDATE league_members SET status = 'departed', departed_at = now()
       WHERE league_id = $1 AND user_id = $2`,
      [leagueId, id(5)],
    )
    await harness.db.insert(leagueMembers).values({ leagueId, userId: id(6) })

    expect(
      await rejectionMessage(
        harness.client.query(
          `UPDATE league_members SET status = 'active', departed_at = NULL
           WHERE league_id = $1 AND user_id = $2`,
          [leagueId, id(5)],
        ),
      ),
    ).toMatch(/league_members_capacity/)
  })

  it('still allows a departure once the league is full', async () => {
    await addMembers(5)

    await harness.client.query(
      `UPDATE league_members SET status = 'departed', departed_at = now()
       WHERE league_id = $1 AND user_id = $2`,
      [leagueId, id(3)],
    )

    const active = await harness.db
      .select()
      .from(leagueMembers)
      .where(eq(leagueMembers.status, 'active'))
    expect(active).toHaveLength(4)
  })

  it('counts each league separately', async () => {
    const [other] = await harness.db
      .insert(leagues)
      .values({
        name: 'Sunday Matinee',
        commissionerId: id(1),
        timeZone: 'Europe/London',
        inviteCode: 'DEF567',
      })
      .returning()

    await addMembers(5)
    await harness.db.insert(leagueMembers).values({ leagueId: other!.id, userId: id(6) })

    expect(await harness.db.select().from(leagueMembers)).toHaveLength(6)
  })
})

describe('seasons', () => {
  let leagueId: string

  beforeEach(async () => {
    await seedProfile(id(1), 'Ada')
    const [league] = await harness.db
      .insert(leagues)
      .values({
        name: 'Thursday Film Club',
        commissionerId: id(1),
        timeZone: 'America/New_York',
        inviteCode: 'ABC234',
      })
      .returning()
    leagueId = league!.id
  })

  const season = (overrides: Partial<typeof seasons.$inferInsert> = {}) => ({
    leagueId,
    number: 1,
    ...overrides,
  })

  it('defaults to six rounds with drop-lowest on, as SPEC.md recommends', async () => {
    const [row] = await harness.db.insert(seasons).values(season()).returning()
    expect(row?.plannedRounds).toBe(6)
    expect(row?.dropLowest).toBe(true)
    expect(row?.status).toBeNull()
    expect(row?.championIds).toEqual([])
  })

  it.each([3, 9, 0, -1])('rejects a planned length of %i rounds', async (plannedRounds) => {
    expect(
      await rejectionMessage(harness.db.insert(seasons).values(season({ plannedRounds }))),
    ).toMatch(/seasons_planned_rounds_in_bounds/)
  })

  it('rejects a second season with the same number in one league', async () => {
    await harness.db
      .insert(seasons)
      .values(season({ status: 'complete', endedAt: new Date('2027-06-01T00:00:00Z') }))

    expect(
      await rejectionMessage(
        harness.db
          .insert(seasons)
          .values(season({ status: 'abandoned', endedAt: new Date('2027-07-01T00:00:00Z') })),
      ),
    ).toMatch(/seasons_number_per_league/)
  })

  it('rejects a second RUNNING season in one league', async () => {
    // "Multiple concurrent seasons in one league" is out of scope for v1. The partial
    // unique index makes it unrepresentable rather than merely unimplemented.
    await harness.db.insert(seasons).values(season())

    expect(
      await rejectionMessage(harness.db.insert(seasons).values(season({ number: 2 }))),
    ).toMatch(/seasons_one_running_per_league/)
  })

  it('allows a new season once the previous one ended', async () => {
    await harness.db
      .insert(seasons)
      .values(season({ status: 'complete', endedAt: new Date('2027-06-01T00:00:00Z') }))

    const [row] = await harness.db
      .insert(seasons)
      .values(season({ number: 2 }))
      .returning()
    expect(row?.number).toBe(2)
  })

  it('rejects a finished season with no end time', async () => {
    expect(
      await rejectionMessage(harness.db.insert(seasons).values(season({ status: 'complete' }))),
    ).toMatch(/seasons_ended_at_matches_status/)
  })

  it('rejects a running season that carries an end time', async () => {
    expect(
      await rejectionMessage(
        harness.db.insert(seasons).values(season({ endedAt: new Date('2027-06-01T00:00:00Z') })),
      ),
    ).toMatch(/seasons_ended_at_matches_status/)
  })

  it('records a shared title, because a season can end in a tie', async () => {
    const [row] = await harness.db
      .insert(seasons)
      .values(
        season({
          status: 'complete',
          endedAt: new Date('2027-06-01T00:00:00Z'),
          championIds: [id(1), id(2)],
        }),
      )
      .returning()

    expect(row?.championIds).toEqual([id(1), id(2)])
  })

  it('goes when the league goes', async () => {
    await harness.db.insert(seasons).values(season())
    await harness.db.delete(leagues).where(eq(leagues.id, leagueId))
    expect(await harness.db.select().from(seasons)).toHaveLength(0)
  })
})

describe('rounds', () => {
  let seasonId: string

  const times = {
    opensAt: new Date('2027-01-04T15:00:00Z'),
    submissionClosesAt: new Date('2027-01-08T01:00:00Z'),
    votingOpensAt: new Date('2027-01-29T01:00:00Z'),
    votingClosesAt: new Date('2027-02-02T01:00:00Z'),
    originalSubmissionDeadline: new Date('2027-01-08T01:00:00Z'),
  }

  beforeEach(async () => {
    await seedProfile(id(1), 'Ada')
    const [league] = await harness.db
      .insert(leagues)
      .values({
        name: 'Thursday Film Club',
        commissionerId: id(1),
        timeZone: 'America/New_York',
        inviteCode: 'ABC234',
      })
      .returning()
    const [season] = await harness.db
      .insert(seasons)
      .values({ leagueId: league!.id, number: 1 })
      .returning()
    seasonId = season!.id
  })

  const round = (overrides: Partial<typeof rounds.$inferInsert> = {}) => ({
    seasonId,
    index: 1,
    prompt: 'best heist movie',
    ...times,
    ...overrides,
  })

  it('starts active, unextended, and with no prompt required', async () => {
    const [row] = await harness.db
      .insert(rounds)
      .values(round({ prompt: null }))
      .returning()
    expect(row?.status).toBe('active')
    expect(row?.extensionCount).toBe(0)
    expect(row?.prompt).toBeNull()
    expect(row?.cancelledAt).toBeNull()
  })

  it('rejects two rounds at the same index in one season', async () => {
    await harness.db.insert(rounds).values(round())
    expect(await rejectionMessage(harness.db.insert(rounds).values(round()))).toMatch(
      /rounds_index_per_season/,
    )
  })

  it.each([0, -1])('rejects an index of %i', async (index) => {
    expect(await rejectionMessage(harness.db.insert(rounds).values(round({ index })))).toMatch(
      /rounds_index_is_positive/,
    )
  })

  it('rejects a cancelled round with no cancellation time', async () => {
    expect(
      await rejectionMessage(harness.db.insert(rounds).values(round({ status: 'cancelled' }))),
    ).toMatch(/rounds_cancelled_at_matches_status/)
  })

  it('rejects a live round that carries a cancellation time', async () => {
    expect(
      await rejectionMessage(
        harness.db.insert(rounds).values(round({ cancelledAt: new Date('2027-01-06T00:00:00Z') })),
      ),
    ).toMatch(/rounds_cancelled_at_matches_status/)
  })

  it('rejects a status outside the enum', async () => {
    expect(
      await rejectionMessage(
        harness.client.query(
          `INSERT INTO rounds (season_id, index, opens_at, submission_closes_at,
             voting_opens_at, voting_closes_at, original_submission_deadline, status)
           VALUES ($1, 2, now(), now(), now(), now(), now(), 'watching')`,
          [seasonId],
        ),
      ),
    ).toMatch(/round_status/)
  })

  it('replaces a round at most once', async () => {
    // Two concurrent requests both finding an expired round with no replacement
    // would otherwise each append one, and the season would grow a duplicate.
    const [cancelled] = await harness.db
      .insert(rounds)
      .values(round({ status: 'cancelled', cancelledAt: new Date('2027-01-06T00:00:00Z') }))
      .returning()

    await harness.db.insert(rounds).values(round({ index: 2, replacesRoundId: cancelled!.id }))

    expect(
      await rejectionMessage(
        harness.db.insert(rounds).values(round({ index: 3, replacesRoundId: cancelled!.id })),
      ),
    ).toMatch(/rounds_replaces_at_most_once/)
  })

  it('leaves several rounds replacing nothing alone', async () => {
    // The unique index is partial. Without the WHERE clause every round after the
    // first would collide on a null replaces_round_id.
    await harness.db.insert(rounds).values(round({ index: 1 }))
    await harness.db.insert(rounds).values(round({ index: 2 }))
    expect(await harness.db.select().from(rounds)).toHaveLength(2)
  })

  it('accepts a submission deadline pushed past the stored voting_opens_at', async () => {
    // Deliberately NOT a constraint violation. The stored timestamps are floors, not
    // a sequence: a commissioner extending submissions by ten days legally pushes
    // submission_closes_at past voting_opens_at, and the derivation's max() at every
    // link moves the rest of the chain. A CHECK on ordering would reject a state
    // SPEC.md requires to be reachable.
    const [row] = await harness.db
      .insert(rounds)
      .values(round({ submissionClosesAt: new Date('2027-02-10T01:00:00Z') }))
      .returning()

    expect(row?.submissionClosesAt.toISOString()).toBe('2027-02-10T01:00:00.000Z')
  })

  it('goes when the season goes', async () => {
    await harness.db.insert(rounds).values(round())
    await harness.db.delete(seasons).where(eq(seasons.id, seasonId))
    expect(await harness.db.select().from(rounds)).toHaveLength(0)
  })
})

describe('round results', () => {
  let roundId: string

  beforeEach(async () => {
    await seedProfile(id(1), 'Ada')
    const [league] = await harness.db
      .insert(leagues)
      .values({
        name: 'Thursday Film Club',
        commissionerId: id(1),
        timeZone: 'America/New_York',
        inviteCode: 'ABC234',
      })
      .returning()
    const [season] = await harness.db
      .insert(seasons)
      .values({ leagueId: league!.id, number: 1 })
      .returning()
    const [round] = await harness.db
      .insert(rounds)
      .values({
        seasonId: season!.id,
        index: 1,
        prompt: 'best heist movie',
        opensAt: new Date('2027-01-04T15:00:00Z'),
        submissionClosesAt: new Date('2027-01-08T01:00:00Z'),
        votingOpensAt: new Date('2027-01-29T01:00:00Z'),
        votingClosesAt: new Date('2027-02-02T01:00:00Z'),
        originalSubmissionDeadline: new Date('2027-01-08T01:00:00Z'),
      })
      .returning()
    roundId = round!.id
  })

  const result = (overrides: Partial<typeof roundResults.$inferInsert> = {}) => ({
    roundId,
    userId: id(1),
    pointsReceived: 4,
    filmsSkipped: 0,
    penalty: 0,
    score: 4,
    isRoundWinner: true,
    finalisedAt: new Date('2027-02-02T01:00:00Z'),
    ...overrides,
  })

  it('stores one row per member per round, and refuses a second', async () => {
    await harness.db.insert(roundResults).values(result())
    expect(await rejectionMessage(harness.db.insert(roundResults).values(result()))).toMatch(
      /round_results_round_id_user_id_pk/,
    )
  })

  it.each([
    ['pointsReceived', { pointsReceived: -1 }],
    ['filmsSkipped', { filmsSkipped: -1 }],
    ['penalty', { penalty: -1 }],
    // Not a winner, for this one only: a negative score also trips
    // `round_results_a_winner_scored`, and Postgres reports whichever check it
    // reaches first -- which would make this assertion pass for the wrong reason.
    ['score', { score: -1, isRoundWinner: false }],
  ])('rejects a negative %s', async (_name, overrides) => {
    expect(
      await rejectionMessage(harness.db.insert(roundResults).values(result(overrides))),
    ).toMatch(/round_results_values_are_not_negative/)
  })

  it('rejects a round winner who scored nothing', async () => {
    // SPEC.md worked example F: "A round where everyone scores 0 has no winner." The
    // converse is what is checkable row by row -- a winner scored something.
    expect(
      await rejectionMessage(
        harness.db.insert(roundResults).values(result({ score: 0, isRoundWinner: true })),
      ),
    ).toMatch(/round_results_a_winner_scored/)
  })

  it('accepts a member who scored nothing and did not win', async () => {
    const [row] = await harness.db
      .insert(roundResults)
      .values(
        result({ pointsReceived: 3, filmsSkipped: 2, penalty: 4, score: 0, isRoundWinner: false }),
      )
      .returning()

    // SPEC.md worked example C's member D: their film really did receive points, and
    // `score` is 0 because they ranked nothing. Both facts are stored.
    expect(row).toMatchObject({ pointsReceived: 3, score: 0 })
  })

  it('refuses an UPDATE, in the database', async () => {
    // SPEC.md § Data model: "`round_results` is written once and never updated.
    // Recomputing a finalised round is a bug, not a feature -- it is how retroactive
    // scoring changes would sneak in." A trigger is what makes that a guarantee
    // rather than a sentence somebody has to have read.
    await harness.db.insert(roundResults).values(result())

    expect(
      await rejectionMessage(
        harness.db.update(roundResults).set({ score: 99 }).where(eq(roundResults.roundId, roundId)),
      ),
    ).toMatch(/round_results_is_immutable/)
  })

  it('still goes when its round goes', async () => {
    // DELETE is deliberately left open by the trigger: `round_id` cascades, so
    // blocking it would make a round undeletable and take league teardown with it.
    await harness.db.insert(roundResults).values(result())
    await harness.db.delete(rounds).where(eq(rounds.id, roundId))
    expect(await harness.db.select().from(roundResults)).toHaveLength(0)
  })
})
