/**
 * The film cache, and one member's pick for one round.
 *
 * Two of the three rules SPEC.md § Submit states are database constraints here rather
 * than application checks -- one film each, and no duplicate inside a round -- so the
 * tests ask the database to refuse them, not our reimplementation of it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDb, type TestDb } from '../testing/pglite'
import { rejectionMessage } from '../testing/rejection'
import { profiles, rounds, seasons, submissions, type RoundRow } from '../schema'
import { createLeague } from './leagues'
import { joinLeague } from './roster'
import { startSeason } from './seasons'
import { appendRound, cancelRound, getSubmissionTimes, resolveCurrentRound } from './rounds'
import {
  cacheFilm,
  getFilm,
  listPlayedTmdbIds,
  listRoundSubmissions,
  putSubmission,
  withdrawSubmission,
  type FilmInput,
} from './submissions'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundOne: RoundRow

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const timeZone = 'America/New_York'
const opensAt = new Date('2027-01-04T15:00:00Z')

/** One instant for every cache write, so `cached_at` is never the real clock. */
const cachedAt = new Date('2027-01-05T00:00:00Z')

/** 30 local days past round 1's deadline of 2027-01-07 20:00 local. */
const backstop = new Date('2027-02-07T01:00:00Z')

const heat: FilmInput = {
  tmdbId: 949,
  title: 'Heat',
  releaseYear: 1995,
  runtime: 170,
  overview: 'A group of high-end professional thieves start to feel the heat.',
  posterPath: '/umSVjVdbVwtx5ryCA2QXL44Dnqq.jpg',
  backdropPath: '/pfnKVvhnBjEGjcU5xbCSR5MGNjI.jpg',
  director: 'Michael Mann',
  leadActor: 'Al Pacino',
  topCast: ['Al Pacino', 'Robert De Niro', 'Val Kilmer'],
  collectionId: null,
  collectionName: null,
  trailerKey: 'I4Lro0bPgt8',
}

const godfather: FilmInput = {
  ...heat,
  tmdbId: 238,
  title: 'The Godfather',
  releaseYear: 1972,
  director: 'Francis Ford Coppola',
  leadActor: 'Marlon Brando',
  topCast: ['Marlon Brando', 'Al Pacino', 'James Caan'],
  collectionId: 230,
  collectionName: 'The Godfather Collection',
}

const ronin: FilmInput = {
  ...heat,
  tmdbId: 7968,
  title: 'Ronin',
  releaseYear: 1998,
  director: 'John Frankenheimer',
  leadActor: 'Robert De Niro',
  topCast: ['Robert De Niro', 'Jean Reno', 'Natascha McElhone'],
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

const submit = (userId: string, film: FilmInput, now: Date) =>
  putSubmission(harness.db, { roundId: roundOne.id, userId, tmdbId: film.tmdbId, now })

describe('the film cache', () => {
  it('stores a film and reads it back', async () => {
    await cacheFilm(harness.db, heat, cachedAt)

    const found = await getFilm(harness.db, 949)
    expect(found).toMatchObject({ tmdbId: 949, title: 'Heat', director: 'Michael Mann' })
  })

  it('is null for a film nobody has looked up', async () => {
    expect(await getFilm(harness.db, 949)).toBeNull()
  })

  it('refreshes an existing film rather than failing on its primary key', async () => {
    // TMDB data changes -- a trailer is added, a runtime is corrected. Caching the
    // same film twice has to be an update, because every submission of it goes
    // through this call.
    await cacheFilm(harness.db, { ...heat, runtime: 170, trailerKey: null }, cachedAt)
    await cacheFilm(harness.db, { ...heat, runtime: 171, trailerKey: 'abc' }, cachedAt)

    const found = await getFilm(harness.db, 949)
    expect(found).toMatchObject({ runtime: 171, trailerKey: 'abc' })
  })

  it('writes cached_at from the clock it was given, not the real one', async () => {
    // The column a cache-ageing rule will read, so it has to be reachable from a test.
    await cacheFilm(harness.db, heat, cachedAt)
    expect((await getFilm(harness.db, 949))?.cachedAt.toISOString()).toBe(cachedAt.toISOString())

    const later = new Date('2027-03-01T00:00:00Z')
    await cacheFilm(harness.db, { ...heat, runtime: 171 }, later)
    expect((await getFilm(harness.db, 949))?.cachedAt.toISOString()).toBe(later.toISOString())
  })

  it('refuses a collection id with no name, and a name with no id', async () => {
    // The overlap warning names the collection, so a row that carries one without
    // the other would produce a warning with nothing to say.
    expect(
      await rejectionMessage(cacheFilm(harness.db, { ...heat, collectionId: 230 }, cachedAt)),
    ).toContain('films_collection_id_matches_name')
    expect(
      await rejectionMessage(
        cacheFilm(harness.db, { ...heat, collectionName: 'The Godfather Collection' }, cachedAt),
      ),
    ).toContain('films_collection_id_matches_name')
  })

  it('refuses a lead actor who is not the first name in the billed cast', async () => {
    // One fact in two columns: `lead_actor` is what the overlap warning compares and
    // `top_cast` is what the film card lists. If a refresh could move one without the
    // other, a member could be warned that a film "also stars" somebody the card
    // beside it does not mention.
    expect(
      await rejectionMessage(
        cacheFilm(harness.db, { ...heat, topCast: ['Robert De Niro', 'Al Pacino'] }, cachedAt),
      ),
    ).toContain('films_lead_actor_is_top_billed')

    expect(
      await rejectionMessage(cacheFilm(harness.db, { ...heat, topCast: [] }, cachedAt)),
    ).toContain('films_lead_actor_is_top_billed')
  })

  it('accepts a film TMDB credits nobody for', async () => {
    // Null lead actor beside an empty cast is the other pairing the CHECK allows,
    // and it is common: TMDB has no cast at all for plenty of older films.
    await cacheFilm(harness.db, { ...heat, leadActor: null, topCast: [] }, cachedAt)
    expect(await getFilm(harness.db, 949)).toMatchObject({ leadActor: null, topCast: [] })
  })
})

describe('putting a submission', () => {
  it('writes one film for one member', async () => {
    await cacheFilm(harness.db, heat, cachedAt)
    const row = await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))

    expect(row).toMatchObject({ roundId: roundOne.id, userId: id(1), tmdbId: 949 })
    expect(row.createdAt.toISOString()).toBe('2027-01-05T12:00:00.000Z')
  })

  it('changes a pick in place, keeping the moment the member first submitted', async () => {
    // SPEC.md § Submit: "Member can change their pick freely until submissions
    // close." created_at is what the phase function orders by and what the extension
    // rule keys on -- a member swapping films must not look like a new arrival, or
    // changing your mind would push the round's close out.
    await cacheFilm(harness.db, heat, cachedAt)
    await cacheFilm(harness.db, ronin, cachedAt)

    const first = await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))
    const changed = await submit(id(1), ronin, new Date('2027-01-06T12:00:00Z'))

    expect(changed.id).toBe(first.id)
    expect(changed.tmdbId).toBe(7968)
    expect(changed.createdAt.toISOString()).toBe('2027-01-05T12:00:00.000Z')
    expect(changed.updatedAt.toISOString()).toBe('2027-01-06T12:00:00.000Z')

    const rows = await harness.db
      .select()
      .from(submissions)
      .where(eq(submissions.roundId, roundOne.id))
    expect(rows).toHaveLength(1)
  })

  it('refuses the same film from two members in one round', async () => {
    // SPEC.md § Edge cases: "Two people pick the same film | Second is blocked at
    // submit time." The API says so politely; the database makes it impossible.
    await cacheFilm(harness.db, heat, cachedAt)
    await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))

    expect(await rejectionMessage(submit(id(2), heat, new Date('2027-01-05T13:00:00Z')))).toContain(
      'submissions_one_film_per_round',
    )
  })

  it('allows the same film in two different rounds of different leagues', async () => {
    await cacheFilm(harness.db, heat, cachedAt)
    await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))

    const other = await createLeague(harness.db, {
      name: 'Sunday Matinee',
      commissionerId: id(2),
      timeZone,
      inviteCode: 'XYZ789',
    })
    await joinLeague(harness.db, { leagueId: other.id, userId: id(1) })
    await joinLeague(harness.db, { leagueId: other.id, userId: id(3) })
    const started = await startSeason(harness.db, {
      leagueId: other.id,
      plannedRounds: 4,
      dropLowest: false,
      prompt: 'best film about a heist',
      opensAt,
    })

    const row = await putSubmission(harness.db, {
      roundId: started.round.id,
      userId: id(2),
      tmdbId: 949,
      now: new Date('2027-01-05T14:00:00Z'),
    })
    expect(row.tmdbId).toBe(949)
  })

  it('refuses a film that has never been cached', async () => {
    // The foreign key to `films` is what guarantees every submission can be
    // rendered. A pick always arrives through the TMDB proxy, which caches first.
    expect(await rejectionMessage(submit(id(1), heat, new Date('2027-01-05T12:00:00Z')))).toContain(
      'submissions_tmdb_id_films_tmdb_id_fk',
    )
  })
})

describe('withdrawing a submission', () => {
  it('removes the row', async () => {
    await cacheFilm(harness.db, heat, cachedAt)
    await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))

    expect(await withdrawSubmission(harness.db, roundOne.id, id(1))).toBe('withdrawn')
    expect(await getSubmissionTimes(harness.db, roundOne.id)).toEqual([])
  })

  it('reports nothing removed when there was nothing to remove', async () => {
    expect(await withdrawSubmission(harness.db, roundOne.id, id(1))).toBe('no_submission')
  })

  it('refuses once the round has reached three films, inside the lock', async () => {
    // Not merely the route's rule. The route checks it first for a better message, but
    // a third film committing between that check and this delete would otherwise drop
    // a round that had just reached three -- and early-closed into `watching` -- back
    // to two films and back into `submitting`, with the lineup already revealed.
    // SPEC.md calls "a submission cannot be withdrawn once the round has three" one of
    // the three facts that make the early close monotone.
    await cacheFilm(harness.db, heat, cachedAt)
    await cacheFilm(harness.db, godfather, cachedAt)
    await cacheFilm(harness.db, ronin, cachedAt)
    await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))
    await submit(id(2), godfather, new Date('2027-01-05T13:00:00Z'))
    await submit(id(3), ronin, new Date('2027-01-05T14:00:00Z'))

    expect(await withdrawSubmission(harness.db, roundOne.id, id(1))).toBe('round_full')
    expect(await getSubmissionTimes(harness.db, roundOne.id)).toHaveLength(3)
  })

  it('frees the film for someone else in the same round', async () => {
    await cacheFilm(harness.db, heat, cachedAt)
    await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))
    await withdrawSubmission(harness.db, roundOne.id, id(1))

    const row = await submit(id(2), heat, new Date('2027-01-05T13:00:00Z'))
    expect(row.userId).toBe(id(2))
  })
})

describe('when each submission arrived', () => {
  it('is empty for a round nobody has submitted to', async () => {
    expect(await getSubmissionTimes(harness.db, roundOne.id)).toEqual([])
  })

  it('is every submission ordered by when it was created', async () => {
    // Timestamps, not a count -- SPEC.md § "Phase is derived": the extension rule
    // needs to know WHEN the third film arrived, and the early close needs to know
    // when the last one did.
    await cacheFilm(harness.db, heat, cachedAt)
    await cacheFilm(harness.db, godfather, cachedAt)
    await cacheFilm(harness.db, ronin, cachedAt)

    await submit(id(2), godfather, new Date('2027-01-05T18:00:00Z'))
    await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))
    await submit(id(3), ronin, new Date('2027-01-06T09:00:00Z'))

    expect((await getSubmissionTimes(harness.db, roundOne.id)).map((d) => d.toISOString())).toEqual(
      ['2027-01-05T12:00:00.000Z', '2027-01-05T18:00:00.000Z', '2027-01-06T09:00:00.000Z'],
    )
  })

  it('does not move when a member changes their pick', async () => {
    await cacheFilm(harness.db, heat, cachedAt)
    await cacheFilm(harness.db, ronin, cachedAt)
    await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))
    await submit(id(1), ronin, new Date('2027-01-07T12:00:00Z'))

    expect((await getSubmissionTimes(harness.db, roundOne.id)).map((d) => d.toISOString())).toEqual(
      ['2027-01-05T12:00:00.000Z'],
    )
  })
})

describe('the lineup of a round', () => {
  it('is every submission with the film it names', async () => {
    await cacheFilm(harness.db, heat, cachedAt)
    await cacheFilm(harness.db, godfather, cachedAt)
    await submit(id(1), heat, new Date('2027-01-05T12:00:00Z'))
    await submit(id(2), godfather, new Date('2027-01-05T18:00:00Z'))

    const lineup = await listRoundSubmissions(harness.db, roundOne.id)

    expect(lineup).toHaveLength(2)
    expect(lineup[0]).toMatchObject({ userId: id(1), film: { title: 'Heat' } })
    expect(lineup[1]).toMatchObject({ userId: id(2), film: { title: 'The Godfather' } })
  })

  it('is ordered by when each arrived, not by who submitted', async () => {
    await cacheFilm(harness.db, heat, cachedAt)
    await cacheFilm(harness.db, godfather, cachedAt)
    await submit(id(3), godfather, new Date('2027-01-05T12:00:00Z'))
    await submit(id(1), heat, new Date('2027-01-05T18:00:00Z'))

    const lineup = await listRoundSubmissions(harness.db, roundOne.id)
    expect(lineup.map((row) => row.tmdbId)).toEqual([238, 949])
  })
})

describe('what the league has already played', () => {
  const playIn = async (round: RoundRow, film: FilmInput, userId: string) => {
    await cacheFilm(harness.db, film, cachedAt)
    await putSubmission(harness.db, {
      roundId: round.id,
      userId,
      tmdbId: film.tmdbId,
      now: new Date('2027-01-05T12:00:00Z'),
    })
  }

  it('is empty for a league on its first round', async () => {
    expect(await listPlayedTmdbIds(harness.db, leagueId, roundOne.id)).toEqual([])
  })

  it('never includes the round being submitted to', async () => {
    // Otherwise every member's own pick would block their own change of mind, and
    // the in-round duplicate rule -- which has its own, clearer message -- would
    // never be reached.
    await playIn(roundOne, heat, id(1))

    expect(await listPlayedTmdbIds(harness.db, leagueId, roundOne.id)).toEqual([])
  })

  it('includes a film played in an earlier round of the same season', async () => {
    const two = await appendRound(harness.db, seasonId, {
      prompt: 'best film set in one room',
      now: opensAt,
    })
    await playIn(roundOne, heat, id(1))

    expect(await listPlayedTmdbIds(harness.db, leagueId, two.id)).toEqual([949])
  })

  it('includes a film played in an earlier season', async () => {
    await playIn(roundOne, heat, id(1))
    await harness.db.update(rounds).set({ status: 'finalised' }).where(eq(rounds.id, roundOne.id))
    await harness.db
      .update(seasons)
      .set({ status: 'complete', endedAt: new Date('2027-03-01T00:00:00Z') })
      .where(eq(seasons.id, seasonId))

    const second = await startSeason(harness.db, {
      leagueId,
      plannedRounds: 4,
      dropLowest: false,
      prompt: 'best sequel',
      opensAt: new Date('2027-03-02T15:00:00Z'),
    })

    expect(await listPlayedTmdbIds(harness.db, leagueId, second.round.id)).toEqual([949])
  })

  it('does not include a film from a cancelled round', async () => {
    // A cancelled round never happened: it scores nothing and does not count toward
    // season length. Holding its picks against the league would punish members for
    // a round the commissioner threw away.
    await playIn(roundOne, heat, id(1))
    const { replacement } = await cancelRound(
      harness.db,
      roundOne.id,
      new Date('2027-01-06T00:00:00Z'),
    )

    expect(await listPlayedTmdbIds(harness.db, leagueId, replacement.id)).toEqual([])
  })

  it('does not include a film from a round that expired and was replaced', async () => {
    // The other half of the same rule, and the half the comment on `listPlayedTmdbIds`
    // leans on: an expired round is recognised by something standing in for it. A round
    // that never found three films must not cost its member the film they picked.
    //
    // Note what this also shows: the replacement is materialised LAZILY, so the film is
    // released by the first request that needs the league's current round, not by the
    // instant of expiry. `resolveCurrentRound` is that request here, as it is in the app.
    await playIn(roundOne, heat, id(1))

    const current = await resolveCurrentRound(harness.db, leagueId, backstop)
    expect(current?.round.replacesRoundId).toBe(roundOne.id)
    expect(await listPlayedTmdbIds(harness.db, leagueId, current!.round.id)).toEqual([])
  })

  it('does not include a film from another league', async () => {
    const other = await createLeague(harness.db, {
      name: 'Sunday Matinee',
      commissionerId: id(2),
      timeZone,
      inviteCode: 'XYZ789',
    })
    await joinLeague(harness.db, { leagueId: other.id, userId: id(1) })
    await joinLeague(harness.db, { leagueId: other.id, userId: id(3) })
    const started = await startSeason(harness.db, {
      leagueId: other.id,
      plannedRounds: 4,
      dropLowest: false,
      prompt: 'best heist',
      opensAt,
    })
    await playIn(started.round, heat, id(2))

    expect(await listPlayedTmdbIds(harness.db, leagueId, roundOne.id)).toEqual([])
  })

  it('reports each film once however often it was played', async () => {
    const two = await appendRound(harness.db, seasonId, { prompt: 'another', now: opensAt })
    const three = await appendRound(harness.db, seasonId, { prompt: 'and another', now: opensAt })
    await playIn(roundOne, heat, id(1))
    await playIn(two, heat, id(2))

    expect(await listPlayedTmdbIds(harness.db, leagueId, three.id)).toEqual([949])
  })
})
