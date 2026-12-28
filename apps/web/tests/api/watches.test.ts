/**
 * The revealed lineup, and marking a film watched.
 *
 * The milestone's real verification is here, and PLAN.md M6 states it as a property
 * rather than a case: *no `user_id`, and nothing derived from one, appears in any
 * round response during `watching` or `voting` -- including in the raw JSON, not just
 * the typed shape.* Several tests below therefore assert on `raw`, the exact bytes the
 * route would put on the wire, because a field can only be absent from a typed shape
 * by the test's own say-so and must be absent from the string by the code's.
 *
 * The other half is asserted too. "Hidden until finalised" is only half a property: a
 * round whose status is `finalised` must reveal both the submitters and everybody's
 * reactions, or the rule would be satisfied by never showing anything at all.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asUser, atTime, getRequest, jsonRequest, params, read, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import { buildLineup } from '@/lib/api/watching'
import {
  appendRound,
  cacheFilm,
  createLeague,
  joinLeague,
  profiles,
  putSubmission,
  putWatch,
  startSeason,
  watches,
  type FilmInput,
} from '@movie-league/db'

import { GET as roundRoute } from '@/app/api/rounds/[id]/route'
import { PUT as watchRoute } from '@/app/api/rounds/[id]/watches/[sid]/route'
import { GET as providersRoute } from '@/app/api/rounds/[id]/films/[tmdbId]/providers/route'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundId: string

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'
const stranger = '00000000-0000-4000-8000-000000000009'

const names = new Map([
  [ada, 'Ada'],
  [grace, 'Grace'],
  [alan, 'Alan'],
])

const timeZone = 'America/New_York'
const start = new Date('2027-01-04T15:00:00Z')

/** After the third film lands, so the round has closed early and is `watching`. */
const whileWatching = new Date('2027-01-05T16:00:00Z')
const watchedAt = new Date('2027-01-08T02:00:00Z')

/** Past the voting deadline, which on an early close is 25 local days from the close. */
const afterVoting = new Date('2027-02-10T16:00:00Z')

const film = (overrides: Partial<FilmInput> & { tmdbId: number; title: string }): FilmInput => ({
  releaseYear: 1995,
  runtime: 170,
  overview: 'A fixture.',
  posterPath: '/poster.jpg',
  backdropPath: null,
  director: 'Michael Mann',
  leadActor: 'Al Pacino',
  topCast: ['Al Pacino', 'Robert De Niro'],
  collectionId: null,
  collectionName: null,
  trailerKey: 'I4Lro0bPgt8',
  ...overrides,
})

/**
 * Three films whose titles sort differently from the order they are submitted in.
 * Ada submits Heat first, Grace Collateral, Alan The Godfather -- so arrival order is
 * H, C, G and alphabetical order is C, G, H. Every ordering assertion below depends
 * on those two disagreeing.
 */
const heat = film({ tmdbId: 949, title: 'Heat' })
const collateral = film({
  tmdbId: 1598,
  title: 'Collateral',
  leadActor: 'Tom Cruise',
  topCast: ['Tom Cruise'],
})
const godfather = film({
  tmdbId: 238,
  title: 'The Godfather',
  director: 'Francis Ford Coppola',
  leadActor: 'Marlon Brando',
  topCast: ['Marlon Brando'],
})

interface LineupEntryView {
  submissionId: string
  film: { tmdbId: number; title: string }
  mine: boolean
  myReaction: string | null
  submittedBy: { userId: string; displayName: string } | null
  reactions: { userId: string; displayName: string; reaction: string }[] | null
}

interface RoundView {
  phase: string
  lineup: LineupEntryView[] | null
}

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  atTime(start)

  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: alan, displayName: 'Alan' },
    { id: stranger, displayName: 'Stranger' },
  ])

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone,
    inviteCode: 'ABC234',
    commissionerId: ada,
  })
  leagueId = league.id
  await joinLeague(harness.db, { leagueId, userId: grace })
  await joinLeague(harness.db, { leagueId, userId: alan })

  const started = await startSeason(harness.db, {
    leagueId,
    plannedRounds: 6,
    dropLowest: true,
    prompt: 'best heist movie',
    opensAt: start,
  })
  seasonId = started.season.id
  roundId = started.round.id
})

afterEach(async () => {
  await harness.close()
})

const pick = async (userId: string, movie: FilmInput, at: Date, round = roundId) => {
  await cacheFilm(harness.db, movie, at)
  return putSubmission(harness.db, { roundId: round, userId, tmdbId: movie.tmdbId, now: at })
}

/** Everybody picks, so the round closes early and the lineup is out. */
const fillTheRound = async () => {
  const mine = await pick(ada, heat, new Date('2027-01-05T12:00:00Z'))
  const hers = await pick(grace, collateral, new Date('2027-01-05T13:00:00Z'))
  const theirs = await pick(alan, godfather, new Date('2027-01-05T14:00:00Z'))
  atTime(whileWatching)
  return { heat: mine.id, collateral: hers.id, godfather: theirs.id }
}

/** The round as one member sees it, with the bytes it was sent as. */
const roundFor = async (userId: string, round = roundId) => {
  asUser(userId)
  const { status, body, raw } = await read(await roundRoute(getRequest(), params({ id: round })))
  return { status, round: (body as { round: RoundView }).round, raw }
}

const markWatched = async (
  userId: string,
  submissionId: string,
  reaction: unknown,
  round = roundId,
) => {
  asUser(userId)
  return read(
    await watchRoute(jsonRequest({ reaction }, 'PUT'), params({ id: round, sid: submissionId })),
  )
}

/**
 * Finalise a round the only way M6 can: by writing the status directly.
 *
 * M8 owns the function that does this for real, with `round_results`. The reveal is
 * keyed on the status, so the half of SPEC.md rule 2 that says "until finalised" can
 * be tested now rather than waiting for the milestone that writes the column -- and a
 * rule nobody has watched turn OFF is a rule nobody has really tested.
 */
const finalise = async () => {
  // Raw SQL rather than Drizzle, because `apps/web` deliberately has no dependency on
  // `drizzle-orm` at all -- `tests/client-boundary.test.ts` is built around the app
  // never reaching the query builder directly, and a test import would be the first
  // crack in it.
  await harness.client.query(`UPDATE rounds SET status = 'finalised' WHERE id = $1`, [roundId])
}

// --- who may see the lineup at all -------------------------------------------------

describe('while the round is still taking films', () => {
  it('sends no lineup, even to a member who has submitted', async () => {
    await pick(ada, heat, new Date('2027-01-05T12:00:00Z'))
    await pick(grace, collateral, new Date('2027-01-05T13:00:00Z'))

    const { round, raw } = await roundFor(ada)
    expect(round.phase).toBe('submitting')
    expect(round.lineup).toBeNull()

    // Not merely "no user ids": no other member's FILM either. Two films are in the
    // round and the only title in the response is the caller's own.
    expect(raw).toContain('Heat')
    expect(raw).not.toContain('Collateral')
  })

  it('refuses a watch, because there is nothing revealed to watch', async () => {
    const mine = await pick(ada, heat, new Date('2027-01-05T12:00:00Z'))
    const { status, body } = await markWatched(grace, mine.id, 'got ahead of myself')

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_not_watchable' })
    expect(await harness.db.select().from(watches)).toEqual([])
  })
})

describe('once submissions close', () => {
  it('reveals every film, and nothing about who picked them', async () => {
    await fillTheRound()
    const { round } = await roundFor(ada)

    expect(round.phase).toBe('watching')
    expect(round.lineup?.map((entry) => entry.film.title)).toEqual([
      'Collateral',
      'Heat',
      'The Godfather',
    ])
    expect(round.lineup?.every((entry) => entry.submittedBy === null)).toBe(true)
    expect(round.lineup?.every((entry) => entry.reactions === null)).toBe(true)
  })

  it('serves them alphabetically, not in the order they arrived', async () => {
    // The ordering IS part of SPEC.md rule 2 -- "nor an ordering that leaks it". The
    // league page has been publishing "2 of 3 films in" all week, so a member who
    // watched it knows the arrival order; served in that order, the lineup would hand
    // them the whole mapping. Heat arrived first and is served second.
    await fillTheRound()
    const { round } = await roundFor(grace)

    expect(round.lineup?.map((entry) => entry.film.title)).toEqual([
      'Collateral',
      'Heat',
      'The Godfather',
    ])
  })

  it('tells each member which one is theirs, and nobody else', async () => {
    await fillTheRound()

    const forAda = await roundFor(ada)
    expect(forAda.round.lineup?.filter((entry) => entry.mine).map((e) => e.film.title)).toEqual([
      'Heat',
    ])

    const forAlan = await roundFor(alan)
    expect(forAlan.round.lineup?.filter((entry) => entry.mine).map((e) => e.film.title)).toEqual([
      'The Godfather',
    ])
  })
})

// --- the property PLAN.md M6 asks for, on the raw bytes ----------------------------

describe('the raw JSON of every round response', () => {
  it('carries no member id and no member name while watching', async () => {
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'the diner scene alone')
    await markWatched(alan, ids.heat, 'too long by half')

    for (const viewer of [ada, grace, alan]) {
      const { raw } = await roundFor(viewer)

      // Every other member's id, and every member's display name. The caller's own id
      // is included deliberately: nothing in a round response needs it either, and a
      // response that carries it is one join away from carrying everyone's.
      for (const [userId, displayName] of names) {
        expect(raw, `${userId} must not appear for ${viewer}`).not.toContain(userId)
        expect(raw, `${displayName} must not appear for ${viewer}`).not.toContain(displayName)
      }
    }
  })

  it("carries no other member's reaction while watching", async () => {
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'the diner scene alone')

    // Grace sees her own line, because she wrote it.
    expect((await roundFor(grace)).raw).toContain('the diner scene alone')

    // Ada, whose film it is, does not -- SPEC.md rule 3. This is the one that would
    // bite hardest: a submitter reading the league's verdict on their own film before
    // voting is exactly the signal rule 2 exists to withhold.
    expect((await roundFor(ada)).raw).not.toContain('the diner scene alone')
    expect((await roundFor(alan)).raw).not.toContain('the diner scene alone')
  })

  it('still carries neither once voting has opened', async () => {
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'the diner scene alone')

    // 21 local days past the early close, which is when voting opens on this round.
    atTime(new Date('2027-01-27T16:00:00Z'))
    const { round, raw } = await roundFor(ada)

    expect(round.phase).toBe('voting')
    expect(raw).not.toContain('the diner scene alone')
    expect(raw).not.toContain(grace)
    expect(raw).not.toContain('Grace')
  })

  it('redacts the window between the voting deadline and the write', async () => {
    // `awaiting_finalisation` is that window, and through M7 this test observed it
    // over the route. It no longer can: M8 made every read of a closed round finalise
    // it first -- SPEC.md § "Finalisation is lazy and idempotent" -- so the request
    // that would show a member this phase is the request that ends it. The window is
    // still real in the database, between a ballot committing and the next request.
    //
    // So the redaction is asserted against the builder that owns it, with the phase
    // handed in. That is strictly more than the old version proved: it pins the rule
    // for a phase no route can now produce, which is exactly the kind of rule that
    // rots.
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'the diner scene alone')

    const lineup = await buildLineup(harness.db, roundId, 'awaiting_finalisation', ada)

    expect(lineup?.every((entry) => entry.submittedBy === null)).toBe(true)
    expect(lineup?.every((entry) => entry.reactions === null)).toBe(true)
    expect(JSON.stringify(lineup)).not.toContain('the diner scene alone')
    expect(JSON.stringify(lineup)).not.toContain('Grace')
    expect(lineup?.find((entry) => entry.submissionId === ids.heat)).toBeDefined()
  })

  it('finalises the round instead of showing anyone that window', async () => {
    // The other half of the same change, and the behaviour SPEC.md § Results asks for
    // in its first two lines: "Voting closes. The round finalises."
    await fillTheRound()

    atTime(afterVoting)
    const { round } = await roundFor(ada)

    expect(round.phase).toBe('finalised')
  })
})

describe('once the round finalises', () => {
  it("reveals who picked what, and everybody's reactions", async () => {
    // The other half of the property. A rule that only ever hides is satisfied by an
    // endpoint that returns nothing at all; this is what makes the hiding mean
    // something.
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'the diner scene alone')
    // An evening later, so the two reactions are ordered by when each member saw the
    // film rather than by the tiebreak two rows written in the same instant fall to.
    atTime(watchedAt)
    await markWatched(alan, ids.heat, 'too long by half')
    atTime(afterVoting)
    await finalise()

    const { round, raw } = await roundFor(ada)
    expect(round.phase).toBe('finalised')

    const heatEntry = round.lineup?.find((entry) => entry.film.title === 'Heat')
    expect(heatEntry?.submittedBy).toEqual({ userId: ada, displayName: 'Ada' })
    expect(heatEntry?.reactions?.map((said) => [said.displayName, said.reaction])).toEqual([
      ['Grace', 'the diner scene alone'],
      ['Alan', 'too long by half'],
    ])
    expect(raw).toContain('the diner scene alone')
  })

  it('keeps the same order it had while hidden', async () => {
    await fillTheRound()
    atTime(afterVoting)
    await finalise()

    const { round } = await roundFor(grace)
    expect(round.lineup?.map((entry) => entry.film.title)).toEqual([
      'Collateral',
      'Heat',
      'The Godfather',
    ])
  })

  it('no longer takes a reaction', async () => {
    // SPEC.md § Watch step 4: editable until voting CLOSES, which is earlier than
    // finalisation. A line edited after the last ballot is in would rewrite what
    // results night says about a vote nobody can change.
    const ids = await fillTheRound()
    atTime(afterVoting)
    await finalise()

    const { status, body } = await markWatched(grace, ids.heat, 'changed my mind')
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_not_watchable' })
  })
})

// --- marking a film watched ---------------------------------------------------------

describe('marking a film watched', () => {
  it('records the reaction and shows it back to its author', async () => {
    const ids = await fillTheRound()

    const { status, body } = await markWatched(grace, ids.heat, '  the diner scene alone  ')
    expect(status).toBe(200)

    const round = (body as { round: RoundView }).round
    const heatEntry = round.lineup?.find((entry) => entry.film.title === 'Heat')
    expect(heatEntry?.myReaction).toBe('the diner scene alone')
  })

  it('is editable while voting is open', async () => {
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'the dinner scene alone')

    atTime(new Date('2027-01-27T16:00:00Z'))
    const { status, body } = await markWatched(grace, ids.heat, 'the diner scene alone')
    expect(status).toBe(200)
    expect((body as { round: RoundView }).round.phase).toBe('voting')

    const stored = await harness.db.select().from(watches)
    expect(stored).toHaveLength(1)
    expect(stored[0]?.reaction).toBe('the diner scene alone')
  })

  it('refuses a blank line, which is how "I have not seen it" is said', async () => {
    const ids = await fillTheRound()

    for (const blank of ['', '   ', '\n\t']) {
      const { status, body } = await markWatched(grace, ids.heat, blank)
      expect(status).toBe(400)
      expect(body).toMatchObject({ message: expect.stringContaining('blank') })
    }

    expect(await harness.db.select().from(watches)).toEqual([])
  })

  it('refuses a reaction that is not a string at all', async () => {
    const ids = await fillTheRound()
    const { status } = await markWatched(grace, ids.heat, 42)
    expect(status).toBe(400)
  })

  it('refuses a member reacting to their own film', async () => {
    // Not in SPEC.md in as many words, but `votes` already CHECKs the same thing --
    // you cannot rank your own film -- and a reaction to your own pick would read on
    // results night as talking to yourself.
    const ids = await fillTheRound()

    const { status, body } = await markWatched(ada, ids.heat, 'I liked my own taste')
    expect(status).toBe(403)
    expect(body).toMatchObject({ message: expect.stringContaining('picked this film') })
    expect(await harness.db.select().from(watches)).toEqual([])
  })

  it('refuses a film from another round, and says nothing about it', async () => {
    // A submission id is the key the hidden lineup is addressed by, so "that is not
    // in this round" and "that does not exist" have to be the same answer.
    await fillTheRound()
    const two = await appendRound(harness.db, seasonId, { prompt: 'one room', now: start })
    const elsewhere = await pick(grace, film({ tmdbId: 7968, title: 'Ronin' }), start, two.id)

    const { status, body } = await markWatched(ada, elsewhere.id, 'wrong round')
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('refuses an id that is not a uuid', async () => {
    await fillTheRound()
    const { status } = await markWatched(ada, 'not-a-uuid', 'nope')
    expect(status).toBe(404)
  })
})

describe('who may mark a film watched', () => {
  it('nobody without a session', async () => {
    const ids = await fillTheRound()
    asUser(null)

    const { status } = await read(
      await watchRoute(
        jsonRequest({ reaction: 'loved it' }, 'PUT'),
        params({ id: roundId, sid: ids.heat }),
      ),
    )
    expect(status).toBe(401)
  })

  it('and no non-member, who is told the round does not exist', async () => {
    const ids = await fillTheRound()
    const { status, body } = await markWatched(stranger, ids.heat, 'loved it')

    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
    expect(await harness.db.select().from(watches)).toEqual([])
  })
})

// --- where to watch -----------------------------------------------------------------

describe('where to watch', () => {
  const providersPayload = {
    id: 949,
    results: {
      GB: {
        link: 'https://www.themoviedb.org/movie/949/watch?locale=GB',
        flatrate: [{ provider_name: 'Netflix', display_priority: 2 }],
        rent: [{ provider_name: 'Apple TV', display_priority: 1 }],
      },
    },
  }

  const askProviders = async (userId: string, tmdbId: string, query = '?region=GB') => {
    asUser(userId)
    return read(
      await providersRoute(
        getRequest(`http://localhost/api/rounds/${roundId}/films/${tmdbId}/providers${query}`),
        params({ id: roundId, tmdbId }),
      ),
    )
  }

  const stubTmdb = (payload: unknown, status = 200) => {
    const calls: string[] = []
    state.db = harness.db
    globalThis.fetch = ((input: string | URL | Request) => {
      calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      return Promise.resolve(
        status === 200 ? Response.json(payload) : new Response('nope', { status }),
      )
    }) as typeof fetch
    return calls
  }

  it('answers for a film in the revealed lineup', async () => {
    await fillTheRound()
    const calls = stubTmdb(providersPayload)

    const { status, body } = await askProviders(grace, '949')
    expect(status).toBe(200)
    expect(body).toMatchObject({
      providers: { region: 'GB', stream: ['Netflix'], rent: ['Apple TV'], buy: [] },
    })
    expect(calls[0]).toContain('/movie/949/watch/providers')
  })

  it('never reaches TMDB for a film that is not in this round', async () => {
    // Membership and the lineup are both checked before the proxy is spent, the same
    // discipline as search -- SPEC.md § Visibility rule 7.
    await fillTheRound()
    const calls = stubTmdb(providersPayload)

    const { status } = await askProviders(grace, '11')
    expect(status).toBe(404)
    expect(calls).toEqual([])
  })

  it('never reaches TMDB while the lineup is still hidden', async () => {
    await pick(ada, heat, new Date('2027-01-05T12:00:00Z'))
    const calls = stubTmdb(providersPayload)

    const { status, body } = await askProviders(ada, '949')
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_not_watchable' })
    expect(calls).toEqual([])
  })

  it('never reaches TMDB for a non-member', async () => {
    await fillTheRound()
    const calls = stubTmdb(providersPayload)

    expect((await askProviders(stranger, '949')).status).toBe(404)
    expect(calls).toEqual([])
  })

  it('refuses a region that is not a country code', async () => {
    await fillTheRound()
    const calls = stubTmdb(providersPayload)

    const { status, body } = await askProviders(grace, '949', '?region=GBR')
    expect(status).toBe(400)
    expect(body).toMatchObject({ error: 'bad_region' })
    expect(calls).toEqual([])
  })

  it('answers null when TMDB lists nothing where the member is', async () => {
    await fillTheRound()
    stubTmdb({ id: 949, results: {} })

    const { status, body } = await askProviders(grace, '949')
    expect(status).toBe(200)
    expect(body).toEqual({ providers: null })
  })

  it('answers 503 when TMDB will not answer', async () => {
    // The same status search and submission give for the same failure, so a client
    // does not have to know which route it called.
    await fillTheRound()
    stubTmdb(null, 503)

    expect((await askProviders(grace, '949')).status).toBe(503)
  })

  it('never carries the TMDB token in anything it sends', async () => {
    await fillTheRound()
    stubTmdb(providersPayload)

    const { raw } = await askProviders(grace, '949')
    expect(raw).not.toContain('test-tmdb-token')
  })
})

describe('a watch that is already recorded', () => {
  it('survives being written twice without duplicating', async () => {
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'loved it')
    await markWatched(grace, ids.heat, 'loved it')

    expect(await harness.db.select().from(watches)).toHaveLength(1)
  })

  it("does not become somebody else's when they write their own", async () => {
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'the diner scene alone')
    await markWatched(alan, ids.heat, 'too long by half')

    const forGrace = await roundFor(grace)
    const forAlan = await roundFor(alan)
    const heatOf = (view: Awaited<ReturnType<typeof roundFor>>) =>
      view.round.lineup?.find((entry) => entry.film.title === 'Heat')?.myReaction

    expect(heatOf(forGrace)).toBe('the diner scene alone')
    expect(heatOf(forAlan)).toBe('too long by half')
  })

  it('is written by putWatch with the instant the route read, not the wall clock', async () => {
    // Every write in this app takes `now` as a parameter, so a fake clock reaches it.
    const ids = await fillTheRound()
    await markWatched(grace, ids.heat, 'loved it')

    const [stored] = await harness.db.select().from(watches)
    expect(stored?.createdAt.toISOString()).toBe(whileWatching.toISOString())

    // And the direct write a scheduler would use takes one too.
    await putWatch(harness.db, {
      roundId,
      userId: alan,
      submissionId: ids.heat,
      reaction: 'fine',
      now: watchedAt,
    })
    const rows = await harness.db.select().from(watches)
    expect(rows.find((row) => row.userId === alan)?.createdAt.toISOString()).toBe(
      watchedAt.toISOString(),
    )
  })
})
