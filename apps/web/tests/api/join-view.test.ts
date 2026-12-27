/**
 * The shared join resolution, which both `/join/<code>` and `POST /api/leagues/join`
 * consult. Tested directly because the page that used to carry this logic is a server
 * component and nothing was covering it -- which is how a double percent-decode shipped.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import { createLeague, joinLeague, profiles, rounds, seasons } from '@movie-league/db'
import { planRound } from '@movie-league/core'

import { resolveJoin } from '@/lib/api/join'

let harness: TestDb
let leagueId: string

/** A real running season whose round 1 has opened, which is what locks the roster. */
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
const others = [3, 4, 5, 6].map((n) => `00000000-0000-4000-8000-00000000000${n}`)

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  await harness.db
    .insert(profiles)
    .values([ada, grace, ...others].map((id, index) => ({ id, displayName: `Member ${index}` })))

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone: 'Europe/London',
    inviteCode: 'ABC234',
    commissionerId: ada,
  })
  leagueId = league.id
})

afterEach(async () => {
  vi.restoreAllMocks()
  await harness.close()
})

describe('resolveJoin', () => {
  it('offers a league with room', async () => {
    const view = await resolveJoin('ABC234', grace)

    expect(view).toMatchObject({
      state: 'can_join',
      inviteCode: 'ABC234',
      league: { id: leagueId, name: 'Thursday Film Club', activeMembers: 1, maxMembers: 5 },
    })
  })

  it('normalises what the caller typed', async () => {
    for (const typed of ['abc234', ' ABC-234 ', 'abc 234', 'ABC—234']) {
      expect((await resolveJoin(typed, grace)).state, typed).toBe('can_join')
    }
  })

  it('does not decode a second time', async () => {
    // Next.js has already percent-decoded a dynamic segment by the time a page sees
    // it. Decoding again turned `/join/%25` -- which arrives here as a bare `%` --
    // into a URIError and a 500 page, and `/join/%2541` into a silent `A`.
    for (const decoded of ['%', '%41', '%2541', 'ABC%234']) {
      expect((await resolveJoin(decoded, grace)).state, decoded).toBe('unknown_code')
    }
  })

  it('answers a malformed code exactly as it answers a wrong one', async () => {
    const wrong = await resolveJoin('ZZZZZZ', grace)
    const malformed = await resolveJoin('nope!!', grace)

    expect(wrong).toEqual({ state: 'unknown_code' })
    expect(malformed).toEqual(wrong)
  })

  it('recognises a member who is already in', async () => {
    const view = await resolveJoin('ABC234', ada)
    expect(view.state).toBe('already_member')
  })

  it('refuses a full league', async () => {
    for (const userId of others) await joinLeague(harness.db, { leagueId, userId })

    expect(await resolveJoin('ABC234', grace)).toMatchObject({
      state: 'refused',
      reason: 'full',
    })
  })

  it('refuses once a season is under way', async () => {
    await lockRoster()

    expect(await resolveJoin('ABC234', grace)).toMatchObject({
      state: 'refused',
      reason: 'season_underway',
    })
  })

  it('tells an existing member they are in even when the league is full', async () => {
    for (const userId of others) await joinLeague(harness.db, { leagueId, userId })

    expect((await resolveJoin('ABC234', ada)).state).toBe('already_member')
  })
})
