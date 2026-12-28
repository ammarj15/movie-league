/**
 * Marking a film watched, and what the database refuses to store.
 *
 * SPEC.md § Data model states three rules for `watches` and all three are constraints
 * here rather than application checks: one reaction per member per film, a reaction
 * that is never blank, and -- the one SPEC.md does not state but the shape of the table
 * implies -- a watch that cannot name one round and a film from another.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDb, type TestDb } from '../testing/pglite'
import { rejectionMessage } from '../testing/rejection'
import { profiles, submissions, watches, type RoundRow } from '../schema'
import { createLeague } from './leagues'
import { joinLeague } from './roster'
import { startSeason } from './seasons'
import { appendRound } from './rounds'
import { cacheFilm, putSubmission, type FilmInput } from './submissions'
import { listMyWatches, listRoundWatches, putWatch } from './watches'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundOne: RoundRow

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const timeZone = 'America/New_York'
const opensAt = new Date('2027-01-04T15:00:00Z')
const cachedAt = new Date('2027-01-05T00:00:00Z')
const watchedAt = new Date('2027-01-10T02:00:00Z')

const film = (overrides: Partial<FilmInput> & { tmdbId: number; title: string }): FilmInput => ({
  releaseYear: 1995,
  runtime: 170,
  overview: 'A fixture.',
  posterPath: null,
  backdropPath: null,
  director: 'Michael Mann',
  leadActor: 'Al Pacino',
  topCast: ['Al Pacino', 'Robert De Niro'],
  collectionId: null,
  collectionName: null,
  trailerKey: null,
  ...overrides,
})

const heat = film({ tmdbId: 949, title: 'Heat' })
const ronin = film({ tmdbId: 7968, title: 'Ronin', leadActor: null, topCast: [] })
const godfather = film({ tmdbId: 238, title: 'The Godfather' })

/** Somebody's pick, cached film and all. Returns the submission id a watch names. */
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
})

afterEach(async () => {
  await harness.close()
})

describe('marking a film watched', () => {
  it('stores the reaction and reads it back', async () => {
    const submissionId = await pick(id(2), heat)

    await putWatch(harness.db, {
      roundId: roundOne.id,
      userId: id(1),
      submissionId,
      reaction: 'the diner scene alone',
      now: watchedAt,
    })

    const mine = await listMyWatches(harness.db, roundOne.id, id(1))
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ submissionId, reaction: 'the diner scene alone' })
    expect(mine[0]?.createdAt.toISOString()).toBe(watchedAt.toISOString())
  })

  it('changes the reaction without moving when it was watched', async () => {
    // SPEC.md § Watch step 4: "editable until voting closes". Editing a typo an hour
    // later is not watching the film again, so `created_at` -- the only record of
    // when a member actually saw it -- stays where it was.
    const submissionId = await pick(id(2), heat)
    const first = { roundId: roundOne.id, userId: id(1), submissionId, now: watchedAt }

    await putWatch(harness.db, { ...first, reaction: 'the dinner scene alone' })
    await putWatch(harness.db, {
      ...first,
      reaction: 'the diner scene alone',
      now: new Date('2027-01-11T02:00:00Z'),
    })

    const mine = await listMyWatches(harness.db, roundOne.id, id(1))
    expect(mine).toHaveLength(1)
    expect(mine[0]?.reaction).toBe('the diner scene alone')
    expect(mine[0]?.createdAt.toISOString()).toBe(watchedAt.toISOString())
  })

  it("keeps one member's watches apart from another's", async () => {
    const submissionId = await pick(id(3), heat)
    const base = { roundId: roundOne.id, submissionId, now: watchedAt }

    await putWatch(harness.db, { ...base, userId: id(1), reaction: 'loved it' })
    await putWatch(harness.db, { ...base, userId: id(2), reaction: 'too long' })

    expect((await listMyWatches(harness.db, roundOne.id, id(1)))[0]?.reaction).toBe('loved it')
    expect((await listMyWatches(harness.db, roundOne.id, id(2)))[0]?.reaction).toBe('too long')
  })
})

describe('what the database refuses', () => {
  it('a blank reaction, which is how "I have not seen it" is said', async () => {
    // The API rejects it first, with a sentence. This is the guarantee: an empty
    // reaction row would be a watch nobody can tell from a mis-tap, and SPEC.md makes
    // the ABSENCE of a row the way to say you have not seen a film.
    const submissionId = await pick(id(2), heat)
    const message = await rejectionMessage(
      harness.db
        .insert(watches)
        .values({ roundId: roundOne.id, userId: id(1), submissionId, reaction: '   ' }),
    )

    expect(message).toMatch(/watches_reaction_not_blank/u)
  })

  it('a second reaction to the same film from the same member', async () => {
    const submissionId = await pick(id(2), heat)
    await putWatch(harness.db, {
      roundId: roundOne.id,
      userId: id(1),
      submissionId,
      reaction: 'loved it',
      now: watchedAt,
    })

    const message = await rejectionMessage(
      harness.db
        .insert(watches)
        .values({ roundId: roundOne.id, userId: id(1), submissionId, reaction: 'loved it twice' }),
    )

    expect(message).toMatch(/watches_one_per_member_per_film/u)
  })

  it('a watch naming one round and a film from another', async () => {
    // Without the composite foreign key, `round_id` is a free-text claim: a caller
    // could attach a reaction to round 2's film and file it under round 1, where
    // results night would read it. The route checks the same thing for the sake of a
    // better message; this is what makes it impossible.
    const two = await appendRound(harness.db, seasonId, {
      prompt: 'best film in one room',
      now: opensAt,
    })
    const inRoundTwo = await pick(id(2), godfather, two.id)

    const message = await rejectionMessage(
      harness.db.insert(watches).values({
        roundId: roundOne.id,
        userId: id(1),
        submissionId: inRoundTwo,
        reaction: 'wrong round',
      }),
    )

    expect(message).toMatch(/watches_submission_in_round/u)
  })

  it('a reaction to a film that is no longer in the round', async () => {
    // Withdrawal is only possible below three films, so this is reachable: two
    // members pick, one reacts to the other's film, the picker changes their mind.
    // The reaction has nothing left to attach to and goes with it.
    const submissionId = await pick(id(2), heat)
    await putWatch(harness.db, {
      roundId: roundOne.id,
      userId: id(1),
      submissionId,
      reaction: 'loved it',
      now: watchedAt,
    })

    await harness.db.delete(submissions).where(eq(submissions.id, submissionId))

    expect(await listMyWatches(harness.db, roundOne.id, id(1))).toEqual([])
  })
})

describe('every watch in a round', () => {
  it('names the member who wrote each one', async () => {
    // Read only once a round has finalised -- SPEC.md § Visibility rule 3. The shape
    // carrying a display name is why `submittersAreVisible` exists in core, and why
    // the route tests assert this never reaches a response before then.
    const heatId = await pick(id(2), heat)
    const roninId = await pick(id(3), ronin)

    await putWatch(harness.db, {
      roundId: roundOne.id,
      userId: id(1),
      submissionId: heatId,
      reaction: 'the diner scene alone',
      now: watchedAt,
    })
    await putWatch(harness.db, {
      roundId: roundOne.id,
      userId: id(2),
      submissionId: roninId,
      reaction: 'all that driving',
      now: new Date('2027-01-11T02:00:00Z'),
    })

    const all = await listRoundWatches(harness.db, roundOne.id)
    expect(all.map((watch) => [watch.displayName, watch.reaction])).toEqual([
      ['Member 1', 'the diner scene alone'],
      ['Member 2', 'all that driving'],
    ])
  })

  it('is empty for a round nobody has watched anything in', async () => {
    expect(await listRoundWatches(harness.db, roundOne.id)).toEqual([])
  })
})
