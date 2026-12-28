/**
 * Starting a season, and answering the one question the roster rules depend on.
 *
 * As everywhere in this package, *whether* something is allowed is decided in
 * `@movie-league/core`; what lives here is the write, plus the invariants only a
 * database can hold -- which for a season means "exactly one is running, and the
 * roster it locked was the roster at that instant".
 */

import { and, desc, eq, isNull, lte, sql } from 'drizzle-orm'
import { canStartSeason, planRound } from '@movie-league/core'
import type { Db } from '../client'
import { leagueMembers, leagues, rounds, seasons, type RoundRow, type SeasonRow } from '../schema'

/** A write refused by a rule this module owns, as opposed to one the database caught. */
export class SeasonError extends Error {
  override readonly name = 'SeasonError'
}

/**
 * Whether a season is under way, which is what locks the roster.
 *
 * SPEC.md § "Phase is derived, not stored": setup-versus-active is **derived** from
 * whether round 1 has opened, never read from a status column. `settings_locked_at` is
 * descriptive only -- it can only ever equal round 1's `opens_at`, which is what this
 * actually asks about.
 *
 * Takes `now` rather than reading a clock, so the caller's fake clock governs this the
 * same way it governs every phase. That is what lets M4 drive the locked-roster path
 * through the real routes, which M3 could only reach by mocking this function.
 */
export async function isSeasonInProgress(db: Db, leagueId: string, now: Date): Promise<boolean> {
  const [open] = await db
    .select({ id: rounds.id })
    .from(rounds)
    .innerJoin(seasons, eq(rounds.seasonId, seasons.id))
    .where(
      and(
        eq(seasons.leagueId, leagueId),
        // A finished season -- complete or abandoned -- leaves the roster open again.
        isNull(seasons.status),
        eq(rounds.index, 1),
        lte(rounds.opensAt, now),
      ),
    )
    .limit(1)

  return open !== undefined
}

export interface StartSeasonInput {
  readonly leagueId: string
  readonly plannedRounds: number
  readonly dropLowest: boolean
  /** Round 1's prompt. A round with no prompt cannot open, so a season cannot start without one. */
  readonly prompt: string
  /** When round 1 opens, and therefore when the roster and drop-lowest lock. */
  readonly opensAt: Date
}

export interface StartedSeason {
  readonly season: SeasonRow
  readonly round: RoundRow
}

/**
 * Create a season and its first round, in one transaction.
 *
 * The league row is locked first. Both preconditions this checks -- three active members,
 * and no season already running -- are races otherwise: a kick landing between the count
 * and the insert would start a season on a roster of two, and two commissioners pressing
 * start together would both read "no season yet". The lock is taken on the same row and
 * in the same order as the capacity trigger's, so the two cannot deadlock against each
 * other.
 *
 * The unique index on a running season is still the backstop. This check exists to turn
 * the common case into a sentence rather than a constraint name.
 */
export async function startSeason(db: Db, input: StartSeasonInput): Promise<StartedSeason> {
  return db.transaction(async (tx) => {
    const [league] = await tx
      .select({ id: leagues.id, timeZone: leagues.timeZone })
      .from(leagues)
      .where(eq(leagues.id, input.leagueId))
      .for('update')
      .limit(1)
    if (!league) throw new SeasonError('no such league')

    const [tally] = await tx
      .select({ activeMembers: sql<number>`count(*)::int` })
      .from(leagueMembers)
      .where(and(eq(leagueMembers.leagueId, league.id), eq(leagueMembers.status, 'active')))
    if (!canStartSeason(tally?.activeMembers ?? 0)) {
      throw new SeasonError('a season needs three active members')
    }

    const [running] = await tx
      .select({ id: seasons.id })
      .from(seasons)
      .where(and(eq(seasons.leagueId, league.id), isNull(seasons.status)))
      .limit(1)
    if (running) throw new SeasonError('this league already has a season running')

    const [previous] = await tx
      .select({ number: seasons.number })
      .from(seasons)
      .where(eq(seasons.leagueId, league.id))
      .orderBy(desc(seasons.number))
      .limit(1)

    const [season] = await tx
      .insert(seasons)
      .values({
        leagueId: league.id,
        number: (previous?.number ?? 0) + 1,
        plannedRounds: input.plannedRounds,
        dropLowest: input.dropLowest,
        // Descriptive. The derivation reads round 1's opens_at, not this.
        settingsLockedAt: input.opensAt,
      })
      .returning()
    if (!season) throw new SeasonError('the season could not be created')

    const [round] = await tx
      .insert(rounds)
      .values({
        seasonId: season.id,
        index: 1,
        prompt: input.prompt,
        ...planRound(input.opensAt, league.timeZone),
      })
      .returning()
    if (!round) throw new SeasonError('round 1 could not be created')

    return { season, round }
  })
}

/** Which league a season belongs to, for a route that was given only the season id. */
export async function getSeasonLeagueId(db: Db, seasonId: string): Promise<string | null> {
  const [season] = await db
    .select({ leagueId: seasons.leagueId })
    .from(seasons)
    .where(eq(seasons.id, seasonId))
    .limit(1)

  return season?.leagueId ?? null
}

/**
 * Every season a league has had, newest first.
 *
 * The archive reads this. Newest first because that is the order somebody looking for
 * "who won last time" wants, and the running season -- if there is one -- sorts to the
 * top of it by the same rule.
 */
export async function listSeasons(db: Db, leagueId: string): Promise<SeasonRow[]> {
  return db
    .select()
    .from(seasons)
    .where(eq(seasons.leagueId, leagueId))
    .orderBy(desc(seasons.number))
}

/** One season by id, whatever its status. */
export async function getSeason(db: Db, seasonId: string): Promise<SeasonRow | null> {
  const [season] = await db.select().from(seasons).where(eq(seasons.id, seasonId)).limit(1)
  return season ?? null
}

/** The league's running season, if it has one. */
export async function getRunningSeason(db: Db, leagueId: string): Promise<SeasonRow | null> {
  const [season] = await db
    .select()
    .from(seasons)
    .where(and(eq(seasons.leagueId, leagueId), isNull(seasons.status)))
    .limit(1)

  return season ?? null
}
