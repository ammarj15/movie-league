/**
 * Casting a ballot, and what the database refuses to store.
 *
 * SPEC.md § Data model states three rules for `votes`, and all three are constraints
 * here rather than application checks: one place per film, one film per place, and a
 * voter who may not rank their own film. The third is a **trigger** -- it spans two
 * tables, which a CHECK cannot -- and `validateBallot` in core is the half that writes
 * the sentence a member reads.
 *
 * The fourth rule is the one SPEC.md does not state as a constraint and the table
 * provides anyway: **a ballot is final**. Every valid ballot carries a rank-1 row, so a
 * second ballot always collides with `votes_one_film_per_place`. `castBallot` turns
 * that into a clean refusal; the test below proves the database would refuse it even
 * without the check.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDb, type TestDb } from '../testing/pglite'
import { rejectionMessage } from '../testing/rejection'
import { profiles, votes, type RoundRow } from '../schema'
import { createLeague } from './leagues'
import { joinLeague } from './roster'
import { startSeason } from './seasons'
import { appendRound } from './rounds'
import { cacheFilm, putSubmission, type FilmInput } from './submissions'
import { castBallot, countBallotedVoters, getMyBallot, hasVoted, VoteError } from './votes'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundOne: RoundRow

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const timeZone = 'America/New_York'
const opensAt = new Date('2027-01-04T15:00:00Z')
const cachedAt = new Date('2027-01-05T00:00:00Z')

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

/** Somebody's pick, cached film and all. Returns the submission id a vote names. */
const pick = async (userId: string, movie: FilmInput, roundId = roundOne.id): Promise<string> => {
  await cacheFilm(harness.db, movie, cachedAt)
  const row = await putSubmission(harness.db, {
    roundId,
    userId,
    tmdbId: movie.tmdbId,
    now: opensAt,
  })
  return row.id
}

/** The three films of round 1: one each, in member order. */
let mine: string
let theirs: string
let theOther: string

beforeEach(async () => {
  harness = await createTestDb()

  for (const n of [1, 2, 3]) {
    await harness.db.insert(profiles).values({ id: id(n), displayName: `Member ${n}` })
  }

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    commissionerId: id(1),
    timeZone,
    inviteCode: 'ABC234',
  })
  leagueId = league.id
  await joinLeague(harness.db, { leagueId, userId: id(2) })
  await joinLeague(harness.db, { leagueId, userId: id(3) })

  const started = await startSeason(harness.db, {
    leagueId,
    plannedRounds: 6,
    dropLowest: true,
    prompt: 'best heist movie',
    opensAt,
  })
  seasonId = started.season.id
  roundOne = started.round

  mine = await pick(id(1), heat)
  theirs = await pick(id(2), ronin)
  theOther = await pick(id(3), godfather)
})

afterEach(async () => {
  await harness.close()
})

describe('casting a ballot', () => {
  it('writes one row per ranked film, numbered from 1', async () => {
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: id(1),
      ranking: [theOther, theirs],
    })

    const ballot = await getMyBallot(harness.db, roundOne.id, id(1))
    expect(ballot.map((row) => [row.submissionId, row.rank])).toEqual([
      [theOther, 1],
      [theirs, 2],
    ])
  })

  it('stores a partial ballot, which is what a skip is', async () => {
    await castBallot(harness.db, { roundId: roundOne.id, voterId: id(1), ranking: [theirs] })

    expect(await getMyBallot(harness.db, roundOne.id, id(1))).toHaveLength(1)
  })

  it('keeps one ballot apart from another', async () => {
    await castBallot(harness.db, { roundId: roundOne.id, voterId: id(1), ranking: [theirs] })
    await castBallot(harness.db, { roundId: roundOne.id, voterId: id(2), ranking: [mine] })

    expect(await getMyBallot(harness.db, roundOne.id, id(1))).toHaveLength(1)
    expect((await getMyBallot(harness.db, roundOne.id, id(2)))[0]?.submissionId).toBe(mine)
  })

  it('refuses a second ballot, because the first was final', async () => {
    await castBallot(harness.db, { roundId: roundOne.id, voterId: id(1), ranking: [theirs] })

    await expect(
      castBallot(harness.db, { roundId: roundOne.id, voterId: id(1), ranking: [theOther] }),
    ).rejects.toBeInstanceOf(VoteError)

    // And the first one is untouched: a rejected second ballot is not a partial write.
    const ballot = await getMyBallot(harness.db, roundOne.id, id(1))
    expect(ballot.map((row) => row.submissionId)).toEqual([theirs])
  })

  it('refuses a ballot that ranks nothing', async () => {
    // It would write no rows at all, and so be indistinguishable from never voting --
    // which is the condition `voting` ends on. `validateBallot` refuses it first.
    await expect(
      castBallot(harness.db, { roundId: roundOne.id, voterId: id(1), ranking: [] }),
    ).rejects.toBeInstanceOf(VoteError)
  })

  it('writes the whole ballot or none of it', async () => {
    // The second row names a film from another round, which the composite foreign key
    // rejects. Nothing from the first row may survive it.
    const roundTwo = await appendRound(harness.db, seasonId, {
      prompt: 'best sequel',
      now: opensAt,
    })
    const elsewhere = await pick(id(2), film({ tmdbId: 111, title: 'Thief' }), roundTwo.id)

    await expect(
      castBallot(harness.db, {
        roundId: roundOne.id,
        voterId: id(1),
        ranking: [theirs, elsewhere],
      }),
    ).rejects.toThrow()

    expect(await getMyBallot(harness.db, roundOne.id, id(1))).toEqual([])
  })
})

describe('what the database refuses', () => {
  it('rejects a voter ranking their own film', async () => {
    // The trigger from migration 0006. SPEC.md § Data model: "CHECK voter_id <>
    // submission.user_id -- enforced in core + trigger".
    const message = await rejectionMessage(
      harness.db.insert(votes).values({
        roundId: roundOne.id,
        voterId: id(1),
        submissionId: mine,
        rank: 1,
      }),
    )

    expect(message).toContain('votes_not_your_own_film')
  })

  it('rejects two films in the same place', async () => {
    await harness.db
      .insert(votes)
      .values({ roundId: roundOne.id, voterId: id(1), submissionId: theirs, rank: 1 })

    const message = await rejectionMessage(
      harness.db
        .insert(votes)
        .values({ roundId: roundOne.id, voterId: id(1), submissionId: theOther, rank: 1 }),
    )

    expect(message).toContain('votes_one_film_per_place')
  })

  it('rejects one film in two places', async () => {
    await harness.db
      .insert(votes)
      .values({ roundId: roundOne.id, voterId: id(1), submissionId: theirs, rank: 1 })

    const message = await rejectionMessage(
      harness.db
        .insert(votes)
        .values({ roundId: roundOne.id, voterId: id(1), submissionId: theirs, rank: 2 }),
    )

    expect(message).toContain('votes_one_place_per_film')
  })

  it('rejects a rank below 1', async () => {
    const message = await rejectionMessage(
      harness.db
        .insert(votes)
        .values({ roundId: roundOne.id, voterId: id(1), submissionId: theirs, rank: 0 }),
    )

    expect(message).toContain('votes_rank_is_a_place')
  })

  it('rejects a vote naming one round and a film from another', async () => {
    // The composite foreign key, exactly as `watches` has one. Without it `round_id`
    // here is an unchecked claim, and a ballot cast in one round could be counted in
    // another -- where the early close and, in M8, the scoring would both read it.
    const roundTwo = await appendRound(harness.db, seasonId, {
      prompt: 'best sequel',
      now: opensAt,
    })
    const elsewhere = await pick(id(2), film({ tmdbId: 111, title: 'Thief' }), roundTwo.id)

    const message = await rejectionMessage(
      harness.db
        .insert(votes)
        .values({ roundId: roundOne.id, voterId: id(1), submissionId: elsewhere, rank: 1 }),
    )

    expect(message).toContain('votes_submission_in_round')
  })

  it('takes a ballot with the film it ranked, if that film is ever withdrawn', async () => {
    // ON DELETE CASCADE on the composite key. A withdrawal cannot happen once a round
    // has three films, so this is unreachable in a live round -- but a vote pointing at
    // a submission that no longer exists would be a row scoring could not attribute.
    await castBallot(harness.db, { roundId: roundOne.id, voterId: id(1), ranking: [theirs] })
    await harness.db.delete(votes).where(eq(votes.voterId, id(3)))

    await harness.client.query(`DELETE FROM submissions WHERE id = '${theirs}'`)

    expect(await getMyBallot(harness.db, roundOne.id, id(1))).toEqual([])
  })
})

describe('who has voted', () => {
  it('counts voters, not rows', async () => {
    // A ballot is several rows. Counting rows would close a three-member round the
    // moment one member ranked both of the other films.
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: id(1),
      ranking: [theirs, theOther],
    })

    expect(await countBallotedVoters(harness.db, roundOne.id)).toBe(1)
    expect(await hasVoted(harness.db, roundOne.id, id(1))).toBe(true)
    expect(await hasVoted(harness.db, roundOne.id, id(2))).toBe(false)
  })

  it('is zero on a round nobody has voted in', async () => {
    expect(await countBallotedVoters(harness.db, roundOne.id)).toBe(0)
  })

  it('counts each round separately', async () => {
    const roundTwo = await appendRound(harness.db, seasonId, {
      prompt: 'best sequel',
      now: opensAt,
    })
    await pick(id(1), film({ tmdbId: 111, title: 'Thief' }), roundTwo.id)
    const other = await pick(id(2), film({ tmdbId: 112, title: 'Manhunter' }), roundTwo.id)

    await castBallot(harness.db, { roundId: roundTwo.id, voterId: id(1), ranking: [other] })

    expect(await countBallotedVoters(harness.db, roundOne.id)).toBe(0)
    expect(await countBallotedVoters(harness.db, roundTwo.id)).toBe(1)
    expect(await hasVoted(harness.db, roundOne.id, id(1))).toBe(false)
  })
})
