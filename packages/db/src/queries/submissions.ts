/**
 * The film cache, and the writes that put one member's pick in one round.
 *
 * Whether a pick is *allowed* is decided by `decideSubmission` in `@movie-league/core`;
 * what lives here is the write, plus the two rules only the database can hold against a
 * race -- one film per member, and no two members on the same film.
 */

import { and, asc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import { canWithdrawSubmission } from '@movie-league/core'
import type { Db } from '../client'
import {
  films,
  profiles,
  rounds,
  seasons,
  submissions,
  type FilmRow,
  type SubmissionRow,
} from '../schema'

/** A write refused by a rule this module owns, as opposed to one the database caught. */
export class SubmissionError extends Error {
  override readonly name = 'SubmissionError'
}

/** Everything we keep about a film. Every field comes from TMDB except the id's meaning. */
export interface FilmInput {
  readonly tmdbId: number
  readonly title: string
  readonly releaseYear: number | null
  readonly runtime: number | null
  readonly overview: string
  readonly posterPath: string | null
  readonly backdropPath: string | null
  readonly director: string | null
  readonly leadActor: string | null
  /**
   * TMDB's billed cast, capped at `castCachedPerFilm`. `leadActor` is its first entry
   * and the CHECK `films_lead_actor_is_top_billed` keeps the two from disagreeing --
   * one is a rule's input and the other is a card's content, but they are one fact.
   */
  readonly topCast: readonly string[]
  readonly collectionId: number | null
  readonly collectionName: string | null
  readonly trailerKey: string | null
}

/**
 * Write a film into the cache, or refresh the one that is there.
 *
 * An upsert rather than an insert because TMDB's data moves -- a trailer appears, a
 * runtime is corrected, a cast is filled in. The route reaches this a second time for
 * the same film only once `filmCacheIsStale` says so; before M6 it never did, and the
 * conflict branch was reachable in production only by two members racing on one
 * uncached film. `cached_at` is what that staleness rule reads.
 *
 * `now` is a parameter, like every other write in this package. `cached_at` is the
 * column a cache-ageing rule will read, and a `new Date()` here would be the one write
 * in the app the fake clock could not reach.
 */
export async function cacheFilm(db: Db, film: FilmInput, now: Date): Promise<FilmRow> {
  const values = { ...film, topCast: [...film.topCast], cachedAt: now }

  const [row] = await db
    .insert(films)
    .values(values)
    .onConflictDoUpdate({ target: films.tmdbId, set: values })
    .returning()
  if (!row) throw new SubmissionError('the film could not be cached')

  return row
}

export async function getFilm(db: Db, tmdbId: number): Promise<FilmRow | null> {
  const [row] = await db.select().from(films).where(eq(films.tmdbId, tmdbId)).limit(1)
  return row ?? null
}

export interface SubmissionWithFilm extends SubmissionRow {
  readonly film: FilmRow
}

/**
 * Every film in a round, oldest first, with the film each one names.
 *
 * It carries `user_id`, because the rules need it -- a member's own pick is excluded
 * from the overlap check, and finalisation attributes scores. **No route may return
 * this shape before a round finalises.** SPEC.md § Visibility rule 2 makes that a
 * security property: a player who can identify the leader's film and rank it last
 * lifts their title chances from 29.4% to 36.1%.
 */
export async function listRoundSubmissions(db: Db, roundId: string): Promise<SubmissionWithFilm[]> {
  const rows = await db
    .select({ submission: submissions, film: films })
    .from(submissions)
    .innerJoin(films, eq(submissions.tmdbId, films.tmdbId))
    .where(eq(submissions.roundId, roundId))
    .orderBy(asc(submissions.createdAt))

  return rows.map((row) => ({ ...row.submission, film: row.film }))
}

/** Who picked what, with no film attached: the two columns a ballot is checked against. */
export interface SubmissionOwner {
  readonly id: string
  readonly userId: string
}

/**
 * Every submission in a round as `(id, user_id)`, for the rules that need to know whose
 * film is whose.
 *
 * **No route may return this shape, at any phase**, for the same reason
 * `listRoundSubmissions` says so: it is the whole film-to-member mapping SPEC.md
 * § Visibility rule 2 exists to hide. `validateBallot` reads it to answer "is this your
 * own film", and what leaves the process is a refusal code.
 *
 * It exists beside `listRoundSubmissions` rather than reusing it because a ballot check
 * has no use for the film join: a five-film round would otherwise fetch five cached
 * films, with their overviews and their casts, to compare five uuids.
 */
export async function listSubmissionOwners(db: Db, roundId: string): Promise<SubmissionOwner[]> {
  return db
    .select({ id: submissions.id, userId: submissions.userId })
    .from(submissions)
    .where(eq(submissions.roundId, roundId))
    .orderBy(asc(submissions.createdAt))
}

/** One member's pick in one round, with its film. Null when they have not picked. */
export async function getMySubmission(
  db: Db,
  roundId: string,
  userId: string,
): Promise<SubmissionWithFilm | null> {
  const [row] = await db
    .select({ submission: submissions, film: films })
    .from(submissions)
    .innerJoin(films, eq(submissions.tmdbId, films.tmdbId))
    .where(and(eq(submissions.roundId, roundId), eq(submissions.userId, userId)))
    .limit(1)

  return row ? { ...row.submission, film: row.film } : null
}

export interface PutSubmissionInput {
  readonly roundId: string
  readonly userId: string
  readonly tmdbId: number
  readonly now: Date
}

/**
 * Create or change a member's pick.
 *
 * The conflict target is `(round_id, user_id)` -- a member has one pick, and changing
 * it is an update to that row. `created_at` is deliberately NOT in the update set: the
 * phase function orders by it, so a member swapping films must not look like a new
 * arrival and push the round's close out.
 *
 * The other unique, `(round_id, tmdb_id)`, is left to raise. Two members picking the
 * same film is a rule with a sentence attached, and the route has already checked it;
 * this is the backstop for the two of them pressing submit in the same instant.
 */
export async function putSubmission(db: Db, input: PutSubmissionInput): Promise<SubmissionRow> {
  const [row] = await db
    .insert(submissions)
    .values({
      roundId: input.roundId,
      userId: input.userId,
      tmdbId: input.tmdbId,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .onConflictDoUpdate({
      target: [submissions.roundId, submissions.userId],
      set: { tmdbId: input.tmdbId, updatedAt: input.now },
    })
    .returning()
  if (!row) throw new SubmissionError('the submission could not be written')

  return row
}

export type WithdrawOutcome = 'withdrawn' | 'no_submission' | 'round_full'

/**
 * Take a member's pick back out of a round.
 *
 * The count and the delete are **one transaction behind a row lock on the round**,
 * which is the whole point of this function existing rather than a bare DELETE. The
 * route checks the same rule first, for a better message; but a third film committing
 * between that check and this delete would otherwise drop a round that had just reached
 * three back to two -- and in a league of three that means a round which had early-
 * closed into `watching`, lineup revealed, deriving as `submitting` again.
 *
 * SPEC.md § "It is monotone, like everything else here" names "a submission cannot be
 * withdrawn once the round has three" as one of the three facts that make the early
 * close as stable as a stored timestamp. A check-then-delete does not provide it.
 *
 * The lock is taken on `rounds`, not on `submissions`: the thing being protected is a
 * property of the round, and a concurrent INSERT has no row here to lock.
 */
export async function withdrawSubmission(
  db: Db,
  roundId: string,
  userId: string,
): Promise<WithdrawOutcome> {
  return db.transaction(async (tx) => {
    const [round] = await tx
      .select({ id: rounds.id })
      .from(rounds)
      .where(eq(rounds.id, roundId))
      .for('update')
      .limit(1)
    if (!round) return 'no_submission'

    const inRound = await countSubmissions(tx, roundId)
    if (!canWithdrawSubmission(inRound)) return 'round_full'

    const removed = await tx
      .delete(submissions)
      .where(and(eq(submissions.roundId, roundId), eq(submissions.userId, userId)))
      .returning({ id: submissions.id })

    return removed.length > 0 ? 'withdrawn' : 'no_submission'
  })
}

/**
 * Every film this league has already played, across every season.
 *
 * SPEC.md § Edge cases: "Film already used in an earlier round | Blocked, league-wide,
 * across all seasons."
 *
 * Two kinds of round are excluded, by the same predicate `countCountingRounds` uses: a
 * cancelled one, and one something else stands in for. Neither happened. A round the
 * commissioner threw away, or one that never found three films, must not cost its
 * members the films they picked for it.
 *
 * "Something stands in for it" is how an **expired** round is recognised, and it is not
 * quite the same thing: the replacement is materialised lazily, so between a round
 * expiring and the first request that needs the league's current round, its films are
 * still counted as played. The window is narrow -- nobody can reach the replacement
 * round's id without having gone through `resolveCurrentRound`, which materialises it --
 * but it is a window, and the honest statement is "replaced", not "expired".
 *
 * The round being submitted to is excluded too. Otherwise a member's own pick would
 * block their own change of mind, and the in-round duplicate rule -- which has a
 * clearer message and a different meaning -- would never be reached.
 */
export async function listPlayedTmdbIds(
  db: Db,
  leagueId: string,
  exceptRoundId: string,
): Promise<number[]> {
  const replaced = db
    .select({ id: rounds.replacesRoundId })
    .from(rounds)
    .innerJoin(seasons, eq(rounds.seasonId, seasons.id))
    .where(and(eq(seasons.leagueId, leagueId), isNotNull(rounds.replacesRoundId)))

  const rows = await db
    .selectDistinct({ tmdbId: submissions.tmdbId })
    .from(submissions)
    .innerJoin(rounds, eq(submissions.roundId, rounds.id))
    .innerJoin(seasons, eq(rounds.seasonId, seasons.id))
    .where(
      and(
        eq(seasons.leagueId, leagueId),
        ne(rounds.id, exceptRoundId),
        ne(rounds.status, 'cancelled'),
        sql`${rounds.id} NOT IN ${replaced}`,
      ),
    )
    .orderBy(asc(submissions.tmdbId))

  return rows.map((row) => row.tmdbId)
}

/**
 * Just the tmdb ids in a round, ascending.
 *
 * For callers that need to know whether a film is in a round and nothing else -- the
 * where-to-watch route is the case. `listRoundSubmissions` would answer too, but it
 * joins `films` and carries `user_id`, and a route that has no business with either
 * should not be holding both to ask a yes-or-no question.
 */
export async function listRoundTmdbIds(db: Db, roundId: string): Promise<number[]> {
  const rows = await db
    .select({ tmdbId: submissions.tmdbId })
    .from(submissions)
    .where(eq(submissions.roundId, roundId))
    .orderBy(asc(submissions.tmdbId))

  return rows.map((row) => row.tmdbId)
}

/** How many films are in a round. The withdrawal rule and the UI both ask. */
export async function countSubmissions(db: Db, roundId: string): Promise<number> {
  const [tally] = await db
    .select({ films: sql<number>`count(*)::int` })
    .from(submissions)
    .where(eq(submissions.roundId, roundId))

  return tally?.films ?? 0
}

export interface SubmitterName {
  readonly submissionId: string
  readonly userId: string
  readonly displayName: string
}

/**
 * Who picked what, by name.
 *
 * **Finalised rounds only.** SPEC.md § Visibility rule 2 makes submitter identity a
 * security property until `round_results` is written, and `submittersAreVisible` in
 * core is the predicate a caller must ask first. It is a separate function from
 * `listRoundSubmissions` rather than a join added to it for exactly that reason: the
 * lineup every member reads during `watching` goes through the other one, and the two
 * shapes should not be one copy-paste apart.
 */
export async function listRoundSubmitters(db: Db, roundId: string): Promise<SubmitterName[]> {
  const rows = await db
    .select({
      submissionId: submissions.id,
      userId: submissions.userId,
      displayName: profiles.displayName,
    })
    .from(submissions)
    .innerJoin(profiles, eq(submissions.userId, profiles.id))
    .where(eq(submissions.roundId, roundId))

  return rows
}

/** The films named by a set of tmdb ids, for the overlap check. */
export async function listFilms(db: Db, tmdbIds: readonly number[]): Promise<FilmRow[]> {
  if (tmdbIds.length === 0) return []
  return db
    .select()
    .from(films)
    .where(inArray(films.tmdbId, [...tmdbIds]))
}
