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
  /**
   * Prompts for rounds 2 onwards, in order, as far ahead as the commissioner cared to
   * think. Short is fine and empty is fine: the queue runs out, and from there the
   * season behaves exactly as it did before beta -- each round arrives unworded and
   * SPEC.md's daily `prompt_needed` nudge asks for one.
   */
  readonly laterPrompts?: readonly string[]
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
        // Round 1's prompt is NOT in the queue: it is written onto the round below,
        // because round 1 exists. The queue holds only prompts with no round to be on
        // yet, so its head is always the next round to be materialised.
        plannedPrompts: [...(input.laterPrompts ?? [])],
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

/**
 * What a call to `setPlannedPrompts` did.
 *
 * A result rather than three exception types, which is `FinaliseOutcome`'s shape in
 * `results.ts` and for the same reason: all four of these are ordinary answers a caller
 * has to render differently, and only one of them is success. Throwing `SeasonError` for
 * every one of them made a route catch the class and guess -- so a season deleted under
 * a request came back as "the rounds ahead changed", which is a sentence about something
 * that did not happen.
 */
export type SetPlannedPromptsResult =
  | { readonly outcome: 'saved'; readonly season: SeasonRow }
  | { readonly outcome: 'moved_on' }
  | { readonly outcome: 'season_over' }
  | { readonly outcome: 'no_such_season' }

/**
 * Rewrite a season's queue of prompts for rounds that do not exist yet.
 *
 * The whole queue at once rather than one entry, because that is the edit a
 * commissioner actually makes: they are looking at a list of the rest of the season and
 * moving things around in it. A per-index write would need an index to be stable, and
 * it is not -- every finalisation pops the head and shifts everything down by one.
 *
 * **Only the unwritten rounds.** A round that exists has its own `prompt` column and is
 * changed through `setPrompt`, which rebases its timestamps; this touches nothing that
 * has a round, so it cannot rewrite the question a member has already submitted an
 * answer to.
 */
export async function setPlannedPrompts(
  db: Db,
  seasonId: string,
  prompts: readonly string[],
  /**
   * The queue the editor was looking at when they started.
   *
   * **A compare-and-swap, not a blind write, and this is the hazard it closes.**
   * `takeNextPrompt` pops the head whenever a round is written -- and finalisation is
   * lazy, so it fires on any member's page load, at any moment. A commissioner whose
   * page rendered `['b', 'c']` a minute ago, and who presses Save after round N+1 has
   * taken `'b'`, would write `['b', 'c']` back over `['c']` and hand the league a
   * prompt it has just played. That is precisely the "skip a prompt and shift every
   * later round's by one" corruption `takeNextPrompt`'s row lock exists to prevent,
   * arriving through the one door a row lock cannot cover: a stale client.
   *
   * Undetectable afterwards, too, because every prompt is a plausible prompt for every
   * round. So the caller sends what it believes is there, and a mismatch is refused.
   */
  expected: readonly string[],
): Promise<SetPlannedPromptsResult> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ plannedPrompts: seasons.plannedPrompts, status: seasons.status })
      .from(seasons)
      .where(eq(seasons.id, seasonId))
      .for('update')
      .limit(1)
    if (!current) return { outcome: 'no_such_season' as const }

    // Re-checked HERE, under the lock, and not only in the route. The route reads the
    // season in a different transaction, so a season ending in between would let a
    // queue be written onto a finished one -- the same check-then-write hazard
    // `endSeasonEarly` re-derives its phases under a lock to avoid. The empty-queue
    // case is the one that slips past the compare-and-swap below, since `[]` still
    // matches `[]` after `endSeasonRow` has blanked it.
    if (current.status !== null) return { outcome: 'season_over' as const }

    const same =
      current.plannedPrompts.length === expected.length &&
      current.plannedPrompts.every((one, at) => one === expected[at])
    if (!same) return { outcome: 'moved_on' as const }

    const [season] = await tx
      .update(seasons)
      .set({ plannedPrompts: [...prompts] })
      .where(eq(seasons.id, seasonId))
      .returning()
    if (!season) return { outcome: 'no_such_season' as const }

    return { outcome: 'saved' as const, season }
  })
}
