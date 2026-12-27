/**
 * The routes that change who is in a league.
 *
 * Nothing is mocked but the session and the clock. The database is a real PGlite, so
 * these exercise the actual queries, constraints and transactions -- and since M4, the
 * roster lock too: `lockRoster` writes a real season whose round 1 has opened, where M3
 * had to stub `isSeasonInProgress` because `seasons` did not exist.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asUser, jsonRequest, params, read, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import {
  createLeague,
  joinLeague,
  leagueMembers,
  leagues,
  profiles,
  rounds,
  seasons,
} from '@movie-league/db'
import { inviteCodeAlphabet, inviteCodeLength, planRound } from '@movie-league/core'

// The routes under test.
import { POST as joinRoute } from '@/app/api/leagues/join/route'
import { POST as rotateRoute } from '@/app/api/leagues/[id]/invite/route'
import { POST as transferRoute } from '@/app/api/leagues/[id]/transfer/route'
import { DELETE as kickRoute } from '@/app/api/leagues/[id]/members/[uid]/route'
import { DELETE as leaveRoute } from '@/app/api/leagues/[id]/members/me/route'

let harness: TestDb
let leagueId: string

/**
 * A real running season whose round 1 has already opened, which is what locks the
 * roster. M3 could only reach this state by mocking `isSeasonInProgress`; the rows are
 * now real and the route asks the real query.
 *
 * Round 1 opens before the test clock's fixed start, so nothing has to move the clock
 * to make the lock take effect.
 */
const lockRoster = async () => {
  const [season] = await harness.db.insert(seasons).values({ leagueId, number: 1 }).returning()
  await harness.db.insert(rounds).values({
    seasonId: season!.id,
    index: 1,
    prompt: 'best heist movie',
    ...planRound(new Date('2027-01-01T09:00:00Z'), 'Europe/London'),
  })
}

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'
const edsger = '00000000-0000-4000-8000-000000000004'
const katherine = '00000000-0000-4000-8000-000000000005'
const stranger = '00000000-0000-4000-8000-000000000006'

const code = 'ABC234'

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: alan, displayName: 'Alan' },
    { id: edsger, displayName: 'Edsger' },
    { id: katherine, displayName: 'Katherine' },
    { id: stranger, displayName: 'Stranger' },
  ])

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone: 'Europe/London',
    inviteCode: code,
    commissionerId: ada,
  })
  leagueId = league.id
  asUser(ada)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await harness.close()
})

const join = (inviteCode: string) => joinRoute(jsonRequest({ inviteCode }))

const emptyRequest = (method: string) => new Request('http://localhost/api', { method })

// Filtered in JS rather than in SQL: apps/web does not depend on drizzle-orm, and
// adding it so a test can write a WHERE clause would put a database driver in the
// dependency tree of the thing that must never reach a browser.
const memberRow = async (userId: string) => {
  const rows = await harness.db.select().from(leagueMembers)
  return rows.find((row) => row.userId === userId) ?? null
}

const activeMembers = async () => {
  const rows = await harness.db.select().from(leagueMembers)
  return rows.filter((row) => row.status === 'active').map((row) => row.userId)
}

const leagueRow = async () => {
  const rows = await harness.db.select().from(leagues)
  return rows.find((row) => row.id === leagueId) ?? null
}

const fill = async (...userIds: string[]) => {
  for (const userId of userIds) await joinLeague(harness.db, { leagueId, userId })
}

describe('POST /api/leagues/join', () => {
  it('admits a newcomer and returns the league they joined', async () => {
    asUser(grace)

    const response = await read(await join(code))

    expect(response.status).toBe(201)
    expect(response.body).toMatchObject({
      league: { id: leagueId, name: 'Thursday Film Club', myRole: 'member', memberCount: 2 },
    })
    expect(await memberRow(grace)).toMatchObject({ role: 'member', status: 'active' })
  })

  it('accepts a code typed in lowercase, spaced and hyphenated', async () => {
    asUser(grace)

    const response = await read(await joinRoute(jsonRequest({ inviteCode: ' abc-234 ' })))

    expect(response.status).toBe(201)
    expect(await activeMembers()).toContain(grace)
  })

  it('answers 404 for a code no league holds', async () => {
    asUser(grace)

    const response = await read(await join('ZZZZZZ'))

    expect(response.status).toBe(404)
    expect(await activeMembers()).toEqual([ada])
  })

  it('answers 404, not 400, for a code of the wrong shape', async () => {
    // A wrong-shaped code and a wrong code are the same mistake to the person typing,
    // and distinguishing them tells an enumerator which guesses were well-formed.
    asUser(grace)

    for (const inviteCode of ['', 'ABC', 'ABC2345', 'ABC!34', '000000']) {
      const response = await read(await joinRoute(jsonRequest({ inviteCode })))
      expect(response.status, inviteCode).toBe(404)
    }
  })

  it('leaks nothing about a league whose code was guessed wrong', async () => {
    asUser(grace)

    const response = await read(await join('ZZZZZZ'))

    expect(response.raw).not.toContain('Thursday')
    expect(response.raw).not.toContain(leagueId)
  })

  it('is idempotent for someone already in the league', async () => {
    await fill(grace)
    asUser(grace)

    const response = await read(await join(code))

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ league: { id: leagueId, memberCount: 2 } })
    expect(await harness.db.select().from(leagueMembers)).toHaveLength(2)
  })

  it('refuses a full league with 409 and says so', async () => {
    await fill(grace, alan, edsger, katherine)
    asUser(stranger)

    const response = await read(await join(code))

    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ error: 'league_full' })
    expect(await activeMembers()).toHaveLength(5)
  })

  it('refuses once a season is under way, because the roster locks at round 1', async () => {
    await lockRoster()
    asUser(grace)

    const response = await read(await join(code))

    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ error: 'season_underway' })
    expect(await activeMembers()).toEqual([ada])
  })

  it('lets a departed member back in while there is room', async () => {
    await fill(grace)
    await read(await kickRoute(emptyRequest('DELETE'), params({ id: leagueId, uid: grace })))
    asUser(grace)

    const response = await read(await join(code))

    expect(response.status).toBe(201)
    expect(await memberRow(grace)).toMatchObject({ status: 'active', role: 'member' })
  })

  it('refuses a departed member when the league filled up without them', async () => {
    await fill(grace)
    await read(await kickRoute(emptyRequest('DELETE'), params({ id: leagueId, uid: grace })))
    await fill(alan, edsger, katherine, stranger)
    asUser(grace)

    const response = await read(await join(code))

    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ error: 'league_full' })
  })

  it('refuses a code that has been rotated away', async () => {
    await read(await rotateRoute(emptyRequest('POST'), params({ id: leagueId })))
    asUser(grace)

    const response = await read(await join(code))

    expect(response.status).toBe(404)
    expect(await activeMembers()).toEqual([ada])
  })

  it('answers 409, not 500, when the last seat goes to someone else mid-request', async () => {
    // The count and the insert are not one operation. This fills the league in the
    // gap between them, so the route's own check passes and the capacity trigger is
    // what refuses -- the branch DECISIONS.md claims "answers identically" and which
    // nothing else reaches. Without the catch this is a 500.
    await fill(grace, alan, edsger)
    asUser(stranger)

    const realJoin = joinLeague
    const spy = vi
      .spyOn(await import('@movie-league/db'), 'joinLeague')
      .mockImplementationOnce(async (db, input) => {
        await realJoin(db, { leagueId, userId: katherine })
        return realJoin(db, input)
      })

    const response = await read(await join(code))

    expect(spy).toHaveBeenCalled()
    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ error: 'league_full' })
    expect(await activeMembers()).toHaveLength(5)
    expect(await memberRow(stranger)).toBeNull()
  })

  it('rejects a body that is not JSON with 400, not 500', async () => {
    asUser(grace)

    const response = await read(
      await joinRoute(
        new Request('http://localhost/api', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: 'not json',
        }),
      ),
    )

    expect(response.status).toBe(400)
  })

  it('rejects a signed-out caller with 401', async () => {
    asUser(null)
    expect((await read(await join(code))).status).toBe(401)
  })
})

describe('POST /api/leagues/:id/invite', () => {
  it('issues a new code of the configured shape', async () => {
    const response = await read(await rotateRoute(emptyRequest('POST'), params({ id: leagueId })))

    expect(response.status).toBe(200)
    const { league } = response.body as { league: { inviteCode: string } }
    expect(league.inviteCode).toMatch(new RegExp(`^[${inviteCodeAlphabet}]{${inviteCodeLength}}$`))
    expect(league.inviteCode).not.toBe(code)
  })

  it('stops the old code working', async () => {
    await rotateRoute(emptyRequest('POST'), params({ id: leagueId }))
    asUser(grace)

    expect((await read(await join(code))).status).toBe(404)
  })

  it('answers 403 to a member who is not the commissioner', async () => {
    await fill(grace)
    asUser(grace)

    const response = await read(await rotateRoute(emptyRequest('POST'), params({ id: leagueId })))

    expect(response.status).toBe(403)
    expect((await leagueRow())?.inviteCode).toBe(code)
  })

  it('answers 404 to a non-member -- not 403, which would confirm it exists', async () => {
    asUser(stranger)

    const response = await read(await rotateRoute(emptyRequest('POST'), params({ id: leagueId })))

    expect(response.status).toBe(404)
    expect(response.raw).not.toContain('Thursday')
  })

  it('still works mid-season, because a code is not a roster change', async () => {
    // Rotating cannot admit anyone while the roster is locked -- the join route
    // refuses regardless -- so there is no reason to take the ability away from a
    // commissioner who thinks a link has leaked.
    await lockRoster()

    expect(
      (await read(await rotateRoute(emptyRequest('POST'), params({ id: leagueId })))).status,
    ).toBe(200)
  })

  it('rejects a signed-out caller with 401', async () => {
    asUser(null)
    expect(
      (await read(await rotateRoute(emptyRequest('POST'), params({ id: leagueId })))).status,
    ).toBe(401)
  })
})

describe('DELETE /api/leagues/:id/members/:uid', () => {
  const kick = (uid: string, id = leagueId) =>
    kickRoute(emptyRequest('DELETE'), params({ id, uid }))

  beforeEach(async () => {
    await fill(grace, alan)
  })

  it('lets the commissioner kick a member and returns the new roster', async () => {
    const response = await read(await kick(grace))

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ league: { memberCount: 2 } })
    expect(await memberRow(grace)).toMatchObject({ status: 'departed' })
  })

  it('keeps the departed row, so past standings stay attributable', async () => {
    await kick(grace)
    expect(await memberRow(grace)).not.toBeNull()
  })

  it('answers 403 to a member who is not the commissioner', async () => {
    asUser(grace)

    expect((await read(await kick(alan))).status).toBe(403)
    expect(await memberRow(alan)).toMatchObject({ status: 'active' })
  })

  it('answers 404 to a non-member, leaking nothing', async () => {
    asUser(stranger)

    const response = await read(await kick(grace))

    expect(response.status).toBe(404)
    expect(response.raw).not.toContain('Thursday')
    expect(await memberRow(grace)).toMatchObject({ status: 'active' })
  })

  it('answers 404 for a target who is not in the league', async () => {
    expect((await read(await kick(stranger))).status).toBe(404)
  })

  it('answers 404 for a target who has already departed', async () => {
    await kick(grace)
    expect((await read(await kick(grace))).status).toBe(404)
  })

  it('refuses the commissioner kicking themselves', async () => {
    // Leaving has to say who takes the league on. This route cannot, so it refuses
    // rather than letting a league lose its owner.
    const response = await read(await kick(ada))

    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ error: 'cannot_kick_yourself' })
    expect(await memberRow(ada)).toMatchObject({ status: 'active' })
  })

  it('refuses once a season is under way', async () => {
    await lockRoster()

    const response = await read(await kick(grace))

    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ error: 'season_underway' })
    expect(await memberRow(grace)).toMatchObject({ status: 'active' })
  })

  it('answers 404 rather than 500 for ids that are not uuids', async () => {
    expect((await read(await kick(grace, 'nonsense'))).status).toBe(404)
    expect((await read(await kick('nonsense'))).status).toBe(404)
  })

  it('rejects a signed-out caller with 401', async () => {
    asUser(null)
    expect((await read(await kick(grace))).status).toBe(401)
  })
})

describe('POST /api/leagues/:id/transfer', () => {
  const transfer = (userId: unknown, id = leagueId) =>
    transferRoute(jsonRequest({ userId }), params({ id }))

  beforeEach(async () => {
    await fill(grace)
  })

  it('moves the role, by both records of who holds it', async () => {
    const response = await read(await transfer(grace))

    expect(response.status).toBe(200)

    expect((await leagueRow())?.commissionerId).toBe(grace)
    expect(await memberRow(grace)).toMatchObject({ role: 'commissioner' })
    expect(await memberRow(ada)).toMatchObject({ role: 'member', status: 'active' })
  })

  it('reports the caller new role back to them', async () => {
    const response = await read(await transfer(grace))
    expect(response.body).toMatchObject({ league: { myRole: 'member' } })
  })

  it('answers 403 to a member who is not the commissioner', async () => {
    asUser(grace)
    expect((await read(await transfer(ada))).status).toBe(403)
  })

  it('answers 404 to a non-member', async () => {
    asUser(stranger)
    const response = await read(await transfer(grace))
    expect(response.status).toBe(404)
    expect(response.raw).not.toContain('Thursday')
  })

  it('rejects a successor who is not a member of the league', async () => {
    const response = await read(await transfer(stranger))

    expect(response.status).toBe(400)
    expect((await leagueRow())?.commissionerId).toBe(ada)
  })

  it('rejects a successor who has departed', async () => {
    await fill(alan)
    await kickRoute(emptyRequest('DELETE'), params({ id: leagueId, uid: alan }))

    expect((await read(await transfer(alan))).status).toBe(400)
  })

  it('rejects handing over to yourself', async () => {
    const response = await read(await transfer(ada))

    expect(response.status).toBe(400)
    expect(await memberRow(ada)).toMatchObject({ role: 'commissioner' })
  })

  it('rejects a missing or non-string successor', async () => {
    for (const userId of [undefined, 42, null, { userId: grace }]) {
      expect((await read(await transfer(userId))).status).toBe(400)
    }
  })

  it('refuses once a season is under way', async () => {
    await lockRoster()

    const response = await read(await transfer(grace))

    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ error: 'season_underway' })
  })

  it('rejects a signed-out caller with 401', async () => {
    asUser(null)
    expect((await read(await transfer(grace))).status).toBe(401)
  })
})

describe('DELETE /api/leagues/:id/members/me', () => {
  const leave = (body?: unknown, id = leagueId) =>
    leaveRoute(
      body === undefined
        ? emptyRequest('DELETE')
        : new Request('http://localhost/api', {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
      params({ id }),
    )

  it('hands over and departs when a successor is named', async () => {
    await fill(grace)

    const response = await read(await leave({ successorId: grace }))

    expect(response.status).toBe(200)
    expect((await leagueRow())?.commissionerId).toBe(grace)
    expect(await memberRow(grace)).toMatchObject({ role: 'commissioner', status: 'active' })
    expect(await memberRow(ada)).toMatchObject({ role: 'member', status: 'departed' })

    // No league body. The caller stopped being a member one statement ago, and the
    // only league view available to build is the successor's -- which would report
    // `myRole: 'commissioner'` to someone who just gave the role away.
    expect(response.body).toEqual({ deleted: false })
    expect(response.raw).not.toContain('Thursday')
  })

  it('deletes the league when the commissioner is its only member', async () => {
    const response = await read(await leave())

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ deleted: true })
    expect(await harness.db.select().from(leagues)).toHaveLength(0)
    expect(await harness.db.select().from(leagueMembers)).toHaveLength(0)
    expect(await harness.db.select().from(profiles)).toHaveLength(6)
  })

  it('refuses to leave a league ownerless when no successor is named', async () => {
    await fill(grace)

    const response = await read(await leave())

    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({ error: 'successor_required' })
    expect(await harness.db.select().from(leagues)).toHaveLength(1)
    expect(await memberRow(ada)).toMatchObject({ status: 'active', role: 'commissioner' })
  })

  it('refuses a successor who is not an active member', async () => {
    await fill(grace)

    expect((await read(await leave({ successorId: stranger }))).status).toBe(400)
    expect(await memberRow(ada)).toMatchObject({ status: 'active' })
  })

  it('never deletes the league of a sole commissioner who named someone', async () => {
    // The destructive case. `uuidField` answers null for "absent" and for "present
    // but not a uuid" alike, so a typo in successorId used to collapse to "named
    // nobody" -- and for a commissioner with no other members, naming nobody means
    // delete the league. A request that asked for a hand-over must never be read as
    // a request to destroy the thing.
    for (const successorId of ['nope', '', 42, null, 'not-a-uuid-at-all']) {
      const response = await read(await leave({ successorId }))

      expect(response.status, JSON.stringify(successorId)).toBe(400)
      expect(await harness.db.select().from(leagues)).toHaveLength(1)
    }
  })

  it('still deletes the league when a sole commissioner names nobody at all', async () => {
    // The distinction the case above turns on: an absent field is a real "I am the
    // only one here", a malformed one is a mistake.
    expect((await read(await leave({}))).status).toBe(200)
    expect(await harness.db.select().from(leagues)).toHaveLength(0)
  })

  it('rejects a malformed successor rather than reading it as none', async () => {
    await fill(grace)

    const response = await read(await leave({ successorId: 'nope' }))

    expect(response.status).toBe(400)
    expect(await memberRow(ada)).toMatchObject({ status: 'active', role: 'commissioner' })
  })

  it('refuses naming yourself', async () => {
    await fill(grace)

    expect((await read(await leave({ successorId: ada }))).status).toBe(400)
    expect(await memberRow(ada)).toMatchObject({ status: 'active' })
  })

  it('refuses an ordinary member, who has no way out but being kicked', async () => {
    await fill(grace)
    asUser(grace)

    const response = await read(await leave({ successorId: ada }))

    expect(response.status).toBe(403)
    expect(await memberRow(grace)).toMatchObject({ status: 'active' })
  })

  it('answers 404 to a non-member', async () => {
    asUser(stranger)

    const response = await read(await leave())

    expect(response.status).toBe(404)
    expect(response.raw).not.toContain('Thursday')
    expect(await harness.db.select().from(leagues)).toHaveLength(1)
  })

  it('refuses once a season is under way', async () => {
    await fill(grace)
    await lockRoster()

    const response = await read(await leave({ successorId: grace }))

    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ error: 'season_underway' })
    expect(await memberRow(ada)).toMatchObject({ status: 'active' })
  })

  it('does not delete a league a season is running in, even for a sole member', async () => {
    await lockRoster()

    expect((await read(await leave())).status).toBe(409)
    expect(await harness.db.select().from(leagues)).toHaveLength(1)
  })

  it('rejects a signed-out caller with 401', async () => {
    asUser(null)
    expect((await read(await leave())).status).toBe(401)
  })
})
