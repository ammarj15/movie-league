/**
 * The leaderboard, the archive, and ending a season early.
 *
 * PLAN.md M8 asks for a "full-season test asserting final standings against
 * hand-computed values", and the first block here is that test: four rounds driven
 * through the real finalisation on a fake clock, with every number in the expected
 * table worked out in the comment above it rather than read off a run.
 *
 * The other two blocks are the halves M4 deferred: standings on `GET /api/leagues/:id`,
 * and `POST /api/seasons/:id/end` across the phases SPEC.md § Season lifecycle tabulates.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { asUser, atTime, getRequest, params, read, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import {
  cacheFilm,
  castBallot,
  createLeague,
  joinLeague,
  listRounds,
  profiles,
  putSubmission,
  startSeason,
  type FilmInput,
  type RoundRow,
} from '@movie-league/db'
import { GET as leagueRoute } from '@/app/api/leagues/[id]/route'
import { GET as archiveRoute } from '@/app/api/leagues/[id]/seasons/route'
import { POST as endRoute } from '@/app/api/seasons/[id]/end/route'

let harness: TestDb
let leagueId: string
let seasonId: string

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'
const stranger = '00000000-0000-4000-8000-000000000009'

const timeZone = 'America/New_York'
const start = new Date('2027-01-04T15:00:00Z')
const day = 24 * 60 * 60 * 1000

const film = (tmdbId: number, title: string): FilmInput => ({
  title,
  tmdbId,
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
})

interface StandingRowView {
  userId: string
  displayName: string
  roundScores: number[]
  droppedRoundId: string | null
  totalPoints: number
  roundWins: number
  bestRoundScore: number
  rank: number
  isChampion: boolean
}

interface StandingsView {
  seasonNumber: number
  status: string | null
  dropApplied: boolean
  countingRounds: number
  championUndecided: boolean
  rounds: { roundId: string; index: number }[]
  rows: StandingRowView[]
}

async function makeLeague(plannedRounds: number) {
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
    plannedRounds,
    dropLowest: true,
    prompt: 'round 1',
    opensAt: start,
  })
  seasonId = started.season.id
  return started.round
}

/**
 * Give a round a prompt without touching its timestamps.
 *
 * Raw SQL rather than Drizzle, because `apps/web` deliberately has no dependency on
 * `drizzle-orm` at all -- `tests/client-boundary.test.ts` is built around the app
 * never reaching the query builder directly, and a test import would be the first
 * crack in it. And not `setPrompt`, which REBASES all five timestamps: correct for a
 * commissioner writing one, wrong for a fixture that is chaining rounds and needs the
 * ones finalisation just wrote.
 */
const setPrompt = async (roundId: string, prompt: string) => {
  await harness.client.query(`UPDATE rounds SET prompt = $1 WHERE id = $2`, [prompt, roundId])
}

const currentRound = async (): Promise<RoundRow> => {
  const all = await listRounds(harness.db, seasonId)
  return all.find((round) => round.status === 'active')!
}

/**
 * One round, played out: three films, three ballots, then the read that finalises it.
 *
 * `ballots` is keyed by voter and holds the other members in the order they ranked
 * them; an absent key is a member who never voted. The films are per-round, since a
 * league may not play the same film twice.
 */
async function playRound(
  at: Date,
  ballots: Readonly<Record<string, readonly string[]>>,
): Promise<Date> {
  const round = await currentRound()
  if (round.prompt === null) {
    // A round that finalisation opened carries no prompt -- SPEC.md § Edge cases, the
    // season stalls until the commissioner writes one. Written directly rather than
    // through `setPrompt`, which would rebase the timestamps this test is chaining.
    await setPrompt(round.id, `round ${round.index}`)
  }

  const submitted = new Date(Math.max(at.getTime(), round.opensAt.getTime()) + 60_000)
  const films: Record<string, string> = {}
  for (const [index, userId] of [ada, grace, alan].entries()) {
    const movie = film(round.index * 100 + index, `Film ${round.index}-${index}`)
    await cacheFilm(harness.db, movie, submitted)
    const row = await putSubmission(harness.db, {
      roundId: round.id,
      userId,
      tmdbId: movie.tmdbId,
      now: submitted,
    })
    films[userId] = row.id
  }

  // 21 local days of watching and 4 of voting, so the clock closes the round whether
  // or not everybody voted. Round 3 below has a member who does not, which is exactly
  // the case an early-close-only fixture would silently stall on -- and a stalled
  // round means the next `playRound` submits into the same one.
  //
  // 26 fixed days rather than 25 local ones, and the margin is deliberate: a season
  // of four rounds runs past the March DST change, where a local day is 23 absolute
  // hours and 25 local days is an hour short of 25 x 24.
  const voting = new Date(submitted.getTime() + 26 * day)
  for (const [voterId, ranked] of Object.entries(ballots)) {
    if (ranked.length === 0) continue
    await castBallot(harness.db, {
      roundId: round.id,
      voterId,
      ranking: ranked.map((userId) => films[userId]!),
    })
  }

  atTime(voting)
  // The read is what finalises it. No tick, and nothing in this test writes a result.
  await leagueFor(ada)
  return voting
}

const leagueFor = async (userId: string) => {
  asUser(userId)
  const { status, body, raw } = await read(
    await leagueRoute(getRequest(), params({ id: leagueId })),
  )
  const payload = body as { standings: StandingsView | null; season: { status: string | null } }
  return { status, raw, standings: payload?.standings, season: payload?.season }
}

const archiveFor = async (userId: string) => {
  asUser(userId)
  const { status, body } = await read(await archiveRoute(getRequest(), params({ id: leagueId })))
  return {
    status,
    seasons: (
      body as {
        seasons?: {
          number: number
          status: string | null
          championIds: string[]
          standings: StandingsView | null
        }[]
      }
    )?.seasons,
  }
}

const endSeason = async (userId: string, season = seasonId) => {
  asUser(userId)
  return read(await endRoute(getRequest(), params({ id: season })))
}

const row = (standings: StandingsView, userId: string) =>
  standings.rows.find((entry) => entry.userId === userId)!

afterEach(async () => {
  await harness.close()
})

describe('a whole season, against hand-computed standings', () => {
  it('totals four rounds, drops each player’s lowest, and crowns the champion', async () => {
    await makeLeague(4)

    // Three films every round, so E = 2 and first place is worth 2. Each ballot below
    // lists the two other members in the order that voter ranked them; an empty list
    // is a member who did not vote, which costs them 2 points per skipped film.
    //
    // ROUND 1 -- everybody ranks everybody, SPEC.md worked example D exactly.
    //   Ada receives Grace's 2 + Alan's 2 = 4. Grace receives Ada's 2 + Alan's 1 = 3.
    //   Alan receives Ada's 1 + Grace's 1 = 2. No skips. Ada wins.
    //   Ada 4, Grace 3, Alan 2.
    let at = await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })

    // ROUND 2 -- the same ballots with Grace on top.
    //   Grace receives Ada's 2 + Alan's 2 = 4. Ada receives Grace's 2 + Alan's 1 = 3.
    //   Alan receives Ada's 1 + Grace's 1 = 2. Grace wins.
    //   Ada 3, Grace 4, Alan 2.
    at = await playRound(at, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [grace, ada],
    })

    // ROUND 3 -- Alan does not vote at all.
    //   He still hands 1 point to each other film, and skips both, so his penalty is
    //   4 and his score is forced to 0 for having ranked nothing.
    //   Ada receives Grace's 2 + Alan's 1 = 3. Grace receives Ada's 2 + Alan's 1 = 3.
    //   Alan receives Ada's 1 + Grace's 1 = 2, penalty 4, scored 0 (ranked nothing).
    //   Ada 3, Grace 3 -- a shared round win -- Alan 0.
    at = await playRound(at, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [],
    })

    // ROUND 4 -- Alan wins one, and Ada ranks only one film.
    //   Ada ranks Alan alone: Alan gets 2 from her, Grace gets her skipped 1.
    //   Grace ranks [Alan, Ada]: Alan 2, Ada 1. Alan ranks [Ada, Grace]: Ada 2, Grace 1.
    //   Alan receives 2 + 2 = 4. Ada receives 1 + 2 = 3, penalty 2 for one skip -> 1.
    //   Grace receives 1 + 1 = 2. Alan wins.
    //   Ada 1, Grace 2, Alan 4.
    await playRound(at, {
      [ada]: [alan],
      [grace]: [alan, ada],
      [alan]: [ada, grace],
    })

    const { standings, season } = await leagueFor(ada)

    expect(season.status).toBe('complete')
    expect(standings!.countingRounds).toBe(4)
    expect(standings!.dropApplied).toBe(true)
    expect(standings!.championUndecided).toBe(false)

    // Before the drop: Ada 4+3+3+1 = 11, Grace 3+4+3+2 = 12, Alan 2+2+0+4 = 8.
    // Each drops their lowest: Ada -1 = 10, Grace -2 = 10, Alan -0 = 8.
    expect(row(standings!, ada).roundScores).toEqual([4, 3, 3, 1])
    expect(row(standings!, grace).roundScores).toEqual([3, 4, 3, 2])
    expect(row(standings!, alan).roundScores).toEqual([2, 2, 0, 4])
    expect(row(standings!, ada).totalPoints).toBe(10)
    expect(row(standings!, grace).totalPoints).toBe(10)
    expect(row(standings!, alan).totalPoints).toBe(8)

    // Ada and Grace tie on 10. Round wins break it, and they are counted across EVERY
    // round played including the dropped one -- SPEC.md: "A round win is a matter of
    // record and is not erased by the drop." Ada won round 1 and shared round 3;
    // Grace won round 2 and shared round 3. Two each, so it goes to the highest
    // single round score: Grace's 4 in round 2 beats Ada's 4 in round 1... which is
    // also 4. Still level, so the title is SHARED.
    expect(row(standings!, ada).roundWins).toBe(2)
    expect(row(standings!, grace).roundWins).toBe(2)
    expect(row(standings!, ada).bestRoundScore).toBe(4)
    expect(row(standings!, grace).bestRoundScore).toBe(4)
    expect(
      standings!.rows.filter((entry) => entry.isChampion).map((entry) => entry.displayName),
    ).toEqual(['Ada', 'Grace'])

    // Competition ranking: a shared 1st is followed by 3rd.
    expect(standings!.rows.map((entry) => entry.rank)).toEqual([1, 1, 3])

    // The dropped round is named, not merely subtracted.
    expect(row(standings!, ada).droppedRoundId).toBe(standings!.rounds[3]!.roundId)
    expect(row(standings!, alan).droppedRoundId).toBe(standings!.rounds[2]!.roundId)
  })

  it('writes the shared title onto the season row too', async () => {
    await makeLeague(4)
    let at = await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })
    at = await playRound(at, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [grace, ada],
    })
    at = await playRound(at, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [],
    })
    await playRound(at, {
      [ada]: [alan],
      [grace]: [alan, ada],
      [alan]: [ada, grace],
    })

    const { seasons } = await archiveFor(ada)
    expect(seasons![0]!.status).toBe('complete')
    expect(new Set(seasons![0]!.championIds)).toEqual(new Set([ada, grace]))
  })
})

describe('the live leaderboard', () => {
  it('is absent until the first round finalises', async () => {
    await makeLeague(4)
    const { standings } = await leagueFor(ada)

    // Null rather than a table of noughts: nothing has been scored, which is not the
    // same claim as "everyone is level".
    expect(standings).toBeNull()
  })

  it('shows one round without dropping anything', async () => {
    await makeLeague(4)
    await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })

    const { standings } = await leagueFor(grace)
    expect(standings!.countingRounds).toBe(1)
    // SPEC.md: drop-lowest needs 3 counting rounds, and a champion needs 2. One round
    // in, the setting is on and neither applies.
    expect(standings!.dropApplied).toBe(false)
    expect(standings!.championUndecided).toBe(true)
    expect(standings!.rows.every((entry) => entry.isChampion === false)).toBe(true)
    expect(row(standings!, ada).totalPoints).toBe(4)
  })

  it('starts dropping at the third round, with no change of rule', async () => {
    // SPEC.md § Season lifecycle: "The live leaderboard uses the same rule as a final
    // standing... No separate 'provisional' scoring."
    await makeLeague(4)
    let at = await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })
    at = await playRound(at, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [grace, ada],
    })
    expect((await leagueFor(ada)).standings!.dropApplied).toBe(false)

    await playRound(at, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [],
    })

    const { standings } = await leagueFor(ada)
    expect(standings!.dropApplied).toBe(true)
    // Ada 4+3+3 = 10, less her lowest 3 = 7.
    expect(row(standings!, ada).totalPoints).toBe(7)
    // Alan 2+2+0 = 4, less his 0 = 4. The drop can take nothing off a round he
    // scored nothing in, which is the point of it being his lowest.
    expect(row(standings!, alan).totalPoints).toBe(4)
  })

  it('tells a non-member nothing at all', async () => {
    await makeLeague(4)
    await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })

    asUser(stranger)
    const { status, body } = await read(await leagueRoute(getRequest(), params({ id: leagueId })))
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })
})

describe('ending a season early', () => {
  it('is refused while the current round is watching', async () => {
    const round = await makeLeague(4)
    const submitted = new Date(round.opensAt.getTime() + 60_000)
    for (const [index, userId] of [ada, grace, alan].entries()) {
      const movie = film(900 + index, `Film ${index}`)
      await cacheFilm(harness.db, movie, submitted)
      await putSubmission(harness.db, {
        roundId: round.id,
        userId,
        tmdbId: movie.tmdbId,
        now: submitted,
      })
    }

    atTime(new Date(submitted.getTime() + 2 * day))
    const { status, body } = await endSeason(ada)

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_in_progress' })
  })

  it('is refused while the current round is voting', async () => {
    const round = await makeLeague(4)
    const submitted = new Date(round.opensAt.getTime() + 60_000)
    for (const [index, userId] of [ada, grace, alan].entries()) {
      const movie = film(900 + index, `Film ${index}`)
      await cacheFilm(harness.db, movie, submitted)
      await putSubmission(harness.db, {
        roundId: round.id,
        userId,
        tmdbId: movie.tmdbId,
        now: submitted,
      })
    }

    atTime(new Date(submitted.getTime() + 22 * day))
    const { status, body } = await endSeason(ada)

    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'round_in_progress' })
  })

  it('discards a round that is still taking films, and keeps the ones that counted', async () => {
    await makeLeague(4)
    let at = await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })
    at = await playRound(at, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [grace, ada],
    })

    // Round 3 is open and empty. SPEC.md: "scheduled, submitting, expired -- Allowed.
    // The round is discarded."
    const open = await currentRound()
    await setPrompt(open.id, 'round 3')
    atTime(new Date(at.getTime() + day))

    const { status, body } = await endSeason(ada)
    const payload = body as { season: { status: string }; standings: StandingsView }

    expect(status).toBe(200)
    expect(payload.season.status).toBe('complete')
    // Two rounds counted; the third was discarded rather than scored.
    expect(payload.standings.countingRounds).toBe(2)
    // And below the three needed for a drop, so nothing is dropped from a two-round
    // season -- SPEC.md's threshold, not a special case for ending early.
    expect(payload.standings.dropApplied).toBe(false)
    expect(row(payload.standings, ada).totalPoints).toBe(7)

    const after = await listRounds(harness.db, seasonId)
    expect(after.map((round) => round.status)).toEqual(['finalised', 'finalised', 'cancelled'])
  })

  it('abandons a season that produced fewer than two rounds', async () => {
    // SPEC.md § Season lifecycle: "Below 2 completed rounds no champion is recorded;
    // `seasons.status` becomes `abandoned`."
    await makeLeague(4)
    const at = await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })

    const open = await currentRound()
    await setPrompt(open.id, 'round 2')
    atTime(new Date(at.getTime() + day))

    const { status, body } = await endSeason(ada)
    const payload = body as { season: { status: string; championIds: string[] } }

    expect(status).toBe(200)
    expect(payload.season.status).toBe('abandoned')
    expect(payload.season.championIds).toEqual([])
  })

  it('finalises an awaiting-finalisation round first, and counts it', async () => {
    // SPEC.md § Edge cases: "Commissioner tries to end a season mid-round | ...
    // allowed while `awaiting finalisation` (that round is finalised first and
    // counts)." There was no test for this row, and M8's pre-review found it
    // answering 409 for a request that had actually succeeded: resolving the league
    // finalises the closed round, and when that is the season's LAST planned round the
    // season ends inside that call -- leaving the route to find no running season and
    // call that an error.
    //
    // So the first three rounds are played out normally and the fourth is set up but
    // never read, which is the only arrangement that reaches the bug.
    await makeLeague(4)
    let at = start
    for (let round = 0; round < 3; round++) {
      at = await playRound(at, {
        [ada]: [grace, alan],
        [grace]: [ada, alan],
        [alan]: [ada, grace],
      })
    }

    const round = await currentRound()
    await setPrompt(round.id, 'round 4')
    const submitted = new Date(Math.max(at.getTime(), round.opensAt.getTime()) + 60_000)
    const films: Record<string, string> = {}
    for (const [index, userId] of [ada, grace, alan].entries()) {
      const movie = film(700 + index, `Late ${index}`)
      await cacheFilm(harness.db, movie, submitted)
      const row = await putSubmission(harness.db, {
        roundId: round.id,
        userId,
        tmdbId: movie.tmdbId,
        now: submitted,
      })
      films[userId] = row.id
    }
    for (const [voter, ranked] of [
      [ada, [grace, alan]],
      [grace, [ada, alan]],
      [alan, [ada, grace]],
    ] as const) {
      await castBallot(harness.db, {
        roundId: round.id,
        voterId: voter,
        ranking: ranked.map((userId) => films[userId]!),
      })
    }
    // Past the voting deadline, and nothing has read the round -- so it is still
    // `active` in the database and derives as awaiting finalisation.
    atTime(new Date(submitted.getTime() + 26 * day))

    const { status, body } = await endSeason(ada)
    const payload = body as { season: { status: string }; standings: StandingsView }

    expect(status).toBe(200)
    // Four rounds counted: the fourth was finalised rather than discarded.
    expect(payload.standings.countingRounds).toBe(4)
    expect(payload.season.status).toBe('complete')
    expect(row(payload.standings, ada).roundScores).toEqual([4, 4, 4, 4])
    expect((await listRounds(harness.db, seasonId)).map((r) => r.status)).toEqual([
      'finalised',
      'finalised',
      'finalised',
      'finalised',
    ])
  })

  it('leaves a cancelled ghost when the round it finalises is not the last', async () => {
    // The same path on a round that is NOT the season's last: finalising it opens the
    // next round, and ending the season immediately cancels that. A ghost round with
    // no prompt and no films, which costs nothing -- a cancelled round does not count
    // toward season length and cannot be opened -- but it is a real row, and M9 must
    // not mail the league that it opened. Asserted rather than left to be discovered.
    await makeLeague(4)
    const at = await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })

    const round = await currentRound()
    await setPrompt(round.id, 'round 2')
    const submitted = new Date(Math.max(at.getTime(), round.opensAt.getTime()) + 60_000)
    for (const [index, userId] of [ada, grace, alan].entries()) {
      const movie = film(800 + index, `Ghost ${index}`)
      await cacheFilm(harness.db, movie, submitted)
      await putSubmission(harness.db, {
        roundId: round.id,
        userId,
        tmdbId: movie.tmdbId,
        now: submitted,
      })
    }
    atTime(new Date(submitted.getTime() + 26 * day))

    const { status, body } = await endSeason(ada)
    const payload = body as { standings: StandingsView }

    expect(status).toBe(200)
    expect(payload.standings.countingRounds).toBe(2)
    expect((await listRounds(harness.db, seasonId)).map((r) => r.status)).toEqual([
      'finalised',
      'finalised',
      'cancelled',
    ])
  })

  it('refuses a member who is not the commissioner', async () => {
    await makeLeague(4)
    const { status, body } = await endSeason(grace)

    expect(status).toBe(403)
    expect(body).toMatchObject({ error: 'forbidden' })
  })

  it('tells a non-member nothing at all', async () => {
    await makeLeague(4)
    const { status, body } = await endSeason(stranger)

    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })

  it('refuses to end a season that has already ended', async () => {
    await makeLeague(4)
    const at = await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })
    const open = await currentRound()
    await setPrompt(open.id, 'round 2')
    atTime(new Date(at.getTime() + day))
    expect((await endSeason(ada)).status).toBe(200)

    const { status, body } = await endSeason(ada)
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'no_running_season' })
  })
})

describe('the past-seasons archive', () => {
  it('lists a finished season with its table, and the one running beside it', async () => {
    await makeLeague(4)
    const at = await playRound(start, {
      [ada]: [grace, alan],
      [grace]: [ada, alan],
      [alan]: [ada, grace],
    })
    const open = await currentRound()
    await setPrompt(open.id, 'round 2')
    atTime(new Date(at.getTime() + day))
    await endSeason(ada)

    // The roster is open again now that no season is running, so a second one starts.
    await startSeason(harness.db, {
      leagueId,
      plannedRounds: 4,
      dropLowest: true,
      prompt: 'season two, round one',
      opensAt: new Date(at.getTime() + 2 * day),
    })

    const { status, seasons } = await archiveFor(grace)

    expect(status).toBe(200)
    // Newest first.
    expect(seasons!.map((season) => season.number)).toEqual([2, 1])
    expect(seasons![0]!.status).toBeNull()
    expect(seasons![0]!.standings).toBeNull()
    expect(seasons![1]!.status).toBe('abandoned')
    expect(row(seasons![1]!.standings!, ada).totalPoints).toBe(4)
  })

  it('tells a non-member nothing at all', async () => {
    await makeLeague(4)
    asUser(stranger)
    const { status, body } = await read(await archiveRoute(getRequest(), params({ id: leagueId })))

    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not_found' })
  })
})
