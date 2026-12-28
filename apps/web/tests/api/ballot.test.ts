/**
 * Casting a ballot, over the real route.
 *
 * PLAN.md M7 asks for a test per rejection, including a second `PUT` to the same
 * ballot. Two further properties are asserted here because this is the first milestone
 * where they are reachable:
 *
 * - **a ballot is private to its author.** SPEC.md § Visibility rule 4. Nothing another
 *   member ranked may appear in any response before the round finalises, so the
 *   assertions below are on `raw` -- the exact bytes the route would put on the wire --
 *   rather than on a typed shape a test can only check by its own say-so.
 * - **voting ends when its work is done.** The third of three eligible voters balloting
 *   moves the round to `awaiting_finalisation` with no tick, no write and four days
 *   still on the clock -- and the reaction form closes with it.
 *
 * The league has FOUR members and three films. Linus never submits, which makes him
 * the "cannot vote" case and keeps "every eligible voter" meaningfully smaller than
 * "every member" -- the distinction the early close depends on.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asUser, atTime, getRequest, jsonRequest, params, read, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import {
  appendRound,
  cacheFilm,
  createLeague,
  joinLeague,
  profiles,
  putSubmission,
  startSeason,
  votes,
  type FilmInput,
} from '@movie-league/db'

import { GET as roundRoute } from '@/app/api/rounds/[id]/route'
import { PUT as ballotRoute } from '@/app/api/rounds/[id]/ballot/route'
import { PUT as watchRoute } from '@/app/api/rounds/[id]/watches/[sid]/route'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundId: string

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'
const linus = '00000000-0000-4000-8000-000000000004'
const stranger = '00000000-0000-4000-8000-000000000009'

const timeZone = 'America/New_York'
const start = new Date('2027-01-04T15:00:00Z')

/** Three films in on the 5th; the fourth member never picks, so nothing closes early. */
const submittedAt = [
  new Date('2027-01-05T12:00:00Z'),
  new Date('2027-01-05T13:00:00Z'),
  new Date('2027-01-05T14:00:00Z'),
]

/**
 * The chain for a round that waits out its deadline: submissions close 2027-01-07
 * 20:00 local, watching runs 21 local days to the 28th, voting 4 more to 2027-02-01.
 */
const whileWatching = new Date('2027-01-20T00:00:00Z')
const whileVoting = new Date('2027-01-30T00:00:00Z')
const afterVoting = new Date('2027-02-03T00:00:00Z')

const film = (overrides: Partial<FilmInput> & { tmdbId: number; title: string }): FilmInput => ({
  releaseYear: 1995,
  runtime: 170,
  overview: 'A fixture.',
  posterPath: '/poster.jpg',
  backdropPath: null,
  director: 'Michael Mann',
  leadActor: 'Al Pacino',
  topCast: ['Al Pacino'],
  collectionId: null,
  collectionName: null,
  trailerKey: null,
  ...overrides,
})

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

interface BallotView {
  ranking: string[] | null
  votersIn: number
  eligibleVoters: number
  eligible: boolean
  cost: { eligibleFilms: number; ranked: number; skipped: number; penalty: number }
}

interface RoundView {
  phase: string
  ballot: BallotView | null
  lineup: { submissionId: string; film: { title: string }; mine: boolean }[] | null
}

/** The three submission ids, by whose film it is. */
let adasFilm: string
let gracesFilm: string
let alansFilm: string

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  atTime(start)

  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: alan, displayName: 'Alan' },
    { id: linus, displayName: 'Linus' },
    { id: stranger, displayName: 'Stranger' },
  ])

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone,
    inviteCode: 'ABC234',
    commissionerId: ada,
  })
  leagueId = league.id
  for (const userId of [grace, alan, linus]) {
    await joinLeague(harness.db, { leagueId, userId })
  }

  const started = await startSeason(harness.db, {
    leagueId,
    plannedRounds: 6,
    dropLowest: true,
    prompt: 'best heist movie',
    opensAt: start,
  })
  seasonId = started.season.id
  roundId = started.round.id

  adasFilm = (await pick(ada, heat, submittedAt[0]!)).id
  gracesFilm = (await pick(grace, collateral, submittedAt[1]!)).id
  alansFilm = (await pick(alan, godfather, submittedAt[2]!)).id
})

afterEach(async () => {
  await harness.close()
})

async function pick(userId: string, movie: FilmInput, at: Date, round = roundId) {
  await cacheFilm(harness.db, movie, at)
  return putSubmission(harness.db, { roundId: round, userId, tmdbId: movie.tmdbId, now: at })
}

/** The round as one member sees it, with the bytes it was sent as. */
const roundFor = async (userId: string, round = roundId) => {
  asUser(userId)
  const { status, body, raw } = await read(await roundRoute(getRequest(), params({ id: round })))
  return { status, round: (body as { round: RoundView }).round, raw }
}

const castBallotAs = async (userId: string, ranking: unknown, round = roundId) => {
  asUser(userId)
  return read(await ballotRoute(jsonRequest({ ranking }, 'PUT'), params({ id: round })))
}

/** A ranking in the obvious shape: best first, numbered from 1. */
const inOrder = (...submissionIds: string[]) =>
  submissionIds.map((submissionId, index) => ({ submissionId, rank: index + 1 }))

const storedBallots = async () => harness.db.select().from(votes)

describe('before voting opens', () => {
  it('refuses a ballot while the films are still being watched', async () => {
    atTime(whileWatching)
    const { status, body } = await castBallotAs(ada, inOrder(gracesFilm, alansFilm))

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_not_voting' })
    expect(await storedBallots()).toEqual([])
  })

  it('still tells a member how many films they will have to place', async () => {
    // The cost is a fact about the round, not about a ballot, and seeing it during
    // `watching` is how a member knows what skipping will cost before they decide how
    // many films to get through.
    atTime(whileWatching)
    const { round } = await roundFor(ada)

    expect(round.phase).toBe('watching')
    expect(round.ballot).toMatchObject({
      ranking: null,
      votersIn: 0,
      eligibleVoters: 3,
      cost: { eligibleFilms: 2, ranked: 0, skipped: 2, penalty: 4 },
    })
  })
})

describe('casting a ballot', () => {
  beforeEach(() => {
    atTime(whileVoting)
  })

  it('accepts a full ranking and reads it back', async () => {
    const { status, body } = await castBallotAs(ada, inOrder(alansFilm, gracesFilm))
    const { round } = body as { round: RoundView }

    expect(status).toBe(200)
    expect(round.ballot?.ranking).toEqual([alansFilm, gracesFilm])
    expect(round.ballot?.cost).toMatchObject({ ranked: 2, skipped: 0, penalty: 0 })
    expect((await storedBallots()).map((row) => [row.submissionId, row.rank])).toEqual([
      [alansFilm, 1],
      [gracesFilm, 2],
    ])
  })

  it('accepts a partial one, and says what the skip costs', async () => {
    const { status, body } = await castBallotAs(ada, inOrder(gracesFilm))
    const { round } = body as { round: RoundView }

    expect(status).toBe(200)
    expect(round.ballot?.cost).toMatchObject({
      eligibleFilms: 2,
      ranked: 1,
      skipped: 1,
      penalty: 2,
    })
  })

  it('reads the ranks rather than the array order', async () => {
    await castBallotAs(ada, [
      { submissionId: gracesFilm, rank: 2 },
      { submissionId: alansFilm, rank: 1 },
    ])

    const { round } = await roundFor(ada)
    expect(round.ballot?.ranking).toEqual([alansFilm, gracesFilm])
  })

  it('allows a film the voter never marked watched', async () => {
    // SPEC.md § Edge cases: "Member ranks a film they never marked watched | Allowed;
    // prompts for the reaction inline." The prompt is the UI's; the API must not
    // refuse the ballot over it.
    const { status } = await castBallotAs(ada, inOrder(gracesFilm, alansFilm))

    expect(status).toBe(200)
  })

  it('counts the ballots in without naming anyone', async () => {
    await castBallotAs(grace, inOrder(adasFilm, alansFilm))

    const { round } = await roundFor(ada)
    expect(round.ballot).toMatchObject({ ranking: null, votersIn: 1, eligibleVoters: 3 })
  })
})

describe('the rejections', () => {
  beforeEach(() => {
    atTime(whileVoting)
  })

  it('refuses a second ballot, because the first was final', async () => {
    await castBallotAs(ada, inOrder(gracesFilm, alansFilm))

    const { status, body } = await castBallotAs(ada, inOrder(alansFilm, gracesFilm))

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'ballot_already_cast' })
    // And the first is untouched, in the order it was cast.
    const { round } = await roundFor(ada)
    expect(round.ballot?.ranking).toEqual([gracesFilm, alansFilm])
  })

  it('refuses a voter ranking their own film', async () => {
    const { status, body } = await castBallotAs(ada, inOrder(gracesFilm, adasFilm))

    expect(status).toBe(403)
    expect(body).toMatchObject({ error: 'forbidden' })
    expect(await storedBallots()).toEqual([])
  })

  it('answers 404, not 400, for a film from another round', async () => {
    // The same answer the watch route gives, and for the same reason: a submission id
    // is what the hidden lineup is keyed by, so a 400 would confirm the id is real.
    const roundTwo = await appendRound(harness.db, seasonId, { prompt: 'best sequel', now: start })
    const elsewhere = await pick(grace, film({ tmdbId: 111, title: 'Thief' }), start, roundTwo.id)

    const { status, body } = await castBallotAs(ada, inOrder(gracesFilm, elsewhere.id))

    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
    expect(await storedBallots()).toEqual([])
  })

  it('refuses the same film in two places', async () => {
    const { status, body } = await castBallotAs(ada, [
      { submissionId: gracesFilm, rank: 1 },
      { submissionId: gracesFilm, rank: 2 },
    ])

    expect(status).toBe(400)
    expect(body).toMatchObject({ error: 'duplicate_film' })
  })

  it('refuses two films sharing a place', async () => {
    const { status, body } = await castBallotAs(ada, [
      { submissionId: gracesFilm, rank: 1 },
      { submissionId: alansFilm, rank: 1 },
    ])

    expect(status).toBe(400)
    expect(body).toMatchObject({ error: 'duplicate_rank' })
  })

  it('refuses a gap in the places', async () => {
    // SPEC.md § Edge cases: "Ballot submitted with non-contiguous ranks | Rejected at
    // the API." {1, 3} could mean "second place left empty" or "two films ranked", and
    // scoring awards `E - rank + 1`, so the two readings differ.
    const { status, body } = await castBallotAs(ada, [
      { submissionId: gracesFilm, rank: 1 },
      { submissionId: alansFilm, rank: 3 },
    ])

    expect(status).toBe(400)
    expect(body).toMatchObject({ error: 'ranks_not_contiguous' })
    expect(await storedBallots()).toEqual([])
  })

  it('refuses a ballot that ranks nothing', async () => {
    const { status, body } = await castBallotAs(ada, [])

    expect(status).toBe(400)
    expect(body).toMatchObject({ error: 'ranked_nothing' })
  })

  it('refuses a body that is not a ranking at all', async () => {
    const { status } = await castBallotAs(ada, [{ submissionId: gracesFilm, rank: '1' }])
    expect(status).toBe(400)

    expect((await castBallotAs(ada, 'first place: Collateral')).status).toBe(400)
    expect(await storedBallots()).toEqual([])
  })

  it('refuses a member who never submitted a film', async () => {
    // SPEC.md § Scoring: "No submission | Cannot vote. Scores 0."
    const { status, body } = await castBallotAs(linus, inOrder(gracesFilm, alansFilm))

    expect(status).toBe(403)
    expect(body).toMatchObject({ error: 'forbidden' })
    expect(await storedBallots()).toEqual([])
  })

  it('tells the member who did not submit that they cannot vote, before they try', async () => {
    // The route answers 403, and the round says so first -- otherwise the page shows
    // Linus a ranking form, and the arithmetic beside it would be a skip penalty on a
    // ballot the API will refuse. SPEC.md § Scoring: "No submission -- cannot vote."
    const { round } = await roundFor(linus)

    expect(round.ballot).toMatchObject({
      eligible: false,
      ranking: null,
      votersIn: 0,
      eligibleVoters: 3,
      cost: { eligibleFilms: 0, ranked: 0, skipped: 0, penalty: 0 },
    })

    // And a member who DID submit is eligible, with a real cost.
    const mine = await roundFor(ada)
    expect(mine.round.ballot).toMatchObject({
      eligible: true,
      cost: { eligibleFilms: 2, skipped: 2, penalty: 4 },
    })
  })

  it('tells a non-member nothing at all', async () => {
    // SPEC.md § Visibility rule 1: 404, never 403, which would confirm the league.
    const { status, body } = await castBallotAs(stranger, inOrder(gracesFilm, alansFilm))

    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
    expect(await storedBallots()).toEqual([])
  })

  it('refuses one after the voting deadline', async () => {
    atTime(afterVoting)
    const { status, body } = await castBallotAs(ada, inOrder(gracesFilm, alansFilm))

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_not_voting' })
    expect(await storedBallots()).toEqual([])
  })
})

describe('a ballot is private to its author', () => {
  beforeEach(() => {
    atTime(whileVoting)
  })

  it('never puts another member ballot in a round response', async () => {
    // Raw bytes, not the typed shape: a field is absent from a shape only by this
    // test's say-so, and must be absent from the string by the code's.
    await castBallotAs(grace, inOrder(adasFilm, alansFilm))

    const { raw, round } = await roundFor(ada)

    expect(round.ballot?.ranking).toBeNull()
    expect(raw).not.toContain(grace)
    expect(raw).not.toContain('Grace')
    // Ada's own film id appears -- it is in her lineup -- but Alan's placing below it
    // on Grace's ballot is the fact being hidden, and nothing in the response orders
    // or ranks anything.
    expect(raw).not.toContain('"rank"')
    expect(raw).not.toContain('voterId')
  })

  it('shows a member their own ballot and nobody another', async () => {
    await castBallotAs(ada, inOrder(alansFilm, gracesFilm))
    await castBallotAs(grace, inOrder(adasFilm, alansFilm))

    const forAda = await roundFor(ada)
    const forGrace = await roundFor(grace)

    expect(forAda.round.ballot?.ranking).toEqual([alansFilm, gracesFilm])
    expect(forGrace.round.ballot?.ranking).toEqual([adasFilm, alansFilm])

    // And the bytes carry nothing beyond that. Every submission id appears once for
    // its lineup entry, plus once more for each place on the READER's own ballot --
    // so Grace having put Ada's film first leaves no trace in Ada's copy, where
    // `adasFilm` appears exactly once.
    const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1
    expect(occurrences(forAda.raw, adasFilm)).toBe(1)
    expect(occurrences(forAda.raw, alansFilm)).toBe(2)
    expect(occurrences(forGrace.raw, gracesFilm)).toBe(1)
    expect(occurrences(forGrace.raw, adasFilm)).toBe(2)
  })

  it('keeps the submitters hidden while voting, ballots or not', async () => {
    // Rule 2 does not relax because voting started. Every film is still anonymous.
    await castBallotAs(ada, inOrder(alansFilm, gracesFilm))

    const { raw, round } = await roundFor(ada)
    expect(round.phase).toBe('voting')
    expect(raw).not.toContain('submittedBy":{')
    for (const member of [grace, alan, linus]) {
      expect(raw).not.toContain(member)
    }
  })
})

describe('voting ends when its work is done', () => {
  beforeEach(() => {
    atTime(whileVoting)
  })

  it('closes the round on the last eligible ballot, four days early', async () => {
    await castBallotAs(ada, inOrder(alansFilm, gracesFilm))
    await castBallotAs(grace, inOrder(adasFilm, alansFilm))
    expect((await roundFor(ada)).round.phase).toBe('voting')

    const { body } = await castBallotAs(alan, inOrder(adasFilm, gracesFilm))

    // The response is the round as it NOW derives, not the one that was voted in --
    // and since M8 that is `finalised`, not `awaiting_finalisation`. The re-read at
    // the end of the ballot route is a read of a closed round, which is a read that
    // finalises: SPEC.md § Results, "Voting closes. The round finalises." Through M7
    // this asserted the intermediate phase, which was the whole truth at the time.
    expect((body as { round: RoundView }).round.phase).toBe('finalised')
    expect((await roundFor(grace)).round.phase).toBe('finalised')
  })

  it('does not wait for the member who never submitted', async () => {
    // Linus is active, and the round ends without him: an eligible voter is a member
    // with a film in the round.
    await castBallotAs(ada, inOrder(alansFilm, gracesFilm))
    await castBallotAs(grace, inOrder(adasFilm, alansFilm))
    await castBallotAs(alan, inOrder(adasFilm, gracesFilm))

    const { round } = await roundFor(linus)
    expect(round.phase).toBe('finalised')
    expect(round.ballot).toMatchObject({ votersIn: 3, eligibleVoters: 3 })
  })

  it('closes the reaction form with it', async () => {
    // `canRecordWatch` is false in `awaiting_finalisation`, and this is what makes
    // that rule true in practice: "a reaction edited after the last ballot is in would
    // rewrite what results night says about a vote that can never be changed."
    asUser(ada)
    const before = await read(
      await watchRoute(
        jsonRequest({ reaction: 'the diner scene' }, 'PUT'),
        params({ id: roundId, sid: gracesFilm }),
      ),
    )
    expect(before.status).toBe(200)

    await castBallotAs(ada, inOrder(alansFilm, gracesFilm))
    await castBallotAs(grace, inOrder(adasFilm, alansFilm))
    await castBallotAs(alan, inOrder(adasFilm, gracesFilm))

    asUser(ada)
    const after = await read(
      await watchRoute(
        jsonRequest({ reaction: 'the diner scene, on reflection' }, 'PUT'),
        params({ id: roundId, sid: gracesFilm }),
      ),
    )
    expect(after.status).toBe(409)
    expect(after.body).toMatchObject({ error: 'round_not_watchable' })
  })

  it('refuses a ballot once the round has closed early', async () => {
    await castBallotAs(ada, inOrder(alansFilm, gracesFilm))
    await castBallotAs(grace, inOrder(adasFilm, alansFilm))
    await castBallotAs(alan, inOrder(adasFilm, gracesFilm))

    // Nobody eligible is left to vote, so this is the member who cannot -- and the
    // answer is now about the phase rather than about him.
    const { status, body } = await castBallotAs(linus, inOrder(gracesFilm))
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_not_voting' })
  })
})
