import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../testing/pglite'
import { rejectionMessage } from '../testing/rejection'
import { leagueMembers, profiles } from '../schema'
import {
  createLeague,
  findLeagueByInviteCode,
  getLeagueForMember,
  listLeaguesForUser,
} from './leagues'
import { eq } from 'drizzle-orm'

let harness: TestDb

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const stranger = '00000000-0000-4000-8000-000000000003'

beforeEach(async () => {
  harness = await createTestDb()
  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: stranger, displayName: 'Stranger' },
  ])
})

afterEach(async () => {
  await harness.close()
})

const newLeague = (commissionerId = ada) =>
  createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone: 'Europe/London',
    inviteCode: 'ABC234',
    commissionerId,
  })

describe('createLeague', () => {
  it('makes the creator a commissioner member in the same write', async () => {
    const league = await newLeague()

    const members = await harness.db
      .select()
      .from(leagueMembers)
      .where(eq(leagueMembers.leagueId, league.id))

    expect(members).toHaveLength(1)
    expect(members[0]).toMatchObject({ userId: ada, role: 'commissioner', status: 'active' })
  })

  it('always leaves a league with at least one member', async () => {
    const league = await newLeague()
    const detail = await getLeagueForMember(harness.db, league.id, ada)

    // A league with no member rows would be invisible to every query in this file,
    // including to the person who just created it, which is why the two inserts share
    // a transaction rather than running in sequence.
    expect(detail?.memberCount).toBeGreaterThanOrEqual(1)
  })

  it('leaves nothing behind when the write fails', async () => {
    await newLeague()

    // The cause, not the wrapper: drizzle's message quotes the whole INSERT, which
    // mentions invite_code whether or not the unique constraint is what rejected it.
    expect(await rejectionMessage(newLeague(grace))).toMatch(/leagues_invite_code_unique/)

    expect(await listLeaguesForUser(harness.db, grace)).toEqual([])
    const members = await harness.db.select().from(leagueMembers)
    expect(members.map((member) => member.userId)).toEqual([ada])
  })
})

describe('getLeagueForMember', () => {
  it('returns the league, the caller role, and the roster', async () => {
    const league = await newLeague()
    await harness.db
      .insert(leagueMembers)
      .values({ leagueId: league.id, userId: grace, role: 'member' })

    const detail = await getLeagueForMember(harness.db, league.id, grace)

    expect(detail).not.toBeNull()
    expect(detail?.name).toBe('Thursday Film Club')
    expect(detail?.myRole).toBe('member')
    expect(detail?.memberCount).toBe(2)
    expect(detail?.members.map((member) => member.displayName)).toEqual(['Ada', 'Grace'])
  })

  it('returns null for a non-member, the same answer as for no such league', async () => {
    // SPEC.md § Visibility rule 1: a non-member gets 404, not 403, because 403 confirms
    // the league exists. The two cases are indistinguishable here on purpose, so a route
    // cannot leak the difference even by accident.
    const league = await newLeague()

    const asStranger = await getLeagueForMember(harness.db, league.id, stranger)
    const missing = await getLeagueForMember(
      harness.db,
      '00000000-0000-4000-8000-0000000000ff',
      ada,
    )

    expect(asStranger).toBeNull()
    expect(missing).toBeNull()
    expect(asStranger).toEqual(missing)
  })

  it('returns null for a departed member', async () => {
    const league = await newLeague()
    await harness.db.insert(leagueMembers).values({
      leagueId: league.id,
      userId: grace,
      status: 'departed',
      departedAt: new Date(),
    })

    expect(await getLeagueForMember(harness.db, league.id, grace)).toBeNull()
  })

  it('leaves departed members off the roster and out of the count', async () => {
    const league = await newLeague()
    await harness.db.insert(leagueMembers).values({
      leagueId: league.id,
      userId: grace,
      status: 'departed',
      departedAt: new Date(),
    })

    const detail = await getLeagueForMember(harness.db, league.id, ada)

    expect(detail?.memberCount).toBe(1)
    expect(detail?.members.map((member) => member.userId)).toEqual([ada])
  })
})

describe('listLeaguesForUser', () => {
  it('returns only the caller leagues, with their role and member count', async () => {
    const mine = await newLeague()
    await harness.db
      .insert(leagueMembers)
      .values({ leagueId: mine.id, userId: grace, role: 'member' })

    await createLeague(harness.db, {
      name: 'Not Mine',
      timeZone: 'UTC',
      inviteCode: 'QQQ333',
      commissionerId: stranger,
    })

    const forAda = await listLeaguesForUser(harness.db, ada)
    const forStranger = await listLeaguesForUser(harness.db, stranger)

    expect(forAda).toHaveLength(1)
    expect(forAda[0]).toMatchObject({ id: mine.id, myRole: 'commissioner', memberCount: 2 })
    expect(forStranger.map((league) => league.name)).toEqual(['Not Mine'])
  })

  it('is empty for someone in no leagues', async () => {
    await newLeague()
    expect(await listLeaguesForUser(harness.db, stranger)).toEqual([])
  })

  it('counts only active members', async () => {
    const league = await newLeague()
    await harness.db.insert(leagueMembers).values({
      leagueId: league.id,
      userId: grace,
      status: 'departed',
      departedAt: new Date(),
    })

    const [summary] = await listLeaguesForUser(harness.db, ada)
    expect(summary?.memberCount).toBe(1)
  })
})

describe('findLeagueByInviteCode', () => {
  it('finds a league by its code and nothing by a wrong one', async () => {
    const league = await newLeague()

    expect((await findLeagueByInviteCode(harness.db, 'ABC234'))?.id).toBe(league.id)
    expect(await findLeagueByInviteCode(harness.db, 'NOPE22')).toBeNull()
  })
})
