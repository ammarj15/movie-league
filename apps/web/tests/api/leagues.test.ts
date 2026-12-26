import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asUser, getRequest, jsonRequest, params, read, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import { createLeague, leagueMembers, leagues, profiles } from '@movie-league/db'

// The routes under test. The seams they import are mocked in tests/support/setup.ts.
import { GET as listLeagues, POST as createLeagueRoute } from '@/app/api/leagues/route'
import { GET as getLeague } from '@/app/api/leagues/[id]/route'

let harness: TestDb

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const stranger = '00000000-0000-4000-8000-000000000003'

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: stranger, displayName: 'Stranger' },
  ])
  asUser(ada)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await harness.close()
})

const seedLeague = async (commissionerId = ada) =>
  createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone: 'Europe/London',
    inviteCode: 'ABC234',
    commissionerId,
  })

describe('POST /api/leagues', () => {
  it('creates a league and makes the caller its commissioner', async () => {
    const response = await read(
      await createLeagueRoute(
        jsonRequest({ name: 'Thursday Film Club', timeZone: 'Europe/London' }),
      ),
    )

    expect(response.status).toBe(201)
    expect(response.body).toMatchObject({
      league: {
        name: 'Thursday Film Club',
        timeZone: 'Europe/London',
        myRole: 'commissioner',
        memberCount: 1,
      },
    })

    const members = await harness.db.select().from(leagueMembers)
    expect(members).toHaveLength(1)
    expect(members[0]).toMatchObject({ userId: ada, role: 'commissioner', status: 'active' })
  })

  it('issues an invite code of the configured shape', async () => {
    const response = await read(
      await createLeagueRoute(jsonRequest({ name: 'Thursday', timeZone: 'UTC' })),
    )

    const league = (response.body as { league: { inviteCode: string } }).league
    expect(league.inviteCode).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/)
  })

  it('gives two leagues different invite codes', async () => {
    const first = await read(await createLeagueRoute(jsonRequest({ name: 'One', timeZone: 'UTC' })))
    const second = await read(
      await createLeagueRoute(jsonRequest({ name: 'Two', timeZone: 'UTC' })),
    )

    const code = (response: typeof first) =>
      (response.body as { league: { inviteCode: string } }).league.inviteCode
    expect(code(first)).not.toBe(code(second))
  })

  it('defaults max_members to the league cap rather than taking it from the caller', async () => {
    const response = await read(
      await createLeagueRoute(jsonRequest({ name: 'Thursday', timeZone: 'UTC', maxMembers: 50 })),
    )

    expect((response.body as { league: { maxMembers: number } }).league.maxMembers).toBe(5)
  })

  it('normalises the name before storing it', async () => {
    const response = await read(
      await createLeagueRoute(jsonRequest({ name: '  Thursday   Film  Club ', timeZone: 'UTC' })),
    )

    expect((response.body as { league: { name: string } }).league.name).toBe('Thursday Film Club')
  })

  it.each([
    ['an empty name', { name: '   ', timeZone: 'UTC' }],
    ['a missing name', { timeZone: 'UTC' }],
    ['an over-long name', { name: 'x'.repeat(61), timeZone: 'UTC' }],
    ['an unknown time zone', { name: 'Thursday', timeZone: 'Mars/Olympus_Mons' }],
    ['a fixed offset for a time zone', { name: 'Thursday', timeZone: '+01:00' }],
    ['a missing time zone', { name: 'Thursday' }],
    ['a name that is not a string', { name: 42, timeZone: 'UTC' }],
  ])('rejects %s with 400', async (_label, body) => {
    const response = await read(await createLeagueRoute(jsonRequest(body)))

    expect(response.status).toBe(400)
    expect(await harness.db.select().from(leagueMembers)).toHaveLength(0)
  })

  it('rejects a body that is not JSON with 400, not 500', async () => {
    const request = new Request('http://localhost/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    })

    expect((await read(await createLeagueRoute(request))).status).toBe(400)
  })

  it('retries past an invite-code collision instead of answering 500', async () => {
    await seedLeague() // holds ABC234
    const taken = Uint8Array.from([0, 1, 2, 24, 25, 26]) // -> ABC234, the seeded code
    const free = Uint8Array.from([3, 4, 5, 6, 7, 8]) // -> DEFGHJ

    const bytes = vi
      .spyOn(globalThis.crypto, 'getRandomValues')
      .mockImplementationOnce(() => taken as never)
      .mockImplementationOnce(() => free as never)

    const response = await read(
      await createLeagueRoute(jsonRequest({ name: 'Second', timeZone: 'UTC' })),
    )

    expect(response.status).toBe(201)
    expect((response.body as { league: { inviteCode: string } }).league.inviteCode).toBe('DEFGHJ')
    expect(bytes).toHaveBeenCalledTimes(2)
  })

  it('answers 503, not 500, if it cannot find a free code at all', async () => {
    await seedLeague()
    const taken = Uint8Array.from([0, 1, 2, 24, 25, 26]) // -> ABC234, always
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(() => taken as never)

    const response = await read(
      await createLeagueRoute(jsonRequest({ name: 'Second', timeZone: 'UTC' })),
    )

    expect(response.status).toBe(503)
    expect(await harness.db.select().from(leagues)).toHaveLength(1)
  })

  it('rejects a signed-out caller with 401', async () => {
    asUser(null)

    const response = await read(
      await createLeagueRoute(jsonRequest({ name: 'Thursday', timeZone: 'UTC' })),
    )

    expect(response.status).toBe(401)
    expect(await harness.db.select().from(leagueMembers)).toHaveLength(0)
  })
})

describe('GET /api/leagues', () => {
  it('returns only the leagues the caller belongs to', async () => {
    await seedLeague(ada)
    await createLeague(harness.db, {
      name: 'Not Mine',
      timeZone: 'UTC',
      inviteCode: 'QQQ333',
      commissionerId: stranger,
    })

    const response = await read(await listLeagues(getRequest()))

    expect(response.status).toBe(200)
    expect((response.body as { leagues: { name: string }[] }).leagues.map((l) => l.name)).toEqual([
      'Thursday Film Club',
    ])
  })

  it('does not mention a league the caller cannot see, anywhere in the body', async () => {
    await createLeague(harness.db, {
      name: 'Secret Society',
      timeZone: 'UTC',
      inviteCode: 'QQQ333',
      commissionerId: stranger,
    })

    const response = await read(await listLeagues(getRequest()))

    expect(response.raw).not.toContain('Secret Society')
    expect(response.raw).not.toContain('QQQ333')
  })

  it('returns an empty list, not a 404, for someone in no leagues', async () => {
    const response = await read(await listLeagues(getRequest()))

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ leagues: [] })
  })

  it('rejects a signed-out caller with 401', async () => {
    asUser(null)
    expect((await read(await listLeagues(getRequest()))).status).toBe(401)
  })
})

describe('GET /api/leagues/:id', () => {
  it('returns the league, the caller role and the roster', async () => {
    const league = await seedLeague()
    await harness.db
      .insert(leagueMembers)
      .values({ leagueId: league.id, userId: grace, role: 'member' })
    asUser(grace)

    const response = await read(await getLeague(getRequest(), params({ id: league.id })))

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      league: {
        id: league.id,
        name: 'Thursday Film Club',
        timeZone: 'Europe/London',
        myRole: 'member',
        memberCount: 2,
        members: [
          { userId: ada, displayName: 'Ada', role: 'commissioner' },
          { userId: grace, displayName: 'Grace', role: 'member' },
        ],
      },
    })
  })

  it('returns 404 to a non-member -- not 403, which would confirm it exists', async () => {
    const league = await seedLeague()
    asUser(stranger)

    const response = await read(await getLeague(getRequest(), params({ id: league.id })))

    expect(response.status).toBe(404)
  })

  it('leaks nothing about the league it refuses to show', async () => {
    // The status code is only half of rule 1. A 404 whose body carries the league name,
    // its invite code or its members tells the caller everything the 403 would have.
    const league = await seedLeague()
    asUser(stranger)

    const response = await read(await getLeague(getRequest(), params({ id: league.id })))

    for (const secret of ['Thursday Film Club', 'ABC234', 'Europe/London', 'Ada', ada]) {
      expect(response.raw).not.toContain(secret)
    }
  })

  it('answers a non-member and a missing league identically', async () => {
    const league = await seedLeague()
    asUser(stranger)
    const nonMember = await read(await getLeague(getRequest(), params({ id: league.id })))

    asUser(ada)
    const missing = await read(
      await getLeague(getRequest(), params({ id: '00000000-0000-4000-8000-0000000000ff' })),
    )

    expect(nonMember.status).toBe(missing.status)
    expect(nonMember.raw).toBe(missing.raw)
  })

  it('returns 404 for a departed member', async () => {
    const league = await seedLeague()
    await harness.db.insert(leagueMembers).values({
      leagueId: league.id,
      userId: grace,
      status: 'departed',
      departedAt: new Date(),
    })
    asUser(grace)

    expect((await read(await getLeague(getRequest(), params({ id: league.id })))).status).toBe(404)
  })

  it('returns 404 rather than 500 for an id that is not a uuid', async () => {
    // Postgres rejects a malformed uuid at the parse stage. Letting that surface as a
    // 500 would also distinguish "no such league" from "not a league id at all".
    const response = await read(await getLeague(getRequest(), params({ id: 'not-a-uuid' })))

    expect(response.status).toBe(404)
  })

  it('rejects a signed-out caller with 401', async () => {
    const league = await seedLeague()
    asUser(null)

    expect((await read(await getLeague(getRequest(), params({ id: league.id })))).status).toBe(401)
  })
})
