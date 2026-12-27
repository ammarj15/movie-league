/**
 * The writes that change who is in a league. Every one of them is a state transition
 * with a rule attached, so each test asserts what the row looks like afterwards rather
 * than that the call resolved.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { isSeasonInProgress } from './seasons'
import { createTestDb, type TestDb } from '../testing/pglite'
import { rejectionMessage } from '../testing/rejection'
import { leagueMembers, leagues, profiles } from '../schema'
import { createLeague } from './leagues'
import {
  commissionerLeave,
  deleteLeague,
  getJoinTarget,
  joinLeague,
  kickMember,
  rotateInviteCode,
  transferCommissioner,
} from './roster'

let harness: TestDb
let leagueId: string

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'
const edsger = '00000000-0000-4000-8000-000000000004'
const stranger = '00000000-0000-4000-8000-000000000005'

const code = 'ABC234'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const transferTo = (toUserId: string) =>
  transferCommissioner(harness.db, { leagueId, fromUserId: ada, toUserId })

beforeEach(async () => {
  harness = await createTestDb()
  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: alan, displayName: 'Alan' },
    { id: edsger, displayName: 'Edsger' },
    { id: stranger, displayName: 'Stranger' },
  ])

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone: 'Europe/London',
    inviteCode: code,
    commissionerId: ada,
  })
  leagueId = league.id
})

afterEach(async () => {
  await harness.close()
})

const memberRow = async (userId: string) => {
  const [row] = await harness.db
    .select()
    .from(leagueMembers)
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.userId, userId)))
  return row ?? null
}

const pinJoinedAt = async (userId: string, instant: string) => {
  await harness.client.query(
    `UPDATE league_members SET joined_at = $3 WHERE league_id = $1 AND user_id = $2`,
    [leagueId, userId, instant],
  )
}

const depart = async (userId: string) => {
  await harness.client.query(
    `UPDATE league_members SET status = 'departed', departed_at = now()
     WHERE league_id = $1 AND user_id = $2`,
    [leagueId, userId],
  )
}

/**
 * Who the league says owns it, and who the roster says owns it. Two unconstrained
 * records of one fact -- see DECISIONS.md -- so every test that moves the role checks
 * both, and `expect(leagueColumn).toBe(roleHolder)` is the assertion that a hand-over
 * updating only one of them would fail.
 */
const commissionerRecords = async () => {
  const [league] = await harness.db.select().from(leagues).where(eq(leagues.id, leagueId))
  const roleHolders = await harness.db
    .select({ userId: leagueMembers.userId })
    .from(leagueMembers)
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.role, 'commissioner')))

  return {
    leagueColumn: league?.commissionerId ?? null,
    roleHolders: roleHolders.map((r) => r.userId),
  }
}

describe('getJoinTarget', () => {
  it('returns nothing for a code no league holds', async () => {
    expect(await getJoinTarget(harness.db, 'ZZZZZZ', grace)).toBeNull()
  })

  it('returns the league and its active member count', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })

    const target = await getJoinTarget(harness.db, code, alan)

    expect(target?.league.id).toBe(leagueId)
    expect(target?.activeMembers).toBe(2)
    expect(target?.alreadyActiveMember).toBe(false)
  })

  it('counts only active members, so a departure frees a seat', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })
    await depart(grace)

    expect((await getJoinTarget(harness.db, code, alan))?.activeMembers).toBe(1)
  })

  it('recognises the caller as already in the league', async () => {
    expect((await getJoinTarget(harness.db, code, ada))?.alreadyActiveMember).toBe(true)
  })

  it('does not count a departed caller as already in the league', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })
    await depart(grace)

    expect((await getJoinTarget(harness.db, code, grace))?.alreadyActiveMember).toBe(false)
  })

  it('leaves the season question to its own seam', async () => {
    // getJoinTarget answers only what the database can answer. Whether a season is
    // under way is asked separately by each route, which is what lets every route
    // share one answer rather than each deriving its own.
    //
    // M3 pinned this against a body that returned a hardcoded false. It now runs
    // against the real query -- a league with no season is not in one -- and the
    // cases that need `seasons` and `rounds` rows are in seasons.test.ts.
    expect(await isSeasonInProgress(harness.db, leagueId, new Date('2027-01-04T15:00:00Z'))).toBe(
      false,
    )
  })
})

describe('joinLeague', () => {
  it('adds an ordinary active member', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })

    expect(await memberRow(grace)).toMatchObject({
      role: 'member',
      status: 'active',
      departedAt: null,
    })
  })

  it('brings a departed member back, clearing the departure', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })
    await depart(grace)

    await joinLeague(harness.db, { leagueId, userId: grace })

    expect(await memberRow(grace)).toMatchObject({ status: 'active', departedAt: null })
  })

  it('treats a returning member as a new arrival for roster order', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })
    await depart(grace)
    await joinLeague(harness.db, { leagueId, userId: alan })

    // The three existing arrivals are pinned to known instants first. PGlite's now()
    // resolves to the millisecond where real Postgres resolves to the microsecond, so
    // writes this close together can genuinely share a timestamp -- and an ordering
    // assertion over tied values is a coin toss dressed up as a test.
    await pinJoinedAt(ada, '2026-01-01T00:00:00Z')
    await pinJoinedAt(grace, '2026-01-02T00:00:00Z')
    await pinJoinedAt(alan, '2026-01-03T00:00:00Z')
    const pinned = (await memberRow(grace))!.joinedAt

    await joinLeague(harness.db, { leagueId, userId: grace })

    expect((await memberRow(grace))!.joinedAt.getTime()).toBeGreaterThan(pinned.getTime())

    // Round results are attributed by user_id, never by arrival order, so moving this
    // timestamp loses no history -- and leaving it behind would put someone who left
    // months ago back at the top of a roster they have only just rejoined.
    const roster = await harness.db
      .select({ userId: leagueMembers.userId })
      .from(leagueMembers)
      .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.status, 'active')))
      .orderBy(leagueMembers.joinedAt)
    expect(roster.map((row) => row.userId)).toEqual([ada, alan, grace])
  })

  it('never restores a role the returning member used to hold', async () => {
    await harness.db.insert(leagueMembers).values({
      leagueId,
      userId: grace,
      role: 'commissioner',
      status: 'departed',
      departedAt: new Date(),
    })

    await joinLeague(harness.db, { leagueId, userId: grace })

    expect((await memberRow(grace))?.role).toBe('member')
  })

  it('does nothing to someone who is already an active member', async () => {
    const before = await memberRow(ada)

    await joinLeague(harness.db, { leagueId, userId: ada })

    const after = await memberRow(ada)
    expect(after).toEqual(before)
    expect(await harness.db.select().from(leagueMembers)).toHaveLength(1)
  })

  it('is refused by the database once the league is full', async () => {
    for (const userId of [grace, alan, edsger]) {
      await joinLeague(harness.db, { leagueId, userId })
    }
    await harness.db.insert(profiles).values({ id: id(9), displayName: 'Fifth' })
    await joinLeague(harness.db, { leagueId, userId: id(9) })

    expect(await rejectionMessage(joinLeague(harness.db, { leagueId, userId: stranger }))).toMatch(
      /league_members_capacity/,
    )
  })
})

describe('rotateInviteCode', () => {
  it('replaces the code, so the old one finds nothing', async () => {
    await rotateInviteCode(harness.db, leagueId, 'XYZ789')

    expect(await getJoinTarget(harness.db, 'XYZ789', grace)).not.toBeNull()
    expect(await getJoinTarget(harness.db, code, grace)).toBeNull()
  })

  it('refuses a code another league already holds', async () => {
    await createLeague(harness.db, {
      name: 'Sunday Matinee',
      timeZone: 'Europe/London',
      inviteCode: 'DEF567',
      commissionerId: grace,
    })

    expect(await rejectionMessage(rotateInviteCode(harness.db, leagueId, 'DEF567'))).toMatch(
      /leagues_invite_code_unique/,
    )
  })
})

describe('kickMember', () => {
  it('marks the member departed and stamps when', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })

    await kickMember(harness.db, { leagueId, userId: grace })

    const row = await memberRow(grace)
    expect(row?.status).toBe('departed')
    expect(row?.departedAt).toBeInstanceOf(Date)
  })

  it('keeps the row, so past standings stay attributable', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })

    await kickMember(harness.db, { leagueId, userId: grace })

    expect(await memberRow(grace)).not.toBeNull()
  })

  it('leaves everyone else alone', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })
    await joinLeague(harness.db, { leagueId, userId: alan })

    await kickMember(harness.db, { leagueId, userId: grace })

    expect((await memberRow(ada))?.status).toBe('active')
    expect((await memberRow(alan))?.status).toBe('active')
  })
})

describe('transferCommissioner', () => {
  beforeEach(async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })
  })

  it('moves both records of who owns the league', async () => {
    await transferTo(grace)

    const { leagueColumn, roleHolders } = await commissionerRecords()
    expect(leagueColumn).toBe(grace)
    expect(roleHolders).toEqual([grace])
  })

  it('leaves exactly one commissioner, by both records', async () => {
    // The test DECISIONS.md says M3 owes: `leagues.commissioner_id` and
    // `league_members.role` are two unconstrained records of one fact, and a hand-over
    // that updated only one would leave them disagreeing with nothing to catch it.
    await transferTo(grace)

    const { leagueColumn, roleHolders } = await commissionerRecords()
    expect(roleHolders).toHaveLength(1)
    expect(leagueColumn).toBe(roleHolders[0])
  })

  it('demotes the outgoing commissioner to an ordinary member', async () => {
    await transferTo(grace)

    expect(await memberRow(ada)).toMatchObject({ role: 'member', status: 'active' })
  })

  it('changes nothing at all when the write fails part way', async () => {
    const before = await commissionerRecords()

    // alan is not a member of this league, so promoting him updates no member row.
    // Either the whole hand-over happens or none of it does.
    await expect(transferTo(alan)).rejects.toThrow()

    expect(await commissionerRecords()).toEqual(before)
  })
})

describe('commissionerLeave', () => {
  beforeEach(async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })
  })

  it('hands the league over and departs in one write', async () => {
    await commissionerLeave(harness.db, { leagueId, userId: ada, successorId: grace })

    const { leagueColumn, roleHolders } = await commissionerRecords()
    expect(leagueColumn).toBe(grace)
    expect(roleHolders).toEqual([grace])
    expect(await memberRow(ada)).toMatchObject({ status: 'departed', role: 'member' })
  })

  it('never leaves a departed row holding the commissioner role', async () => {
    // joinLeague would otherwise hand the role straight back to a returning member.
    await commissionerLeave(harness.db, { leagueId, userId: ada, successorId: grace })

    const departed = await harness.db
      .select()
      .from(leagueMembers)
      .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.status, 'departed')))

    expect(departed.map((row) => row.role)).toEqual(['member'])
  })

  it('frees a seat, so the league can be rejoined by someone else', async () => {
    await commissionerLeave(harness.db, { leagueId, userId: ada, successorId: grace })

    expect((await getJoinTarget(harness.db, code, alan))?.activeMembers).toBe(1)
  })

  it('refuses a successor who is not an active member, leaving everything as it was', async () => {
    const before = await commissionerRecords()

    await expect(
      commissionerLeave(harness.db, { leagueId, userId: ada, successorId: stranger }),
    ).rejects.toThrow()

    expect(await commissionerRecords()).toEqual(before)
    expect((await memberRow(ada))?.status).toBe('active')
  })
})

describe('deleteLeague', () => {
  it('takes the league and its memberships, leaving the profiles', async () => {
    await deleteLeague(harness.db, leagueId)

    expect(await harness.db.select().from(leagues)).toHaveLength(0)
    expect(await harness.db.select().from(leagueMembers)).toHaveLength(0)
    expect(await harness.db.select().from(profiles)).toHaveLength(5)
  })

  it('leaves other leagues standing', async () => {
    const other = await createLeague(harness.db, {
      name: 'Sunday Matinee',
      timeZone: 'Europe/London',
      inviteCode: 'DEF567',
      commissionerId: grace,
    })

    await deleteLeague(harness.db, leagueId)

    expect((await harness.db.select().from(leagues)).map((row) => row.id)).toEqual([other.id])
  })
})
