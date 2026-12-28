/**
 * Results night, over the real route.
 *
 * PLAN.md M8 asks for two of these by name -- a second finalisation that changes
 * nothing, and `GET /api/rounds/:id/results` answering 403 before the round has
 * finalised. Three more are asserted here because this is the first milestone where
 * they are reachable:
 *
 * - **the two numbers agree.** The score comes from `round_results` and is never
 *   recomputed; the itemisation beside it is derived from `votes`. A test that only
 *   read one of them would not notice the day they stop meaning the same thing.
 * - **the reveal is the completed write, not the clock.** A member reading a round
 *   whose voting has closed sees `finalised`, because the read is what finalises it --
 *   and every name in the response arrives in that same moment, not before.
 * - **a ballot cast around finalisation is scored or refused, never lost.** PGlite is
 *   one connection, so genuine simultaneity cannot be reproduced; what is asserted is
 *   both serialisations, which are the only two outcomes the row lock permits.
 *
 * The fixture is SPEC.md worked example **C** -- four films, one member who never
 * votes and one who never submits -- so the numbers below are that document's, and
 * the "real zeroes, not nulls" rule has somebody to apply to.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asUser, atTime, getRequest, jsonRequest, params, read, state } from '../support/state'
import { createTestDb, rejectionMessage, type TestDb } from '@movie-league/db/testing'
import {
  cacheFilm,
  castBallot,
  createLeague,
  joinLeague,
  kickMember,
  listRoundResults,
  profiles,
  putSubmission,
  roundResults,
  startSeason,
  VoteError,
  type FilmInput,
} from '@movie-league/db'

import { GET as roundRoute } from '@/app/api/rounds/[id]/route'
import { GET as resultsRoute } from '@/app/api/rounds/[id]/results/route'
import { PUT as ballotRoute } from '@/app/api/rounds/[id]/ballot/route'

let harness: TestDb
let leagueId: string
let roundId: string

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'
const dennis = '00000000-0000-4000-8000-000000000004'
const edsger = '00000000-0000-4000-8000-000000000005'
const stranger = '00000000-0000-4000-8000-000000000009'

const timeZone = 'America/New_York'
const start = new Date('2027-01-04T15:00:00Z')
/** Four films in on the 5th; Edsger never picks, so nothing closes early. */
const submittedAt = new Date('2027-01-05T14:00:00Z')
const whileVoting = new Date('2027-01-30T12:00:00Z')
const afterVoting = new Date('2027-02-03T12:00:00Z')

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
const ronin = film({ tmdbId: 7968, title: 'Ronin' })
const godfather = film({ tmdbId: 238, title: 'The Godfather' })
const thief = film({ tmdbId: 111, title: 'Thief' })

let adasFilm: string
let gracesFilm: string
let alansFilm: string
let dennissFilm: string

interface AwardView {
  voterId: string
  displayName: string
  rank: number | null
  points: number
}

interface ResultView {
  userId: string
  displayName: string
  film: { submissionId: string; film: { title: string } } | null
  pointsReceived: number
  filmsSkipped: number
  penalty: number
  score: number
  isRoundWinner: boolean
  awards: AwardView[]
}

interface ResultsView {
  roundId: string
  finalisedAt: string
  eligibleFilms: number
  results: ResultView[]
}

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  atTime(start)

  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: alan, displayName: 'Alan' },
    { id: dennis, displayName: 'Dennis' },
    { id: edsger, displayName: 'Edsger' },
    { id: stranger, displayName: 'Stranger' },
  ])

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone,
    inviteCode: 'ABC234',
    commissionerId: ada,
  })
  leagueId = league.id
  for (const userId of [grace, alan, dennis, edsger]) {
    await joinLeague(harness.db, { leagueId, userId })
  }

  const started = await startSeason(harness.db, {
    leagueId,
    plannedRounds: 6,
    dropLowest: true,
    prompt: 'best heist movie',
    opensAt: start,
  })
  roundId = started.round.id

  adasFilm = await pick(ada, heat)
  gracesFilm = await pick(grace, ronin)
  alansFilm = await pick(alan, godfather)
  dennissFilm = await pick(dennis, thief)
})

afterEach(async () => {
  await harness.close()
})

async function pick(userId: string, movie: FilmInput) {
  await cacheFilm(harness.db, movie, submittedAt)
  const row = await putSubmission(harness.db, {
    roundId,
    userId,
    tmdbId: movie.tmdbId,
    now: submittedAt,
  })
  return row.id
}

/**
 * SPEC.md worked example C's ballots. Four films, so first place is worth 3.
 *
 * Ada, Grace and Alan each rank all three of the others, which is why none of them
 * carries a penalty in that document's table. Dennis never votes, which is the
 * "submitted but ranked nothing" case -- he still hands 1 point to every other film.
 * Edsger never submitted, which is "no submission": he cannot vote and has nothing to
 * receive.
 *
 * Reading the table back out: Ada gets 3 from Grace, 3 from Alan and Dennis's skipped
 * 1, for 7; Grace gets 3 + 2 + 1 = 6; Alan gets 2 + 2 + 1 = 5; Dennis gets 1 + 1 + 1
 * = 3. Conservation, which SPEC.md states for this example, is 21 either way round.
 */
async function exampleC() {
  await castBallot(harness.db, {
    roundId,
    voterId: ada,
    ranking: [gracesFilm, alansFilm, dennissFilm],
  })
  await castBallot(harness.db, {
    roundId,
    voterId: grace,
    ranking: [adasFilm, alansFilm, dennissFilm],
  })
  await castBallot(harness.db, {
    roundId,
    voterId: alan,
    ranking: [adasFilm, gracesFilm, dennissFilm],
  })
}

const resultsFor = async (userId: string, round = roundId) => {
  asUser(userId)
  const { status, body, raw } = await read(await resultsRoute(getRequest(), params({ id: round })))
  return { status, body, raw, results: (body as { results?: ResultsView })?.results }
}

const roundFor = async (userId: string) => {
  asUser(userId)
  const { status, body, raw } = await read(
    await roundRoute(getRequest(), params({ id: roundId })),
  )
  return { status, raw, round: (body as { round: { phase: string } }).round }
}

const byUser = (results: ResultsView, userId: string) =>
  results.results.find((row) => row.userId === userId)!

describe('before the round finalises', () => {
  it('answers 403, not 404, to a member', async () => {
    // 403 rather than 404 because the caller is a member looking at a round they can
    // already see. SPEC.md § Visibility rule 1 hides a league from non-members, and
    // denying the existence of a round whose page they are on protects nothing.
    atTime(whileVoting)
    const { status, body } = await resultsFor(ada)

    expect(status).toBe(403)
    expect(body).toMatchObject({ error: 'forbidden' })
  })

  it('says which of the reasons it is', async () => {
    atTime(new Date('2027-01-20T12:00:00Z'))
    const watching = await resultsFor(ada)
    expect(watching.status).toBe(403)
    expect(watching.body).toMatchObject({ message: expect.stringContaining('Nobody has voted') })

    atTime(whileVoting)
    const voting = await resultsFor(ada)
    expect(voting.body).toMatchObject({ message: expect.stringContaining('Voting is still open') })
  })

  it('tells a non-member nothing at all', async () => {
    atTime(afterVoting)
    const { status, body } = await resultsFor(stranger)

    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('leaks no name, no score and no ranking while voting is open', async () => {
    // On the raw bytes, as M6 and M7 do. A 403 with a body that explains itself is
    // still a body, and this is the request a member would make to try.
    atTime(whileVoting)
    await exampleC()

    const { raw } = await resultsFor(ada)
    for (const member of [grace, alan, dennis, edsger]) {
      expect(raw).not.toContain(member)
    }
    expect(raw).not.toContain('Grace')
    expect(raw).not.toContain('pointsReceived')
  })
})

describe('once it has', () => {
  beforeEach(async () => {
    await exampleC()
    atTime(afterVoting)
    // The read is what finalises it -- no tick, no write of our own.
    await roundFor(ada)
  })

  it('publishes SPEC worked example C’s table', async () => {
    const { status, results } = await resultsFor(ada)

    expect(status).toBe(200)
    expect(results!.eligibleFilms).toBe(3)
    expect(
      results!.results.map((row) => [
        row.displayName,
        row.pointsReceived,
        row.filmsSkipped,
        row.score,
        row.isRoundWinner,
      ]),
    ).toEqual([
      ['Ada', 7, 0, 7, true],
      ['Grace', 6, 0, 6, false],
      ['Alan', 5, 0, 5, false],
      // Dennis ranked nothing, so his score is forced to 0 before the floor -- but his
      // film really did receive 3 points and `round_results` records it.
      ['Dennis', 3, 3, 0, false],
      // Edsger had no film in the round, so there was nothing of his to receive
      // anything. Real zeroes, not nulls.
      ['Edsger', 0, 0, 0, false],
    ])
  })

  it('shows the arithmetic, voter by voter', async () => {
    // SPEC.md § Results step 2: "each score shows its arithmetic: 13 from votes − 4
    // for 2 skipped films = 9."
    const { results } = await resultsFor(ada)
    const adas = byUser(results!, ada)

    expect(adas.awards.map((award) => [award.displayName, award.rank, award.points])).toEqual([
      // Both first places are worth 3, so the tie breaks on the name.
      ['Alan', 1, 3],
      ['Grace', 1, 3],
      // Dennis ranked nothing, so his award is the skip minimum -- and SPEC.md is
      // explicit that he still hands it out: "D still hands 1 point to every other
      // film despite scoring 0."
      ['Dennis', null, 1],
    ])
    expect(adas.awards.reduce((sum, award) => sum + award.points, 0)).toBe(adas.pointsReceived)
  })

  it('agrees with the frozen row it was not computed from', async () => {
    // The score is read from `round_results`; the itemisation is derived from `votes`.
    // Two sources, and the point of storing one is that it can never be recomputed --
    // so this is what would catch the day they stop meaning the same thing.
    const { results } = await resultsFor(ada)
    const stored = await listRoundResults(harness.db, roundId)

    for (const row of results!.results) {
      const frozen = stored.find((entry) => entry.userId === row.userId)!
      expect(row.pointsReceived).toBe(frozen.pointsReceived)
      expect(row.score).toBe(frozen.score)
      expect(row.awards.reduce((sum, award) => sum + award.points, 0)).toBe(frozen.pointsReceived)
    }
  })

  it('names the member who could not vote, who has no row anywhere else', async () => {
    // Edsger has no submission, no watch and no ballot, so every other table in this
    // round is silent about him -- and he still has a result row. A results table with
    // a blank name in it would be the third bug of that shape in this project.
    const { results } = await resultsFor(ada)
    const edsgers = byUser(results!, edsger)

    expect(edsgers.displayName).toBe('Edsger')
    expect(edsgers.film).toBeNull()
    expect(edsgers.awards).toEqual([])
  })

  it('records exactly one round winner, and it is the top score', async () => {
    const { results } = await resultsFor(ada)
    const winners = results!.results.filter((row) => row.isRoundWinner)

    expect(winners.map((row) => row.displayName)).toEqual(['Ada'])
    expect(winners[0]!.score).toBe(Math.max(...results!.results.map((row) => row.score)))
  })

  it('shows every member the same table', async () => {
    // SPEC.md § Visibility rule 5: "The commissioner has no visibility exemption."
    // Rule 4 is the other half -- after finalisation everybody can reconstruct
    // everybody's ballot, and that is the substance of results night.
    const asCommissioner = await resultsFor(ada)
    const asMember = await resultsFor(dennis)
    const asNonVoter = await resultsFor(edsger)

    expect(asMember.results).toEqual(asCommissioner.results)
    expect(asNonVoter.results).toEqual(asCommissioner.results)
  })
})

describe('finalising twice', () => {
  it('changes nothing, however many times the page is loaded', async () => {
    await exampleC()
    atTime(afterVoting)

    await roundFor(ada)
    const first = await listRoundResults(harness.db, roundId)
    const published = await resultsFor(ada)

    // Three more reads, a minute apart, by different members and through both routes.
    atTime(new Date(afterVoting.getTime() + 60_000))
    await roundFor(grace)
    await resultsFor(alan)
    atTime(new Date(afterVoting.getTime() + 120_000))
    await roundFor(dennis)

    expect(await listRoundResults(harness.db, roundId)).toEqual(first)
    expect((await resultsFor(ada)).results).toEqual(published.results)
    // And `finalised_at` is the first read's instant, not the last one's.
    expect(published.results!.finalisedAt).toBe(afterVoting.toISOString())
  })

  it('refuses to let a published score be rewritten at all', async () => {
    await exampleC()
    atTime(afterVoting)
    await roundFor(ada)

    // Not through any route -- there is none -- but the database is where the rule has
    // to hold, because a future milestone writing an UPDATE is the hazard.
    expect(await rejectionMessage(harness.db.update(roundResults).set({ score: 99 }))).toMatch(
      /round_results_is_immutable/,
    )
  })
})

describe('a ballot arriving around finalisation', () => {
  /**
   * PGlite is a single connection, so two transactions cannot genuinely overlap here
   * and no test in this package can reproduce the instant itself. What the row lock
   * guarantees is that there are only two orderings, and both are asserted below:
   * the ballot commits first and is scored, or finalisation commits first and the
   * ballot is refused. DECISIONS.md § "M8 must take the same row lock `castBallot`
   * takes" is the argument; these are its two ends.
   */
  it('is scored when it lands first', async () => {
    atTime(whileVoting)
    await exampleC()

    // Dennis votes at the last moment, before anybody has read the closed round.
    asUser(dennis)
    const cast = await read(
      await ballotRoute(
        jsonRequest({ ranking: [{ submissionId: adasFilm, rank: 1 }] }, 'PUT'),
        params({ id: roundId }),
      ),
    )
    expect(cast.status).toBe(200)

    atTime(afterVoting)
    const { results } = await resultsFor(ada)

    // His one ranking counted: Ada now has 3 from him rather than the skip's 1, and
    // Dennis skipped two films rather than all three.
    expect(byUser(results!, ada).pointsReceived).toBe(9)
    expect(byUser(results!, dennis)).toMatchObject({ filmsSkipped: 2, penalty: 4 })
    // His own score is still 0 -- he received 3 and skipped two at 2 apiece, which
    // floors. SPEC.md worked example E is the same shape: participating and still
    // scoring 0 is the intended cost of skipping, not a sign the ballot was lost.
    expect(byUser(results!, dennis).score).toBe(0)
  })

  it('is refused when finalisation lands first', async () => {
    await exampleC()
    atTime(afterVoting)
    await roundFor(ada)

    asUser(dennis)
    const late = await read(
      await ballotRoute(
        jsonRequest({ ranking: [{ submissionId: adasFilm, rank: 1 }] }, 'PUT'),
        params({ id: roundId }),
      ),
    )

    expect(late.status).toBe(409)
    expect(late.body).toMatchObject({ error: 'round_not_voting' })
    // And the published table is untouched by the attempt.
    expect(byUser((await resultsFor(ada)).results!, ada).pointsReceived).toBe(7)
  })

  it('is refused by the database even with the route out of the way', async () => {
    // The route's phase check is outside the transaction, which is the window the
    // lock exists for. This goes straight at `castBallot`, so the only thing that can
    // refuse it is the status it re-reads inside its own FOR UPDATE.
    await exampleC()
    atTime(afterVoting)
    await roundFor(ada)

    await expect(
      castBallot(harness.db, { roundId, voterId: dennis, ranking: [adasFilm] }),
    ).rejects.toBeInstanceOf(VoteError)
  })
})

describe('after somebody is kicked', () => {
  /**
   * SPEC.md § Roster is locked lets the commissioner kick between seasons, and
   * § Data model keeps the departed member's row "so past-season standings stay
   * intact and attributable". A finished round they played in therefore has to stay
   * readable -- and it is their *name* that has to survive, not just their score.
   *
   * M8's pre-review found this returning a 500: `readScoringInput` built the member
   * list from the ACTIVE roster, and `roundBreakdown` refuses a submission from
   * somebody who is not on it.
   */
  beforeEach(async () => {
    await exampleC()
    atTime(afterVoting)
    await roundFor(ada)
    await kickMember(harness.db, { leagueId, userId: grace })
  })

  it('still serves the round the departed member played in', async () => {
    const { status, results } = await resultsFor(ada)

    expect(status).toBe(200)
    expect(byUser(results!, grace).score).toBe(6)
  })

  it('still knows their name, here and on the leaderboard', async () => {
    // Two pages read this from two different queries. Naming them on one and calling
    // them "A former member" on the other, for the same row in the same league, is
    // what the pre-review actually found.
    const { results } = await resultsFor(ada)

    expect(byUser(results!, grace).displayName).toBe('Grace')
    expect(byUser(results!, ada).awards.map((award) => award.displayName)).toContain('Grace')
  })
})
