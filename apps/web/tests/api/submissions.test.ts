/**
 * Searching TMDB through our own server, and picking a film.
 *
 * TMDB itself is the only thing stubbed, at `fetch`, so the client that builds the URL
 * and maps the payload is the real one -- the token never leaving the server is a
 * property of that code, and a mocked module would test the mock instead.
 *
 * Two SPEC.md rules get asserted on the **raw JSON** rather than the typed shape:
 * no other member's identity may appear while a round is live (§ Visibility rule 2),
 * and the TMDB token may never appear in anything we send (§ rule 7).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asUser, atTime, getRequest, jsonRequest, params, read, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import {
  appendRound,
  cacheFilm,
  createLeague,
  getFilm,
  joinLeague,
  profiles,
  putSubmission,
  startSeason,
} from '@movie-league/db'

import { GET as searchRoute } from '@/app/api/rounds/[id]/search/route'
import { DELETE as withdrawRoute, PUT as submitRoute } from '@/app/api/rounds/[id]/submission/route'
import { GET as roundRoute } from '@/app/api/rounds/[id]/route'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundId: string

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'
const katherine = '00000000-0000-4000-8000-000000000004'
const stranger = '00000000-0000-4000-8000-000000000009'

const timeZone = 'America/New_York'
const start = new Date('2027-01-04T15:00:00Z')

/** The value `tests/support/setup.ts` puts in the environment. */
const token = 'test-tmdb-token'

// --- TMDB, as a stub over fetch ------------------------------------------------

interface TmdbMovie {
  id: number
  title: string
  release_date: string
  overview: string
  poster_path: string | null
  backdrop_path?: string | null
  runtime?: number | null
  belongs_to_collection?: { id: number; name: string } | null
  credits?: { cast: { name: string }[]; crew: { job: string; name: string }[] }
  videos?: { results: { site: string; type: string; key: string; official: boolean }[] }
}

const movie = (overrides: Partial<TmdbMovie> & { id: number; title: string }): TmdbMovie => ({
  release_date: '1995-12-15',
  overview: 'Thieves, and the men who chase them.',
  poster_path: '/poster.jpg',
  backdrop_path: '/backdrop.jpg',
  runtime: 170,
  belongs_to_collection: null,
  credits: { cast: [{ name: 'Al Pacino' }], crew: [{ job: 'Director', name: 'Michael Mann' }] },
  videos: { results: [{ site: 'YouTube', type: 'Trailer', key: 'I4Lro0bPgt8', official: true }] },
  ...overrides,
})

const heat = movie({ id: 949, title: 'Heat' })
const collateral = movie({
  id: 1598,
  title: 'Collateral',
  credits: { cast: [{ name: 'Tom Cruise' }], crew: [{ job: 'Director', name: 'Michael Mann' }] },
})
const godfather = movie({
  id: 238,
  title: 'The Godfather',
  release_date: '1972-03-14',
  credits: {
    cast: [{ name: 'Marlon Brando' }],
    crew: [{ job: 'Director', name: 'Francis Ford Coppola' }],
  },
  belongs_to_collection: { id: 230, name: 'The Godfather Collection' },
})
const ronin = movie({
  id: 7968,
  title: 'Ronin',
  release_date: '1998-09-25',
  credits: {
    cast: [{ name: 'Robert De Niro' }],
    crew: [{ job: 'Director', name: 'John Frankenheimer' }],
  },
})

const catalogue = new Map<number, TmdbMovie>(
  [heat, collateral, godfather, ronin].map((film) => [film.id, film]),
)

/** Every request TMDB was asked to serve, so a test can assert on the headers. */
let tmdbCalls: { url: string; authorization: string | null }[] = []
let tmdbDown = false

const stubTmdb = () => {
  tmdbCalls = []
  tmdbDown = false

  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const headers = new Headers(init?.headers)
    tmdbCalls.push({ url, authorization: headers.get('authorization') })

    if (tmdbDown) return Promise.resolve(new Response('upstream', { status: 503 }))

    const search = /\/search\/movie\?/u.test(url)
    if (search) {
      const query = (new URL(url).searchParams.get('query') ?? '').toLowerCase()
      const results = [...catalogue.values()].filter((film) =>
        film.title.toLowerCase().includes(query),
      )
      return Promise.resolve(Response.json({ page: 1, results, total_results: results.length }))
    }

    const detail = /\/movie\/(\d+)/u.exec(url)
    const film = detail ? catalogue.get(Number(detail[1])) : undefined
    if (!film) return Promise.resolve(new Response('Not Found', { status: 404 }))
    return Promise.resolve(Response.json(film))
  })
}

// --- fixtures -------------------------------------------------------------------

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  atTime(start)
  stubTmdb()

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
  vi.unstubAllGlobals()
  // `tests/support/setup.ts` sets this once, at module load, so a test that deletes it
  // to prove the missing-key path would take every later file down with it.
  process.env.TMDB_READ_ACCESS_TOKEN = token
  await harness.close()
})

const search = async (query: string, round = roundId) =>
  read(
    await searchRoute(
      getRequest(`http://localhost/api/rounds/${round}/search?q=${encodeURIComponent(query)}`),
      params({ id: round }),
    ),
  )

const submit = async (body: Record<string, unknown>, round = roundId) =>
  read(await submitRoute(jsonRequest(body, 'PUT'), params({ id: round })))

const withdraw = async (round = roundId) =>
  read(await withdrawRoute(getRequest(), params({ id: round })))

const roundView = async (round = roundId) =>
  read(await roundRoute(getRequest(), params({ id: round })))

/** Put a film in the round under somebody else's name, without going through TMDB. */
const otherMemberPicks = async (userId: string, film: TmdbMovie, at: Date) => {
  await cacheFilm(
    harness.db,
    {
      tmdbId: film.id,
      title: film.title,
      releaseYear: Number(film.release_date.slice(0, 4)),
      runtime: film.runtime ?? null,
      overview: film.overview,
      posterPath: film.poster_path,
      backdropPath: film.backdrop_path ?? null,
      director: film.credits?.crew.find((member) => member.job === 'Director')?.name ?? null,
      leadActor: film.credits?.cast[0]?.name ?? null,
      topCast: film.credits?.cast.map((member) => member.name) ?? [],
      collectionId: film.belongs_to_collection?.id ?? null,
      collectionName: film.belongs_to_collection?.name ?? null,
      trailerKey: film.videos?.results[0]?.key ?? null,
    },
    at,
  )
  await putSubmission(harness.db, { roundId, userId, tmdbId: film.id, now: at })
}

/**
 * Both other members pick, and the clock moves to just after they did -- so the round
 * is waiting on exactly one person and the next submission closes it.
 */
const everyoneElsePicks = async () => {
  await otherMemberPicks(grace, godfather, new Date('2027-01-05T12:00:00Z'))
  await otherMemberPicks(alan, ronin, new Date('2027-01-05T13:00:00Z'))
  atTime(new Date('2027-01-05T14:00:00Z'))
}

/**
 * A second round, and the clock moved to the day it opens.
 *
 * Rounds are chained, so round 2 is planned from round 1's voting close and is
 * `scheduled` until then. The already-played rules are what these tests are about, and
 * they only apply to a round that is taking films.
 */
const secondRound = async (): Promise<string> => {
  const two = await appendRound(harness.db, seasonId, {
    prompt: 'best film set in one room',
    now: start,
  })
  atTime(new Date(two.opensAt.getTime() + 3_600_000))
  return two.id
}

// --- who may call these at all -----------------------------------------------------

describe('a caller with no session', () => {
  it('gets 401 from all three routes, and never reaches TMDB', async () => {
    // 401 rather than 404: SPEC.md § Visibility rule 1 hides a league from people who
    // are not in it, and saying "not found" to somebody who has not said who they are
    // would answer a question they did not ask.
    asUser(null)

    expect((await search('heat')).status).toBe(401)
    expect((await submit({ tmdbId: 949 })).status).toBe(401)
    expect((await withdraw()).status).toBe(401)
    expect(tmdbCalls).toEqual([])
  })
})

// --- the search proxy ------------------------------------------------------------

describe('GET /api/rounds/:id/search', () => {
  it('tells a non-member nothing', async () => {
    asUser(stranger)
    const { status, body } = await search('heat')

    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('does not call TMDB at all for a non-member', async () => {
    // The proxy is also a budget: an outsider with a round id must not be able to
    // spend our rate limit, let alone reach the upstream.
    asUser(stranger)
    await search('heat')

    expect(tmdbCalls).toEqual([])
  })

  it('returns films for a member', async () => {
    asUser(ada)
    const { status, body } = await search('heat')

    expect(status).toBe(200)
    expect(body).toMatchObject({
      results: [{ tmdbId: 949, title: 'Heat', releaseYear: 1995 }],
    })
  })

  it('sends the token to TMDB as a bearer, and never anywhere else', async () => {
    asUser(ada)
    const { raw } = await search('heat')

    expect(tmdbCalls[0]?.authorization).toBe(`Bearer ${token}`)
    expect(tmdbCalls[0]?.url).toContain('api.themoviedb.org')
    expect(raw).not.toContain(token)
  })

  it('rejects a blank query rather than asking TMDB for everything', async () => {
    asUser(ada)
    expect((await search('')).status).toBe(400)
    expect((await search('   ')).status).toBe(400)
    expect(tmdbCalls).toEqual([])
  })

  it('says so clearly when TMDB sends something that is not JSON', async () => {
    // A proxy in front of an upstream having a bad day. An unhandled parse error here
    // would be a 500 and a stack trace; the member needs the same sentence as a 503.
    asUser(ada)
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('<html>maintenance</html>', { status: 200 })),
    )

    const { status, body } = await search('heat')
    expect(status).toBe(503)
    expect(body).toMatchObject({ error: 'unavailable' })
  })

  it('says so clearly when TMDB is down', async () => {
    // SPEC.md § Edge cases: "TMDB is down | Search returns a clear error; cached
    // film data continues to serve."
    asUser(ada)
    tmdbDown = true

    const { status, body } = await search('heat')
    expect(status).toBe(503)
    expect(body).toMatchObject({ error: 'unavailable' })
  })

  it('does not call a missing API key an outage', async () => {
    // The beta bug, and the reason it cost an evening. `tmdbReadAccessToken` was read
    // INSIDE the try wrapping `fetch`, so a server with no key threw where the catch
    // could reach it, got rewrapped as "TMDB could not be reached", and reached the
    // member as 503 "try again in a minute". It is not an outage: nobody is coming to
    // fix TMDB, because TMDB is fine. Retrying is the one thing that cannot work.
    //
    // 500 is the honest answer -- this server is misconfigured -- and the route
    // rethrows a non-`TmdbError` rather than catching it, so Next logs the cause.
    asUser(ada)
    delete process.env.TMDB_READ_ACCESS_TOKEN

    await expect(search('heat')).rejects.toThrow(/TMDB_READ_ACCESS_TOKEN/u)
    // And it never reached the network, so this was never TMDB's to answer.
    expect(tmdbCalls).toEqual([])
  })

  it('marks a film the league has already played', async () => {
    const two = await secondRound()
    await otherMemberPicks(ada, heat, new Date('2027-01-05T12:00:00Z'))

    asUser(grace)
    const { body } = await search('heat', two)
    expect(body).toMatchObject({ results: [{ tmdbId: 949, alreadyPlayed: true }] })
  })

  it('does not mark films already picked in THIS round', async () => {
    // SPEC.md § Visibility rule 2 hides the lineup until submissions close. A flag
    // here would let any member probe TMDB until they had reconstructed it, which
    // is the whole attack the rule exists to prevent. The duplicate is refused at
    // submit time instead -- one film at a time, which SPEC.md requires anyway.
    await otherMemberPicks(grace, heat, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    const { body, raw } = await search('heat')
    expect(body).toMatchObject({ results: [{ tmdbId: 949, alreadyPlayed: false }] })
    expect(raw).not.toContain(grace)
  })

  it('is refused once the round is no longer taking films', async () => {
    await everyoneElsePicks()
    await otherMemberPicks(ada, collateral, new Date('2027-01-05T14:00:00Z'))
    atTime(new Date('2027-01-05T14:00:00Z'))

    asUser(ada)
    const { status, body } = await search('heat')
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_not_open' })
  })
})

// --- picking a film ---------------------------------------------------------------

describe('PUT /api/rounds/:id/submission', () => {
  it('tells a non-member nothing', async () => {
    asUser(stranger)
    const { status, body } = await submit({ tmdbId: 949 })

    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('records a pick, caching the film on the way through', async () => {
    asUser(ada)
    const { status, body } = await submit({ tmdbId: 949 })

    expect(status).toBe(200)
    expect(body).toMatchObject({
      submission: {
        tmdbId: 949,
        film: { title: 'Heat', director: 'Michael Mann', leadActor: 'Al Pacino' },
      },
      overlaps: [],
    })
  })

  it('asks TMDB once and serves the cache afterwards', async () => {
    asUser(ada)
    await submit({ tmdbId: 949 })
    const afterFirst = tmdbCalls.length

    asUser(grace)
    await submit({ tmdbId: 1598, acknowledgeOverlap: true })
    asUser(ada)
    await submit({ tmdbId: 949 })

    // The second pick of the same film is served from `films`, not from TMDB.
    expect(tmdbCalls.length).toBe(afterFirst + 1)
  })

  it('lets a member change their pick while the round is still open', async () => {
    asUser(ada)
    await submit({ tmdbId: 949 })
    const { status, body } = await submit({ tmdbId: 7968 })

    expect(status).toBe(200)
    expect(body).toMatchObject({ submission: { tmdbId: 7968 } })
  })

  it('refuses a film another member already picked, and names it', async () => {
    await otherMemberPicks(grace, heat, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    const { status, body, raw } = await submit({ tmdbId: 949 })

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'duplicate_in_round' })
    expect(body).toMatchObject({ message: expect.stringContaining('Heat') })
    // Which film, never whose.
    expect(raw).not.toContain(grace)
    expect(raw).not.toContain('Grace')
  })

  it('refuses a film the league played in an earlier round', async () => {
    await otherMemberPicks(ada, heat, new Date('2027-01-05T12:00:00Z'))
    const two = await secondRound()

    asUser(grace)
    const { status, body } = await submit({ tmdbId: 949 }, two)

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'already_played' })
  })

  it('warns about a shared director before writing anything', async () => {
    // SPEC.md § Submit step 3: a click-through, not a block. Nothing is written
    // until the member has seen it.
    await otherMemberPicks(grace, heat, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    const { status, body } = await submit({ tmdbId: 1598 })

    expect(status).toBe(409)
    expect(body).toMatchObject({
      error: 'overlap_warning',
      overlaps: [{ kind: 'director', value: 'Michael Mann' }],
    })
    expect((await roundView()).body).toMatchObject({ round: { submissionCount: 1 } })
  })

  it('names the overlap without naming the film or the member', async () => {
    await otherMemberPicks(grace, heat, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    const { raw } = await submit({ tmdbId: 1598 })

    expect(raw).toContain('Michael Mann')
    expect(raw).not.toContain('Heat')
    expect(raw).not.toContain(grace)
  })

  it('accepts the same pick once the member has clicked through', async () => {
    await otherMemberPicks(grace, heat, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    const { status, body } = await submit({ tmdbId: 1598, acknowledgeOverlap: true })

    expect(status).toBe(200)
    expect(body).toMatchObject({
      submission: { tmdbId: 1598 },
      overlaps: [{ kind: 'director', value: 'Michael Mann' }],
    })
  })

  it('does not let an acknowledgement buy past a real block', async () => {
    await otherMemberPicks(grace, heat, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    expect((await submit({ tmdbId: 949, acknowledgeOverlap: true })).status).toBe(409)
  })

  it('stores the film TMDB actually returned, not the id that was asked for', async () => {
    // TMDB redirects a merged id to its canonical record, which comes back under a
    // DIFFERENT `id`. The row that gets cached is that one, so writing the requested
    // id instead violates the foreign key and 500s -- on a film whose only crime was
    // having been merged. Found by the M5 pre-review.
    asUser(ada)
    vi.stubGlobal('fetch', (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (/\/movie\/4242/u.test(url)) return Promise.resolve(Response.json(heat))
      return Promise.resolve(new Response('Not Found', { status: 404 }))
    })

    const { status, body } = await submit({ tmdbId: 4242 })
    expect(status).toBe(200)
    expect(body).toMatchObject({ submission: { tmdbId: 949, film: { title: 'Heat' } } })
  })

  it('answers 503, not 409, when TMDB will not serve the detail', async () => {
    // The same status the search route gives for the same failure. A client branching
    // on it should not have to know which of our routes it happened to call. This is
    // a cache MISS: there is no film to fall back to.
    asUser(ada)
    tmdbDown = true

    const { status, body } = await submit({ tmdbId: 949 })
    expect(status).toBe(503)
    expect(body).toMatchObject({ error: 'unavailable' })
  })
})

describe('the film cache, when the film is already in it', () => {
  /** Put Heat in the cache at a given instant, with a cast of one. */
  const cacheHeatAt = async (at: Date) => {
    await cacheFilm(
      harness.db,
      {
        tmdbId: 949,
        title: 'Heat',
        releaseYear: 1995,
        runtime: 170,
        overview: 'From before top_cast existed.',
        posterPath: null,
        backdropPath: null,
        director: 'Michael Mann',
        leadActor: 'Al Pacino',
        topCast: ['Al Pacino'],
        collectionId: null,
        collectionName: null,
        trailerKey: null,
      },
      at,
    )
  }

  /** Only the calls that fetch a film's detail, not the searches. */
  const detailCalls = () => tmdbCalls.filter((call) => /\/movie\/\d+\?/u.test(call.url))

  it('does not ask TMDB again while the cache is fresh', async () => {
    await cacheHeatAt(new Date(start.getTime() - 86_400_000))
    asUser(ada)

    expect((await submit({ tmdbId: 949 })).status).toBe(200)
    expect(detailCalls()).toEqual([])
  })

  it('refetches a film cached longer ago than the window, and updates it', async () => {
    // Without this the cache is write-once: a film is fetched on its first pick and
    // never again, `cached_at` never moves, and a row written before `top_cast`
    // existed carries its single backfilled name forever. M6's backfill is only
    // temporary because of this path.
    await cacheHeatAt(new Date('2026-11-01T15:00:00Z'))
    asUser(ada)

    const { status } = await submit({ tmdbId: 949 })
    expect(status).toBe(200)
    expect(detailCalls()).toHaveLength(1)

    const refreshed = await getFilm(harness.db, 949)
    expect(refreshed?.topCast).toEqual(['Al Pacino'])
    expect(refreshed?.trailerKey).toBe('I4Lro0bPgt8')
    expect(refreshed?.cachedAt.toISOString()).toBe(start.toISOString())
  })

  it('serves the cached row when the refresh fails, rather than refusing the pick', async () => {
    // SPEC.md § Edge cases: "TMDB is down | ... cached film data continues to serve."
    // The member picking a film we already hold is not the member who has to care
    // that TMDB is down.
    await cacheHeatAt(new Date('2026-11-01T15:00:00Z'))
    asUser(ada)
    tmdbDown = true

    const { status, body } = await submit({ tmdbId: 949 })
    expect(status).toBe(200)
    expect(body).toMatchObject({ submission: { tmdbId: 949, film: { title: 'Heat' } } })

    // And the stale row is still the stale row -- a failed refresh writes nothing.
    const kept = await getFilm(harness.db, 949)
    expect(kept?.cachedAt.toISOString()).toBe(new Date('2026-11-01T15:00:00Z').toISOString())
  })

  it('serves the cached row when TMDB has forgotten the film', async () => {
    // A merged or deleted TMDB record. The league has watched this film; a 404 from
    // TMDB is not a reason to stop them picking it.
    await cacheHeatAt(new Date('2026-11-01T15:00:00Z'))
    asUser(ada)
    catalogue.delete(949)

    expect((await submit({ tmdbId: 949 })).status).toBe(200)
    catalogue.set(949, heat)
  })

  it('refuses a film TMDB has never heard of', async () => {
    asUser(ada)
    const { status, body } = await submit({ tmdbId: 11111111 })

    expect(status).toBe(400)
    expect(body).toMatchObject({ error: 'unknown_film' })
  })

  it('refuses a body that is not a film id', async () => {
    asUser(ada)
    expect((await submit({})).status).toBe(400)
    expect((await submit({ tmdbId: 'heat' })).status).toBe(400)
    expect((await submit({ tmdbId: -1 })).status).toBe(400)
    expect((await submit({ tmdbId: 1.5 })).status).toBe(400)
  })

  it('refuses a pick once the lineup has been revealed', async () => {
    // SPEC.md § Edge cases: "A member wants to change their pick, but everyone else
    // has submitted | Not possible -- the lineup is already revealed."
    await everyoneElsePicks()
    await otherMemberPicks(ada, heat, new Date('2027-01-05T14:00:00Z'))
    atTime(new Date('2027-01-05T14:00:00Z'))

    asUser(ada)
    const { status, body } = await submit({ tmdbId: 1598 })

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_not_open' })
  })

  it('never returns another member of the round', async () => {
    await otherMemberPicks(grace, godfather, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    const { raw } = await submit({ tmdbId: 949 })

    expect(raw).not.toContain(grace)
    expect(raw).not.toContain('Godfather')
  })
})

// --- the last film in closes the round ---------------------------------------------

describe('the round closing as soon as everyone has submitted', () => {
  it('stays open while one member has not picked', async () => {
    await otherMemberPicks(grace, godfather, new Date('2027-01-05T12:00:00Z'))
    atTime(new Date('2027-01-05T14:00:00Z'))

    asUser(ada)
    await submit({ tmdbId: 949 })

    expect((await roundView()).body).toMatchObject({ round: { phase: 'submitting' } })
  })

  it('reveals the lineup the moment the last member picks', async () => {
    // SPEC.md § "A phase ends when its work is done". No tick has run; nothing was
    // written but the submission itself.
    await everyoneElsePicks()

    asUser(ada)
    const { body } = await submit({ tmdbId: 949 })

    expect(body).toMatchObject({ round: { phase: 'watching' } })
    expect((await roundView()).body).toMatchObject({ round: { phase: 'watching' } })
  })

  it('gives watching its full window, measured from the close', async () => {
    await everyoneElsePicks()

    asUser(ada)
    const { body } = await submit({ tmdbId: 949 })
    const round = (body as { round: { votingOpensAt: string; submissionClosesAt: string } }).round

    // The round closed at 2027-01-05 09:00 local, so voting opens 21 local days on
    // -- three days earlier than the stored chain, which had it at 2027-01-28 20:00.
    expect(round.votingOpensAt).toBe('2027-01-26T14:00:00.000Z')
    // And the deadline itself did not move: it is still 2027-01-07 20:00 local.
    expect(round.submissionClosesAt).toBe('2027-01-08T01:00:00.000Z')
  })
})

// --- withdrawing -------------------------------------------------------------------

describe('DELETE /api/rounds/:id/submission', () => {
  it('tells a non-member nothing', async () => {
    asUser(stranger)
    expect((await withdraw()).status).toBe(404)
  })

  it('withdraws a pick while the round is thin', async () => {
    asUser(ada)
    await submit({ tmdbId: 949 })

    const { status, body } = await withdraw()
    expect(status).toBe(200)
    expect(body).toMatchObject({ withdrawn: true })
    expect((await roundView()).body).toMatchObject({ round: { submissionCount: 0 } })
  })

  it('refuses once the round has reached three films', async () => {
    // SPEC.md § Edge cases: "Member withdraws, dropping the round below 3 |
    // Rejected. Withdrawal is blocked once the round has reached 3 submissions."
    //
    // A fourth member, written straight to the roster, so three films is not also
    // "everyone". The API would refuse that join mid-season; roster.test.ts is where
    // that rule is proved, and borrowing the shortcut here keeps this test about
    // withdrawal.
    await joinLeague(harness.db, { leagueId, userId: katherine })
    await otherMemberPicks(grace, godfather, new Date('2027-01-05T12:00:00Z'))
    await otherMemberPicks(alan, ronin, new Date('2027-01-05T13:00:00Z'))
    atTime(new Date('2027-01-05T14:00:00Z'))

    asUser(ada)
    await submit({ tmdbId: 949 })

    const { status, body } = await withdraw()
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_full' })
  })

  it('says so when there was nothing to withdraw', async () => {
    asUser(ada)
    const { status, body } = await withdraw()

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'no_submission' })
  })
})

// --- what the round itself gives away ------------------------------------------------

describe('GET /api/rounds/:id while films are coming in', () => {
  it('reports how many films are in, and whose only to their owner', async () => {
    await otherMemberPicks(grace, godfather, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    await submit({ tmdbId: 949 })
    const { body, raw } = await roundView()

    expect(body).toMatchObject({
      round: { submissionCount: 2, mySubmission: { tmdbId: 949, film: { title: 'Heat' } } },
    })
    expect(raw).not.toContain(grace)
    expect(raw).not.toContain('Godfather')
  })

  it('reports no submission of my own when I have not picked', async () => {
    await otherMemberPicks(grace, godfather, new Date('2027-01-05T12:00:00Z'))

    asUser(ada)
    const { body } = await roundView()
    expect(body).toMatchObject({ round: { submissionCount: 1, mySubmission: null } })
  })
})
