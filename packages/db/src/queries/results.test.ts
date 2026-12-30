/**
 * Finalisation: the one write that freezes a round, and everything it drags with it.
 *
 * SPEC.md § "Finalisation is lazy and idempotent": a round whose voting has closed is
 * in `awaiting finalisation` until whichever comes first -- the scheduler tick or the
 * first request that needs results -- calls this function, which "takes a row lock,
 * writes `round_results` and sets `status = 'finalised'`, and is a no-op if already
 * finalised". The next round opens as part of the same transaction, because a season
 * with nothing to open is the state the whole lazy design exists to make unreachable.
 *
 * The fixture is SPEC.md worked example **D** -- three films, the smallest round that
 * can run -- so the numbers asserted below are the ones that document already states,
 * rather than numbers this test agreed with itself about.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDb, type TestDb } from '../testing/pglite'
import { rejectionMessage } from '../testing/rejection'
import { profiles, roundResults, rounds, seasons, type RoundRow } from '../schema'
import { createLeague } from './leagues'
import { joinLeague } from './roster'
import { startSeason } from './seasons'
import { appendRound, cancelRound, listRounds } from './rounds'
import { cacheFilm, putSubmission, type FilmInput } from './submissions'
import { castBallot, VoteError } from './votes'
import { finaliseRound, listFinalisedRounds, listRoundResults } from './results'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundOne: RoundRow

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ada = id(1)
const grace = id(2)
const alan = id(3)
const linus = id(4)

const timeZone = 'America/New_York'
const opensAt = new Date('2027-01-04T15:00:00Z')
/** All three films in on the 5th, which closes submissions early. */
const submittedAt = new Date('2027-01-05T14:00:00Z')
/** Watching runs 21 local days from then, so voting is open from the 26th. */
const whileVoting = new Date('2027-01-28T12:00:00Z')
/** Four local days later it has closed on the clock alone. */
const afterVoting = new Date('2027-01-31T12:00:00Z')

const film = (overrides: Partial<FilmInput> & { tmdbId: number; title: string }): FilmInput => ({
  releaseYear: 1995,
  runtime: 170,
  overview: 'A fixture.',
  posterPath: null,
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

/** The three submission ids, by whose film each is. */
let adasFilm: string
let gracesFilm: string
let alansFilm: string

const pick = async (userId: string, movie: FilmInput, at: Date, roundId = roundOne.id) => {
  await cacheFilm(harness.db, movie, at)
  const row = await putSubmission(harness.db, { roundId, userId, tmdbId: movie.tmdbId, now: at })
  return row.id
}

/** Members 1..n, a league holding all of them, and a six-round season under way. */
async function league(members: readonly string[], plannedRounds = 6) {
  for (const userId of members) {
    await harness.db.insert(profiles).values({ id: userId, displayName: `Member ${userId.at(-1)}` })
  }

  const created = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    commissionerId: members[0]!,
    timeZone,
    inviteCode: 'ABC234',
  })
  leagueId = created.id
  for (const userId of members.slice(1)) {
    await joinLeague(harness.db, { leagueId, userId })
  }

  const started = await startSeason(harness.db, {
    leagueId,
    plannedRounds,
    dropLowest: true,
    prompt: 'best heist movie',
    opensAt,
  })
  seasonId = started.season.id
  roundOne = started.round
}

/**
 * A fresh league whose season has prompts queued for the rounds that do not exist yet,
 * with round 1 already filled.
 *
 * It rebuilds the harness because the `beforeEach` above has already started a season
 * without a queue, and a league may only have one running at a time. Round 1's three
 * films are picked here as well: the module-level submission ids belong to the harness
 * that is being thrown away, and `exampleD` votes with them.
 */
async function leagueWithQueue(laterPrompts: readonly string[], plannedRounds = 6) {
  await harness.close()
  harness = await createTestDb()

  for (const userId of [ada, grace, alan]) {
    await harness.db.insert(profiles).values({ id: userId, displayName: `Member ${userId.at(-1)}` })
  }

  const created = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    commissionerId: ada,
    timeZone,
    inviteCode: 'ABC234',
  })
  leagueId = created.id
  for (const userId of [grace, alan]) await joinLeague(harness.db, { leagueId, userId })

  const started = await startSeason(harness.db, {
    leagueId,
    plannedRounds,
    dropLowest: true,
    prompt: 'best heist movie',
    laterPrompts,
    opensAt,
  })
  seasonId = started.season.id
  roundOne = started.round

  adasFilm = await pick(ada, heat, submittedAt)
  gracesFilm = await pick(grace, ronin, submittedAt)
  alansFilm = await pick(alan, godfather, submittedAt)
}

/**
 * SPEC.md worked example D's three ballots: A ranks [B, C], B ranks [A, C], C ranks
 * [A, B]. Scores come out 4, 3, 2 with A the winner, and no skips anywhere.
 */
async function exampleD(roundId = roundOne.id) {
  await castBallot(harness.db, { roundId, voterId: ada, ranking: [gracesFilm, alansFilm] })
  await castBallot(harness.db, { roundId, voterId: grace, ranking: [adasFilm, alansFilm] })
  await castBallot(harness.db, { roundId, voterId: alan, ranking: [adasFilm, gracesFilm] })
}

const readRound = async (roundId: string) => {
  const [row] = await harness.db.select().from(rounds).where(eq(rounds.id, roundId))
  return row!
}

const readSeason = async () => {
  const [row] = await harness.db.select().from(seasons).where(eq(seasons.id, seasonId))
  return row!
}

beforeEach(async () => {
  harness = await createTestDb()
  await league([ada, grace, alan])
  adasFilm = await pick(ada, heat, submittedAt)
  gracesFilm = await pick(grace, ronin, submittedAt)
  alansFilm = await pick(alan, godfather, submittedAt)
})

afterEach(async () => {
  await harness.close()
})

describe('finalising a round', () => {
  it('writes one row per active member, with SPEC worked example D’s numbers', async () => {
    await exampleD()
    const { outcome } = await finaliseRound(harness.db, roundOne.id, afterVoting)

    expect(outcome).toBe('finalised')
    const results = await listRoundResults(harness.db, roundOne.id)
    expect(
      results.map((row) => [row.userId, row.pointsReceived, row.score, row.isRoundWinner]),
    ).toEqual([
      [ada, 4, 4, true],
      [grace, 3, 3, false],
      [alan, 2, 2, false],
    ])
    expect(results.every((row) => row.filmsSkipped === 0 && row.penalty === 0)).toBe(true)
    expect(results.every((row) => row.finalisedAt.getTime() === afterVoting.getTime())).toBe(true)
  })

  it('sets the round’s status, which is the only part of a phase that is stored', async () => {
    await exampleD()
    await finaliseRound(harness.db, roundOne.id, afterVoting)

    expect((await readRound(roundOne.id)).status).toBe('finalised')
  })

  it('is a no-op the second time, down to the finalised_at it already wrote', async () => {
    // SPEC.md § Data model: "`round_results` is written once and never updated.
    // Recomputing a finalised round is a bug, not a feature." The second call is a
    // page load a minute later, so `now` deliberately differs -- a re-run would be
    // visible as a moved timestamp even if every score happened to come out the same.
    await exampleD()
    await finaliseRound(harness.db, roundOne.id, afterVoting)
    const first = await listRoundResults(harness.db, roundOne.id)

    const later = new Date(afterVoting.getTime() + 60_000)
    const { outcome } = await finaliseRound(harness.db, roundOne.id, later)

    expect(outcome).toBe('already_finalised')
    expect(await listRoundResults(harness.db, roundOne.id)).toEqual(first)
  })

  it('refuses a round that is still taking ballots', async () => {
    const { outcome } = await finaliseRound(harness.db, roundOne.id, whileVoting)

    expect(outcome).toBe('not_due')
    expect(await listRoundResults(harness.db, roundOne.id)).toEqual([])
    expect((await readRound(roundOne.id)).status).toBe('active')
  })

  it('finalises the moment the last ballot lands, with four days still on the clock', async () => {
    // The other half of SPEC.md § "A phase ends when its work is done". M7 made the
    // PHASE true at this instant; this is the write it was waiting for.
    await exampleD()
    const { outcome } = await finaliseRound(harness.db, roundOne.id, whileVoting)

    expect(outcome).toBe('finalised')
    expect((await readRound(roundOne.id)).status).toBe('finalised')
  })

  it('scores a member who never submitted as real zeroes, not nulls', async () => {
    // SPEC.md § Data model: "A row is written for EVERY active member... real zeroes,
    // not nulls. The leaderboard and drop-lowest both need a 0 to work with."
    await harness.close()
    harness = await createTestDb()
    await league([ada, grace, alan, linus])
    adasFilm = await pick(ada, heat, submittedAt)
    gracesFilm = await pick(grace, ronin, submittedAt)
    alansFilm = await pick(alan, godfather, submittedAt)
    await exampleD()

    // Four members, three films: nothing closes early, so the deadline governs. With
    // one member short the chain runs from the stored deadline instead.
    await finaliseRound(harness.db, roundOne.id, new Date('2027-02-03T12:00:00Z'))

    const results = await listRoundResults(harness.db, roundOne.id)
    const linuses = results.find((row) => row.userId === linus)!
    expect(linuses).toMatchObject({
      pointsReceived: 0,
      filmsSkipped: 0,
      penalty: 0,
      score: 0,
      isRoundWinner: false,
    })
  })
})

describe('what finalisation opens next', () => {
  it('opens the next round at the instant the round finalised', async () => {
    // SPEC.md § Results step 3: "The next round opens immediately." Not at the voting
    // deadline -- a round that closed early finalises before it, and the next round
    // must not sit idle until a deadline nothing is waiting for.
    await exampleD()
    await finaliseRound(harness.db, roundOne.id, whileVoting)

    const all = await listRounds(harness.db, seasonId)
    expect(all).toHaveLength(2)
    expect(all[1]!.index).toBe(2)
    expect(all[1]!.opensAt.getTime()).toBe(whileVoting.getTime())
  })

  it('leaves the next round without a prompt, so the season stalls rather than opens', async () => {
    // SPEC.md § Edge cases: "Round N+1 has no prompt when N finalises | Season stalls
    // in `scheduled`; commissioner emailed daily until a prompt is set."
    await exampleD()
    await finaliseRound(harness.db, roundOne.id, whileVoting)

    const all = await listRounds(harness.db, seasonId)
    expect(all[1]!.prompt).toBeNull()
  })

  it('takes the next queued prompt when it writes the round', async () => {
    // Beta's "set all the rounds before the season starts". The prompts for rounds
    // that do not exist yet wait on the season, and each is taken as its round is
    // written -- so the stall above happens only when the commissioner chose it.
    await leagueWithQueue(['best sequel', 'best film under 90 minutes'])
    await exampleD()
    await finaliseRound(harness.db, roundOne.id, whileVoting)

    const all = await listRounds(harness.db, seasonId)
    expect(all[1]!.prompt).toBe('best sequel')
    // Popped, not copied: the head is gone and the next round's is now at the front.
    expect((await readSeason()).plannedPrompts).toEqual(['best film under 90 minutes'])
  })

  it('feeds the queue to successive rounds in order, and stalls once it is dry', async () => {
    // The ordering is the whole contract: a queue read without being popped would put
    // round 2's question on every round, and a pop that returned the post-update row
    // would skip one. Three rounds and a two-entry queue catches both.
    await leagueWithQueue(['best sequel', 'best film under 90 minutes'])

    const prompts: (string | null)[] = []
    for (let round = 1; round <= 3; round++) {
      const current = (await listRounds(harness.db, seasonId)).at(-1)!
      prompts.push(current.prompt)
      // Each round is driven from its OWN opens_at rather than from a running clock:
      // every finalisation rebases the round it opens, so a carried-forward instant
      // would drift out of the window within two rounds.
      let at = new Date(current.opensAt.getTime() + 60_000)
      adasFilm = await pick(ada, film({ tmdbId: 100 + round, title: `A${round}` }), at, current.id)
      gracesFilm = await pick(
        grace,
        film({ tmdbId: 200 + round, title: `B${round}` }),
        at,
        current.id,
      )
      alansFilm = await pick(
        alan,
        film({ tmdbId: 300 + round, title: `C${round}` }),
        at,
        current.id,
      )
      await exampleD(current.id)
      at = new Date(at.getTime() + 22 * 24 * 60 * 60 * 1000)
      await finaliseRound(harness.db, current.id, at)
    }

    expect(prompts).toEqual(['best heist movie', 'best sequel', 'best film under 90 minutes'])
    // Round 4 exists and is unworded: the queue ran out, so SPEC.md § Edge cases takes
    // over again and the season stalls in `scheduled` until somebody writes one.
    const all = await listRounds(harness.db, seasonId)
    expect(all[3]!.prompt).toBeNull()
    expect((await readSeason()).plannedPrompts).toEqual([])
  })

  it('never overwrites a prompt a round already has', async () => {
    // A queue is a plan; a prompt on a row is a decision that has been taken. A
    // commissioner who appended and worded round 2 by hand must get what they wrote,
    // and the queue entry must still be there for round 3.
    await leagueWithQueue(['from the queue'])
    await appendRound(harness.db, seasonId, { prompt: 'written by hand', now: whileVoting })
    await exampleD()
    await finaliseRound(harness.db, roundOne.id, whileVoting)

    const all = await listRounds(harness.db, seasonId)
    expect(all[1]!.prompt).toBe('written by hand')
    expect((await readSeason()).plannedPrompts).toEqual(['from the queue'])
  })

  it('rebases a round the commissioner already appended rather than adding a second', async () => {
    await appendRound(harness.db, seasonId, { prompt: 'best sequel', now: whileVoting })
    await exampleD()
    await finaliseRound(harness.db, roundOne.id, whileVoting)

    const all = await listRounds(harness.db, seasonId)
    expect(all).toHaveLength(2)
    expect(all[1]!.prompt).toBe('best sequel')
    // Planned from the end of the chain when it was appended, and brought forward to
    // now by the finalisation -- otherwise the league waits out a deadline that the
    // early close already made irrelevant.
    expect(all[1]!.opensAt.getTime()).toBe(whileVoting.getTime())
    expect(all[1]!.originalSubmissionDeadline.getTime()).toBeGreaterThan(whileVoting.getTime())
  })
})

describe('the season’s own ending', () => {
  it('completes the season and records the champion when the last round finalises', async () => {
    // A four-round season is the shortest SPEC.md allows, and this drives all four.
    await harness.close()
    harness = await createTestDb()
    await league([ada, grace, alan], 4)

    let at = opensAt
    for (let round = 1; round <= 4; round++) {
      const current = (await listRounds(harness.db, seasonId)).at(-1)!
      if (current.prompt === null) {
        await harness.db
          .update(rounds)
          .set({ prompt: `round ${round}` })
          .where(eq(rounds.id, current.id))
      }
      at = new Date(current.opensAt.getTime() + 60_000)
      adasFilm = await pick(ada, film({ tmdbId: 100 + round, title: `A${round}` }), at, current.id)
      gracesFilm = await pick(
        grace,
        film({ tmdbId: 200 + round, title: `B${round}` }),
        at,
        current.id,
      )
      alansFilm = await pick(
        alan,
        film({ tmdbId: 300 + round, title: `C${round}` }),
        at,
        current.id,
      )
      await exampleD(current.id)
      // 21 local days of watching, then a ballot each closes voting early.
      at = new Date(at.getTime() + 22 * 24 * 60 * 60 * 1000)
      await finaliseRound(harness.db, current.id, at)
    }

    const season = await readSeason()
    expect(season.status).toBe('complete')
    expect(season.endedAt?.getTime()).toBe(at.getTime())
    // Ada wins every round of example D, so she wins the season outright.
    expect(season.championIds).toEqual([ada])
    expect(await listRounds(harness.db, seasonId)).toHaveLength(4)
  })

  it('reports every finalised round of a season, in play order', async () => {
    await exampleD()
    await finaliseRound(harness.db, roundOne.id, whileVoting)

    const finalised = await listFinalisedRounds(harness.db, seasonId)
    expect(finalised).toHaveLength(1)
    expect(finalised[0]!.index).toBe(1)
    expect(finalised[0]!.results.map((row) => row.score)).toEqual([4, 3, 2])
  })

  it('does not count a cancelled round as one the season played', async () => {
    await cancelRound(harness.db, roundOne.id, new Date('2027-01-06T12:00:00Z'))

    expect(await listFinalisedRounds(harness.db, seasonId)).toEqual([])
  })
})

describe('a finalised round is immutable', () => {
  beforeEach(async () => {
    // Two of the three ballots, so the round closes on its deadline rather than early
    // -- which leaves Alan as a voter who has not voted, for the test below.
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: ada,
      ranking: [gracesFilm, alansFilm],
    })
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: grace,
      ranking: [adasFilm, alansFilm],
    })
    await finaliseRound(harness.db, roundOne.id, afterVoting)
  })

  it('refuses an UPDATE to a result row, in the database', async () => {
    // The same discipline as `votes_not_your_own_film`: if a rule can be a constraint
    // it is one, so "recomputing a finalised round is a bug" is not merely a comment
    // that a later milestone can fail to read.
    const message = await rejectionMessage(
      harness.db.update(roundResults).set({ score: 99 }).where(eq(roundResults.userId, ada)),
    )

    expect(message).toMatch(/round_results_is_immutable/)
  })

  it('refuses a ballot that arrives after the round was finalised', async () => {
    // DECISIONS.md § "M8 must take the same row lock `castBallot` takes": either the
    // ballot commits first and is scored, or finalisation commits first and the
    // ballot's own re-read inside the lock sees `finalised` and refuses. This is the
    // second branch, which is the one that has to be a refusal rather than a row
    // nothing will ever count. Alan has not voted, so the refusal below can only be
    // about the round having closed -- not about a ballot already being in.
    await expect(
      castBallot(harness.db, { roundId: roundOne.id, voterId: alan, ranking: [adasFilm] }),
    ).rejects.toBeInstanceOf(VoteError)
  })
})
