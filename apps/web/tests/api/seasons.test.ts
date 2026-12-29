/**
 * The routes that start a season and move a round.
 *
 * Nothing is mocked but the session and the clock. Time is the interesting one: every
 * phase these routes report is derived from `now`, so a test that wants a round in
 * `watching` moves the clock rather than writing a column -- there is no column.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asUser, atTime, getRequest, jsonRequest, params, read, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import {
  createLeague,
  endSeasonEarly,
  joinLeague,
  kickMember,
  profiles,
  type RoundRow,
} from '@movie-league/db'

import { POST as startSeasonRoute } from '@/app/api/leagues/[id]/seasons/route'
import { GET as leagueRoute } from '@/app/api/leagues/[id]/route'
import { GET as roundRoute, PATCH as patchRoundRoute } from '@/app/api/rounds/[id]/route'
import { POST as cancelRoundRoute } from '@/app/api/rounds/[id]/cancel/route'
import { POST as appendRoundRoute } from '@/app/api/seasons/[id]/rounds/route'
import { POST as joinRoute } from '@/app/api/leagues/join/route'
import { PATCH as patchSeasonRoute } from '@/app/api/seasons/[id]/route'

let harness: TestDb
let leagueId: string

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'
const katherine = '00000000-0000-4000-8000-000000000004'
const stranger = '00000000-0000-4000-8000-000000000009'

const code = 'ABC234'
const timeZone = 'America/New_York'

/** The clock every test starts on. Round 1 opens here, so it is `submitting` at once. */
const start = new Date('2027-01-04T15:00:00Z')

const settings = { plannedRounds: 6, dropLowest: true, prompt: 'best heist movie' }

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  atTime(start)

  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: alan, displayName: 'Alan' },
    { id: katherine, displayName: 'Katherine' },
    { id: stranger, displayName: 'Stranger' },
  ])

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone,
    inviteCode: code,
    commissionerId: ada,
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

interface RoundView {
  id: string
  index: number
  prompt: string | null
  phase: string
  submissionClosesAt: string
  votingOpensAt: string
  votingClosesAt: string
  extensionIndex: number
  expiresAt: string
}

const startSeason = async (body: Record<string, unknown> = settings) =>
  read(await startSeasonRoute(jsonRequest(body), params({ id: leagueId })))

/** Start a season as the commissioner and hand back the round it opened. */
const openRoundOne = async (): Promise<RoundView> => {
  await fillRoster()
  asUser(ada)
  const response = await startSeason()
  expect(response.status).toBe(201)
  return (response.body as { round: RoundView }).round
}

describe('the prompts for rounds that do not exist yet', () => {
  /** Start a season as the commissioner, and hand back its id and the round it opened. */
  const startWithQueue = async (laterPrompts: unknown) => {
    await fillRoster()
    asUser(ada)
    const response = await startSeason({ ...settings, laterPrompts })
    return response
  }

  it('queues the later prompts on the season rather than on rounds', async () => {
    // Beta's fourth finding. Rounds materialise one at a time, so there is nowhere to
    // put round 4's question in January -- the queue is where it waits. See
    // DECISIONS.md for the phase-derivation trap that rules out writing all the
    // rounds up front instead.
    const { status, body } = await startWithQueue(['best sequel', 'best under 90 minutes'])

    expect(status).toBe(201)
    expect(body).toMatchObject({
      season: { plannedPrompts: ['best sequel', 'best under 90 minutes'] },
      round: { index: 1, prompt: 'best heist movie' },
    })
  })

  it('accepts a season with nothing queued, which is how it behaved before', async () => {
    const { status, body } = await startWithQueue(undefined)

    expect(status).toBe(201)
    expect(body).toMatchObject({ season: { plannedPrompts: [] } })
  })

  it('drops trailing blanks, because the form sends a field per planned round', async () => {
    const { status, body } = await startWithQueue(['best sequel', '', '   ', ''])

    expect(status).toBe(201)
    expect(body).toMatchObject({ season: { plannedPrompts: ['best sequel'] } })
  })

  it('refuses a blank with a worded round after it, rather than closing the gap', async () => {
    // The queue is positional. Silently removing the blank would move the third
    // prompt onto round 3 and hand back a season worded one round out of step with
    // the one that was sent -- a wrong answer that looks like it worked.
    const { status, body } = await startWithQueue(['best sequel', '', 'best under 90 minutes'])

    expect(status).toBe(400)
    expect(body).toMatchObject({ message: expect.stringContaining('blank') })
  })

  it('refuses more prompts than the season has rounds', async () => {
    await fillRoster()
    asUser(ada)
    const { status } = await startSeason({
      ...settings,
      plannedRounds: 4,
      laterPrompts: ['a', 'b', 'c', 'd'],
    })

    expect(status).toBe(400)
  })

  it('refuses anything that is not a list of strings', async () => {
    expect((await startWithQueue('best sequel')).status).toBe(400)
    expect((await startWithQueue([1, 2])).status).toBe(400)
  })

  it('measures a prompt as a prompt, not as a league name', async () => {
    // 120 characters, which `validatePrompt` allows and `validateLeagueName` does not.
    // This route called the wrong one until beta, so a commissioner wording a round in
    // a sentence was told "league name cannot exceed 60 characters" -- a limit SPEC.md
    // never set for prompts, about a field they were not editing. M4 fixed PATCH
    // /api/rounds/:id and left this caller behind.
    const long = 'best film about '.repeat(7).trim()
    expect(long.length).toBeGreaterThan(60)
    expect(long.length).toBeLessThanOrEqual(120)

    await fillRoster()
    asUser(ada)
    const { status, body } = await startSeason({ ...settings, prompt: long })

    expect(status).toBe(201)
    expect(body).toMatchObject({ round: { prompt: long } })
  })
})

describe('PATCH /api/seasons/:id', () => {
  /** A running season, and its id. */
  const runningSeason = async (laterPrompts: string[] = ['best sequel']) => {
    await fillRoster()
    asUser(ada)
    const { body } = await startSeason({ ...settings, laterPrompts })
    return (body as { season: { id: string } }).season.id
  }

  /** Sends `expectedPrompts` as whatever the season actually holds, unless told otherwise. */
  const patchSeason = async (seasonId: string, body: Record<string, unknown>) =>
    read(
      await patchSeasonRoute(
        jsonRequest({ expectedPrompts: ['best sequel'], ...body }),
        params({ id: seasonId }),
      ),
    )

  it('lets the commissioner reword the rest of the season', async () => {
    const seasonId = await runningSeason()

    const { status, body } = await patchSeason(seasonId, {
      plannedPrompts: ['best sequel', 'best debut'],
    })
    expect(status).toBe(200)
    expect(body).toMatchObject({ season: { plannedPrompts: ['best sequel', 'best debut'] } })
  })

  it('refuses a write built on a queue that has since moved on', async () => {
    // The hazard a row lock cannot cover: a STALE CLIENT. Finalisation is lazy and
    // fires on any member's page load, so the head of this queue can be taken between
    // the render that filled the form and the Save that submits it. A blind write
    // would put a prompt the league has just played back at the front of the queue --
    // and nothing downstream could ever detect it, because every prompt is a plausible
    // prompt for every round.
    const seasonId = await runningSeason(['best sequel', 'best debut'])

    const { status } = await patchSeason(seasonId, {
      // What the page was showing before round 2 took 'best sequel'.
      expectedPrompts: ['best sequel', 'best debut'],
      plannedPrompts: ['best sequel', 'best debut', 'best remake'],
    })
    // The season really holds ['best sequel', 'best debut'], so this one succeeds...
    expect(status).toBe(200)

    // ...and the same request sent twice does not: the second carries an
    // `expectedPrompts` that is now a render out of date.
    const second = await patchSeason(seasonId, {
      expectedPrompts: ['best sequel', 'best debut'],
      plannedPrompts: ['something else entirely'],
    })
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ error: 'prompts_moved_on' })
  })

  it('requires the caller to say what it was looking at', async () => {
    const seasonId = await runningSeason()
    const { status } = await read(
      await patchSeasonRoute(jsonRequest({ plannedPrompts: ['a'] }), params({ id: seasonId })),
    )

    expect(status).toBe(400)
  })

  it('refuses a write onto a season that ended, checked under the lock', async () => {
    // The route reads the season in one transaction and `setPlannedPrompts` writes in
    // another, so the status is re-derived under the row lock rather than trusted from
    // the earlier read. The empty-queue case is the one that would otherwise slip past
    // the compare-and-swap, since `[]` still matches `[]` after a finished season has
    // had its queue blanked.
    // Ended through the real query rather than by writing the column, so the test
    // cannot pass against a status this app would never actually produce. Round 1 is
    // `submitting` with no films, which is a phase SPEC.md lets a season end from.
    const seasonId = await runningSeason([])
    await endSeasonEarly(harness.db, seasonId, state.clock.now())

    const { status, body } = await patchSeason(seasonId, {
      expectedPrompts: [],
      plannedPrompts: ['too late'],
    })
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'season_over' })
  })

  it('refuses a plan longer than a season can run', async () => {
    // The POST has always capped this; the route whose whole job is editing the array
    // did not, so it would take an unbounded text[] of 120-character strings.
    const seasonId = await runningSeason()

    const { status, body } = await patchSeason(seasonId, {
      plannedPrompts: Array.from({ length: 12 }, (_, at) => `round ${at}`),
    })
    expect(status).toBe(400)
    expect(body).toMatchObject({ message: expect.stringContaining('at most') })
  })

  it('refuses an ordinary member', async () => {
    const seasonId = await runningSeason()
    asUser(grace)

    expect((await patchSeason(seasonId, { plannedPrompts: ['mine now'] })).status).toBe(403)
  })

  it('tells a non-member nothing, and never that the season is there', async () => {
    const seasonId = await runningSeason()
    asUser(stranger)

    const { status, body } = await patchSeason(seasonId, { plannedPrompts: [] })
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('answers 404 for a season id that is not a uuid, without querying', async () => {
    await runningSeason()
    expect((await patchSeason('not-a-uuid', { plannedPrompts: [] })).status).toBe(404)
  })

  it('refuses a blank with a worded round after it', async () => {
    const seasonId = await runningSeason()

    const { status } = await patchSeason(seasonId, { plannedPrompts: ['a', '', 'c'] })
    expect(status).toBe(400)
  })

  it('can empty the queue, which puts the season back to being asked each month', async () => {
    const seasonId = await runningSeason()

    const { status, body } = await patchSeason(seasonId, { plannedPrompts: [] })
    expect(status).toBe(200)
    expect(body).toMatchObject({ season: { plannedPrompts: [] } })
  })
})

describe('POST /api/leagues/:id/seasons', () => {
  it('tells a non-member nothing', async () => {
    await fillRoster()
    asUser(stranger)

    const { status, body } = await startSeason()
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('refuses an ordinary member, who can see the league', async () => {
    // 403, not 404: they are looking at a league they belong to, and denying it
    // exists would be a fiction that protects nothing.
    await fillRoster()
    asUser(grace)

    expect((await startSeason()).status).toBe(403)
  })

  it('refuses a league of fewer than three members', async () => {
    await joinLeague(harness.db, { leagueId, userId: grace })
    asUser(ada)

    const { status, body } = await startSeason()
    expect(status).toBe(400)
    expect(body).toMatchObject({ message: expect.stringContaining('member') })
  })

  it('opens round 1 immediately, in the submitting phase', async () => {
    const round = await openRoundOne()

    expect(round.index).toBe(1)
    expect(round.prompt).toBe('best heist movie')
    expect(round.phase).toBe('submitting')
    expect(round.extensionIndex).toBe(0)
  })

  it('lays the deadlines out from the template, in the league time zone', async () => {
    const round = await openRoundOne()

    // 2027-01-07 20:00 New York, three local days on at the deadline hour.
    expect(round.submissionClosesAt).toBe('2027-01-08T01:00:00.000Z')
    expect(round.votingOpensAt).toBe('2027-01-29T01:00:00.000Z')
    expect(round.votingClosesAt).toBe('2027-02-02T01:00:00.000Z')
    expect(round.expiresAt).toBe('2027-02-07T01:00:00.000Z')
  })

  it.each([3, 9, 6.5])('rejects a season of %s rounds', async (plannedRounds) => {
    await fillRoster()
    asUser(ada)

    expect((await startSeason({ ...settings, plannedRounds })).status).toBe(400)
  })

  it('requires a prompt for round 1, because a round with none cannot open', async () => {
    await fillRoster()
    asUser(ada)

    expect((await startSeason({ plannedRounds: 6, dropLowest: true })).status).toBe(400)
  })

  it('rejects a blank prompt', async () => {
    await fillRoster()
    asUser(ada)

    expect((await startSeason({ ...settings, prompt: '   ' })).status).toBe(400)
  })

  it('requires drop-lowest to be stated rather than guessed', async () => {
    await fillRoster()
    asUser(ada)

    expect((await startSeason({ plannedRounds: 6, prompt: 'a prompt' })).status).toBe(400)
  })

  it('refuses a second season while one is running', async () => {
    await openRoundOne()

    const { status, body } = await startSeason()
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'cannot_start' })
  })
})

describe('the roster, once a season has really started', () => {
  /**
   * The end-to-end test M3 recorded as owed. Its route tests drove this path by
   * mocking `isSeasonInProgress`; here the season is started through the real route
   * and the refusal comes from real rows.
   */
  const joinWithCode = async () => read(await joinRoute(jsonRequest({ inviteCode: code })))

  it('lets the same person in before the season, and refuses them after', async () => {
    // Both halves in one test, against one league, so the refusal cannot be an
    // accident of some other difference in the fixture.
    await fillRoster()
    asUser(katherine)
    expect((await joinWithCode()).status).toBe(201)

    // Katherine is in, so the roster is four. Remove her again and start the season.
    await kickMember(harness.db, { leagueId, userId: katherine })

    asUser(ada)
    await startSeason()

    asUser(katherine)
    const { status, body } = await joinWithCode()
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'season_underway' })
  })

  it('refuses a brand-new arrival once round 1 has opened', async () => {
    await openRoundOne()
    asUser(katherine)

    const { status, body } = await joinWithCode()
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'season_underway' })
  })
})

describe('GET /api/rounds/:id', () => {
  it('tells a non-member nothing', async () => {
    const round = await openRoundOne()
    asUser(stranger)

    const { status, body } = await read(await roundRoute(getRequest(), params({ id: round.id })))
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('gives a member the round with its derived phase', async () => {
    const round = await openRoundOne()
    asUser(grace)

    const { status, body } = await read(await roundRoute(getRequest(), params({ id: round.id })))
    expect(status).toBe(200)
    expect(body).toMatchObject({ round: { phase: 'submitting', prompt: 'best heist movie' } })
  })

  it('never mentions who submitted anything', async () => {
    // SPEC.md § Visibility rule 2 is a security property, and the cheapest time to
    // hold it is before `submissions` exists. Asserted on the raw JSON, not the
    // typed shape, because a leak would be a field the type never mentioned.
    const round = await openRoundOne()
    asUser(grace)

    const { raw } = await read(await roundRoute(getRequest(), params({ id: round.id })))
    expect(raw).not.toContain('user_id')
    expect(raw).not.toContain('userId')
    expect(raw).not.toContain(ada)
  })

  it('reports the effective deadline, not the stored column', async () => {
    // Nobody can submit yet, so by this date the deadline has been extending for
    // weeks -- with no scheduler having run even once.
    const round = await openRoundOne()
    atTime(new Date('2027-01-20T00:00:00Z'))
    asUser(grace)

    const { body } = await read(await roundRoute(getRequest(), params({ id: round.id })))
    const after = (body as { round: RoundView }).round
    expect(after.phase).toBe('submitting')
    expect(Date.parse(after.submissionClosesAt)).toBeGreaterThan(
      Date.parse(round.submissionClosesAt),
    )
    expect(after.extensionIndex).toBeGreaterThan(0)
  })

  it('expires the round once the backstop passes', async () => {
    const round = await openRoundOne()
    atTime(new Date('2027-02-07T01:00:00Z'))
    asUser(grace)

    const { body } = await read(await roundRoute(getRequest(), params({ id: round.id })))
    expect((body as { round: RoundView }).round.phase).toBe('expired')
  })
})

describe('PATCH /api/rounds/:id', () => {
  it('refuses an ordinary member', async () => {
    const round = await openRoundOne()
    asUser(grace)

    const response = await patchRoundRoute(
      jsonRequest({ deadline: 'votingClosesAt', to: '2027-03-01T01:00:00Z' }, 'PATCH'),
      params({ id: round.id }),
    )
    expect((await read(response)).status).toBe(403)
  })

  it('pushes the live deadline later', async () => {
    const round = await openRoundOne()
    asUser(ada)

    const { status, body } = await read(
      await patchRoundRoute(
        jsonRequest({ deadline: 'submissionClosesAt', to: '2027-01-20T01:00:00Z' }, 'PATCH'),
        params({ id: round.id }),
      ),
    )
    expect(status).toBe(200)
    expect((body as { round: RoundView }).round.submissionClosesAt).toBe('2027-01-20T01:00:00.000Z')
  })

  it('refuses to pull a deadline earlier, rather than appearing to accept it', async () => {
    // The derivation takes max(stored, derived), so an earlier value would be
    // silently ignored -- which to the commissioner looks like it worked.
    const round = await openRoundOne()
    asUser(ada)

    const { status, body } = await read(
      await patchRoundRoute(
        jsonRequest({ deadline: 'submissionClosesAt', to: '2027-01-05T01:00:00Z' }, 'PATCH'),
        params({ id: round.id }),
      ),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'not_later' })
  })

  it('refuses a deadline later than the column but earlier than the effective one', async () => {
    // The thing that actually gets ignored is anything below max(stored, derived).
    // By this date the round has auto-extended for weeks, so a value a day past the
    // stored column is still in its past -- accepting it would write a row and
    // change nothing, which is the "appearing to accept it" SPEC.md forbids.
    const round = await openRoundOne()
    atTime(new Date('2027-01-25T00:00:00Z'))
    asUser(ada)

    const { status, body } = await read(
      await patchRoundRoute(
        jsonRequest({ deadline: 'submissionClosesAt', to: '2027-01-09T01:00:00Z' }, 'PATCH'),
        params({ id: round.id }),
      ),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'not_later' })
  })

  it('refuses to extend a deadline the round is not waiting on', async () => {
    // Extending submissions on a round in `watching` would walk it BACKWARDS into
    // `submitting`, reopening the lineup after it was revealed and restarting the
    // 21-day watch window. Only the live deadline may move.
    const round = await openRoundOne()
    asUser(ada)

    const { status, body } = await read(
      await patchRoundRoute(
        jsonRequest({ deadline: 'votingClosesAt', to: '2027-03-01T01:00:00Z' }, 'PATCH'),
        params({ id: round.id }),
      ),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'not_the_live_deadline' })
  })

  it('refuses any extension on a round with no live deadline', async () => {
    const round = await openRoundOne()
    atTime(new Date('2027-02-07T01:00:00Z'))
    asUser(ada)

    const { status, body } = await read(
      await patchRoundRoute(
        jsonRequest({ deadline: 'submissionClosesAt', to: '2027-04-01T01:00:00Z' }, 'PATCH'),
        params({ id: round.id }),
      ),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'no_live_deadline' })
  })

  it('defers expiry when the commissioner extends past the backstop', async () => {
    const round = await openRoundOne()
    asUser(ada)
    await patchRoundRoute(
      jsonRequest({ deadline: 'submissionClosesAt', to: '2027-03-02T01:00:00Z' }, 'PATCH'),
      params({ id: round.id }),
    )

    atTime(new Date('2027-02-10T00:00:00Z'))
    const { body } = await read(await roundRoute(getRequest(), params({ id: round.id })))
    expect((body as { round: RoundView }).round.phase).toBe('submitting')
  })

  it('refuses a prompt once the round is open', async () => {
    const round = await openRoundOne()
    asUser(ada)

    const { status, body } = await read(
      await patchRoundRoute(
        jsonRequest({ prompt: 'something else' }, 'PATCH'),
        params({ id: round.id }),
      ),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_open' })
  })

  it('writes a prompt on a scheduled round, rebasing its timestamps', async () => {
    // The only way to reach a scheduled round in M4 is to cancel an open one; its
    // replacement carries no prompt.
    const round = await openRoundOne()
    asUser(ada)
    const cancelled = await read(await cancelRoundRoute(getRequest(), params({ id: round.id })))
    const replacement = (cancelled.body as { round: RoundView }).round

    atTime(new Date('2027-02-20T15:00:00Z'))
    const { status, body } = await read(
      await patchRoundRoute(
        jsonRequest({ prompt: 'best road movie' }, 'PATCH'),
        params({ id: replacement.id }),
      ),
    )

    expect(status).toBe(200)
    const after = (body as { round: RoundView }).round
    expect(after.prompt).toBe('best road movie')
    expect(after.phase).toBe('submitting')
    // Rebased from the moment the prompt was written, not from when the round was
    // created -- otherwise a round stalled for weeks opens already expired.
    expect(Date.parse(after.submissionClosesAt)).toBeGreaterThan(Date.parse('2027-02-20T15:00:00Z'))
  })
})

describe('POST /api/rounds/:id/cancel', () => {
  it('refuses an ordinary member', async () => {
    const round = await openRoundOne()
    asUser(grace)

    expect(
      (await read(await cancelRoundRoute(getRequest(), params({ id: round.id })))).status,
    ).toBe(403)
  })

  it('cancels a stalled round and answers with its replacement', async () => {
    const round = await openRoundOne()
    asUser(ada)

    const { status, body } = await read(
      await cancelRoundRoute(getRequest(), params({ id: round.id })),
    )
    expect(status).toBe(200)

    const replacement = (body as { round: RoundView }).round
    expect(replacement.id).not.toBe(round.id)
    expect(replacement.index).toBe(2)
    expect(replacement.prompt).toBeNull()
    expect(replacement.phase).toBe('scheduled')
  })

  it('refuses once the round has its films and people are watching', async () => {
    // There is no way to submit a film at this milestone, so `watching` cannot be
    // reached through the app. The refusal is still reachable from the other end:
    // an expired round is equally past the point of cancelling.
    const round = await openRoundOne()
    atTime(new Date('2027-02-07T01:00:00Z'))
    asUser(ada)

    const { status, body } = await read(
      await cancelRoundRoute(getRequest(), params({ id: round.id })),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'cannot_cancel' })
  })
})

describe('POST /api/seasons/:id/rounds', () => {
  const seasonIdOf = async (): Promise<string> => {
    const { body } = await read(await leagueRoute(getRequest(), params({ id: leagueId })))
    return (body as { season: { id: string } }).season.id
  }

  it('tells a non-member nothing', async () => {
    await openRoundOne()
    const seasonId = await seasonIdOf()
    asUser(stranger)

    const { status, body } = await read(
      await appendRoundRoute(jsonRequest({ prompt: 'best sequel' }), params({ id: seasonId })),
    )
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('refuses an ordinary member', async () => {
    await openRoundOne()
    const seasonId = await seasonIdOf()
    asUser(grace)

    expect(
      (
        await read(
          await appendRoundRoute(jsonRequest({ prompt: 'best sequel' }), params({ id: seasonId })),
        )
      ).status,
    ).toBe(403)
  })

  it('adds a round the commissioner asked for', async () => {
    await openRoundOne()
    const seasonId = await seasonIdOf()

    const { status, body } = await read(
      await appendRoundRoute(jsonRequest({ prompt: 'best sequel' }), params({ id: seasonId })),
    )
    expect(status).toBe(201)
    expect((body as { round: RoundView }).round).toMatchObject({ index: 2, prompt: 'best sequel' })
  })

  it('refuses to take the season past eight rounds', async () => {
    await openRoundOne()
    const seasonId = await seasonIdOf()

    // Planned at 6, so two may be added and the third is refused.
    await appendRoundRoute(jsonRequest({ prompt: 'round 7' }), params({ id: seasonId }))
    await appendRoundRoute(jsonRequest({ prompt: 'round 8' }), params({ id: seasonId }))

    const { status, body } = await read(
      await appendRoundRoute(jsonRequest({ prompt: 'round 9' }), params({ id: seasonId })),
    )
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'cannot_append' })
  })
})

describe('GET /api/leagues/:id', () => {
  it('carries no season or round before one starts', async () => {
    await fillRoster()
    asUser(ada)

    const { body } = await read(await leagueRoute(getRequest(), params({ id: leagueId })))
    expect(body).toMatchObject({ season: null, currentRound: null })
  })

  it('carries the current round once a season is running', async () => {
    await openRoundOne()
    asUser(grace)

    const { body } = await read(await leagueRoute(getRequest(), params({ id: leagueId })))
    expect(body).toMatchObject({
      season: { number: 1, plannedRounds: 6, dropLowest: true },
      currentRound: { index: 1, phase: 'submitting' },
    })
  })

  it('materialises the replacement for an expired round on a plain page load', async () => {
    // SPEC.md: the replacement is lazy, on whichever comes first -- the tick, or the
    // first request that needs the league's current round. No tick exists yet.
    const round = await openRoundOne()
    atTime(new Date('2027-02-07T01:00:00Z'))
    asUser(grace)

    const { body } = await read(await leagueRoute(getRequest(), params({ id: leagueId })))
    const current = (body as { currentRound: RoundView }).currentRound
    expect(current.id).not.toBe(round.id)
    expect(current.index).toBe(2)
    expect(current.phase).toBe('scheduled')
  })

  it('still tells a non-member nothing', async () => {
    await openRoundOne()
    asUser(stranger)

    const { status, body } = await read(await leagueRoute(getRequest(), params({ id: leagueId })))
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })
})

describe('a round of another league', () => {
  it('cannot be acted on through a league the caller does belong to', async () => {
    const mine = await openRoundOne()

    const other = await createLeague(harness.db, {
      name: 'Sunday Matinee',
      timeZone: 'Europe/London',
      inviteCode: 'XYZ789',
      commissionerId: stranger,
    })
    await joinLeague(harness.db, { leagueId: other.id, userId: grace })
    await joinLeague(harness.db, { leagueId: other.id, userId: alan })

    // The stranger commissions their own league, and reaches for mine.
    asUser(stranger)
    const { status } = await read(await cancelRoundRoute(getRequest(), params({ id: mine.id })))
    expect(status).toBe(404)
  })
})

/** Guards against a round row leaking a shape nobody meant to publish. */
describe('the serialised round', () => {
  it('names only the fields this milestone means to expose', async () => {
    // An allowlist, so adding a field is a deliberate act with a diff attached. M5
    // added four, and the one to look at twice is `mySubmission` -- the CALLER's own
    // pick, never anybody else's. `submissionCount` and `activeMembers` are counts,
    // which name nobody. M6 added `lineup`, which is null at this phase and is the
    // one field that can ever carry another member's name -- only once the round has
    // finalised, which `tests/api/watches.test.ts` asserts on the raw JSON from both
    // sides. M7 added `ballot`, which carries the CALLER's own ranking and two counts,
    // and is null at this phase. There is still no `userId` anywhere in this shape,
    // and SPEC.md § Visibility rule 2 says there must not be until the round
    // finalises.
    const round = await openRoundOne()
    asUser(grace)

    const { body } = await read(await roundRoute(getRequest(), params({ id: round.id })))
    expect(Object.keys((body as { round: RoundRow }).round).sort()).toEqual([
      'activeMembers',
      'ballot',
      'expiresAt',
      'extensionIndex',
      'id',
      'index',
      'lineup',
      'mySubmission',
      'opensAt',
      'phase',
      'prompt',
      'submissionClosesAt',
      'submissionCount',
      'submissionsClosedAt',
      'timeZone',
      'votingClosesAt',
      'votingOpensAt',
    ])
  })
})
