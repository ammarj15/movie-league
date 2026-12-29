/**
 * Reading the round a league is currently on, and the writes that move it.
 *
 * The phase itself is never stored and never decided here: `roundPhase` in
 * `@movie-league/core` derives it from the timestamps, the submissions and the clock.
 * What this module does is fetch those inputs, and perform the *materialisations* the
 * derivation implies -- a replacement for a round that expired, a round the
 * commissioner appended, and, since M8, the finalisation a closed round is owed.
 *
 * The chain itself -- which round is live, where it runs out to, and the insert that
 * extends it -- lives in `round-chain.ts`, which this module and `results.ts` both
 * read. See the note at the top of that file for why.
 */

import { and, asc, eq, sql } from 'drizzle-orm'
import {
  canAppendRound,
  canExtendDeadline,
  effectiveDeadlines,
  isDueForFinalisation,
  planRound,
  roundPhase,
  type RoundPhase,
  type RoundSchedule,
  type RoundState,
} from '@movie-league/core'
import type { Db } from '../client'
import {
  isConstraintViolation,
  roundIndexPerSeasonConstraint,
  roundReplacedOnceConstraint,
} from '../errors'
import { leagues, rounds, seasons, type RoundRow, type SeasonRow } from '../schema'
import { countActiveMembers } from './roster'
import { countBallotedVoters } from './votes'
import { finaliseRound } from './results'
import {
  appendRoundRow,
  chainEnd,
  getSubmissionTimes,
  lastFinalisedRound,
  nextLiveRound,
  RoundError,
  roundWithZone,
  stateOf,
} from './round-chain'

export { countCountingRounds, getSubmissionTimes, RoundError } from './round-chain'

export interface CurrentRound {
  readonly season: SeasonRow
  readonly round: RoundRow
  readonly phase: RoundPhase
  readonly schedule: RoundSchedule
  /** The league's zone, which is what every deadline above was generated in. */
  readonly timeZone: string
  /**
   * The exact inputs `phase` and `schedule` were derived from.
   *
   * Carried so that a second caller needing the same derivation does not re-read the
   * four queries behind it -- M9's tick wants the phase, the schedule AND the state,
   * over a `max: 1` pool. It is also the shape `dueNotifications` takes, which is how
   * the tick is kept from assembling a state that disagrees with the phase it was
   * handed.
   */
  readonly state: RoundState
  /**
   * How many films are in, and how many members the round is waiting for.
   *
   * Neither is sensitive -- a count names nobody -- and both are already read to derive
   * the phase, so a caller showing "2 of 3 films in" costs nothing extra.
   */
  readonly submissionCount: number
  readonly activeMembers: number
  /**
   * The prompt of the round this one replaces, when it has one and this round does not.
   *
   * SPEC.md § Edge cases offers it as a prefilled default rather than copying it: a
   * replacement "needs its own prompt", so the column stays null until a human writes
   * one, and the round cannot open before they do.
   */
  readonly suggestedPrompt: string | null
}

/**
 * The round a league is on, with its derived phase -- materialising whatever the
 * derivation says is owed before answering.
 *
 * Two lazy materialisations, on the same whichever-comes-first rule: the scheduler
 * tick, or the first request that needs the league's current round.
 *
 * - a round derived as **expired** gets its replacement, because otherwise the season
 *   has nothing to open and the guarantee that a missing scheduler changes nothing
 *   would be false;
 * - a round derived as **awaiting finalisation** gets finalised, because the request
 *   that needs the league's current round is also the request that needs the standings
 *   -- SPEC.md § "Finalisation is lazy and idempotent".
 *
 * Returns null when the league has no running season, which is the ordinary state of a
 * league before its first one and between seasons.
 */
export async function resolveCurrentRound(
  db: Db,
  leagueId: string,
  now: Date,
  /**
   * Internal. One retry after a finalisation, which has moved the league on to a
   * different round; a second would mean finalising opened a round that was itself
   * immediately due, which cannot happen -- a round that has just opened has no films.
   */
  attempt = 0,
): Promise<CurrentRound | null> {
  const [found] = await db
    .select({ season: seasons, timeZone: leagues.timeZone })
    .from(seasons)
    .innerJoin(leagues, eq(seasons.leagueId, leagues.id))
    .where(and(eq(seasons.leagueId, leagueId), sql`${seasons.status} IS NULL`))
    .limit(1)
  if (!found) return null

  const { season, timeZone } = found
  const round = (await nextLiveRound(db, season.id)) ?? (await lastFinalisedRound(db, season.id))
  if (!round) return null

  // The roster size is an input to the phase now, because `submitting` ends the moment
  // every active member has submitted -- SPEC.md § "A phase ends when its work is
  // done". It is a row the database already holds, so the derivation stays pure.
  const activeMembers = await countActiveMembers(db, leagueId)
  const submittedAt = await getSubmissionTimes(db, round.id)
  // And the ballots, for the other half of the same rule: `voting` ends the moment
  // every eligible voter has balloted. Another row the database already holds, so the
  // derivation stays pure.
  const ballotsCast = await countBallotedVoters(db, round.id)
  const state = stateOf(round, timeZone, submittedAt, activeMembers, ballotsCast)
  const phase = roundPhase(state, now)

  // The write the derivation says is owed, then read the league again -- it is on a
  // different round now, and possibly on no round at all, because finalising the last
  // one ends the season.
  if (isDueForFinalisation(phase) && attempt === 0) {
    await finaliseRound(db, round.id, now)
    return resolveCurrentRound(db, leagueId, now, 1)
  }

  if (phase !== 'expired') {
    return {
      season,
      round,
      phase,
      schedule: effectiveDeadlines(state, now),
      timeZone,
      state,
      submissionCount: submittedAt.length,
      activeMembers,
      suggestedPrompt: await replacedPrompt(db, round),
    }
  }

  // Expired, and terminal. The season needs something to open, so the replacement is
  // written now. It carries no prompt -- SPEC.md: "The replacement round needs its own
  // prompt" -- which means it derives as `scheduled` and cannot itself expire.
  const replacement = await materialiseReplacement(db, season.id, round, timeZone, now)
  // A round that has just been written holds no films and no ballots.
  const replacementState = stateOf(replacement, timeZone, [], activeMembers, 0)

  return {
    season,
    round: replacement,
    phase: roundPhase(replacementState, now),
    schedule: effectiveDeadlines(replacementState, now),
    timeZone,
    state: replacementState,
    submissionCount: 0,
    activeMembers,
    suggestedPrompt: round.prompt,
  }
}

/** The prompt of the round this one stands in for, if it needs one and that one had one. */
async function replacedPrompt(db: Db, round: RoundRow): Promise<string | null> {
  if (round.prompt !== null || round.replacesRoundId === null) return null

  const [replaced] = await db
    .select({ prompt: rounds.prompt })
    .from(rounds)
    .where(eq(rounds.id, round.replacesRoundId))
    .limit(1)

  return replaced?.prompt ?? null
}

/**
 * Append a round that stands in for one that was cancelled or expired.
 *
 * Two unique indexes make this safe to call from a read path. Concurrent page loads both
 * seeing an unreplaced expired round will collide on `replaces_round_id` -- or, if they
 * computed the same next index first, on `(season_id, index)`. Either way exactly one
 * wins, and the loser re-reads rather than failing, because from its caller's point of
 * view the replacement does now exist.
 *
 * Only those two are retried. Catching everything would turn a genuine bug in the insert
 * into a confusing "could not be created" after a second, pointless query.
 */
async function materialiseReplacement(
  db: Db,
  seasonId: string,
  replacing: RoundRow,
  timeZone: string,
  now: Date,
): Promise<RoundRow> {
  try {
    return await appendRoundRow(db, {
      seasonId,
      timeZone,
      now,
      prompt: null,
      replacesRoundId: replacing.id,
    })
  } catch (error) {
    const lostTheRace =
      isConstraintViolation(error, roundReplacedOnceConstraint) ||
      isConstraintViolation(error, roundIndexPerSeasonConstraint)
    if (!lostTheRace) throw error

    const [existing] = await db
      .select()
      .from(rounds)
      .where(and(eq(rounds.seasonId, seasonId), eq(rounds.replacesRoundId, replacing.id)))
      .limit(1)
    if (!existing) throw new RoundError('the replacement round could not be created')
    return existing
  }
}

/**
 * The commissioner adding a round mid-season, up to the hard maximum of 8.
 *
 * `planned_rounds` is incremented to match, because this round counts -- unlike an
 * auto-appended replacement, which leaves it alone.
 */
export async function appendRound(
  db: Db,
  seasonId: string,
  input: { prompt: string | null; now: Date },
): Promise<RoundRow> {
  return db.transaction(async (tx) => {
    const [season] = await tx
      .select({ id: seasons.id, leagueId: seasons.leagueId, plannedRounds: seasons.plannedRounds })
      .from(seasons)
      .where(eq(seasons.id, seasonId))
      .for('update')
      .limit(1)
    if (!season) throw new RoundError('no such season')

    if (!canAppendRound(season.plannedRounds)) {
      throw new RoundError('a season cannot run to more than eight rounds')
    }

    const [league] = await tx
      .select({ timeZone: leagues.timeZone })
      .from(leagues)
      .where(eq(leagues.id, season.leagueId))
      .limit(1)
    if (!league) throw new RoundError('no such league')

    // Planned from the END OF THE CHAIN, not from now. Rounds are chained and never
    // overlap, so a round appended in January and reached in April must not carry
    // January's deadlines -- it would derive as `expired` the instant it became
    // current, with no submission window at all. `finaliseRound` rewrites these when
    // the round before it finalises; until then they are a coherent placeholder
    // rather than a date already in the past.
    const round = await appendRoundRow(tx, {
      seasonId,
      timeZone: league.timeZone,
      now: (await chainEnd(tx, seasonId, league.timeZone, input.now)) ?? input.now,
      prompt: input.prompt,
    })

    await tx
      .update(seasons)
      .set({ plannedRounds: season.plannedRounds + 1 })
      .where(eq(seasons.id, seasonId))

    return round
  })
}

/**
 * Write a round's prompt, rebasing all five of its timestamps from this moment.
 *
 * SPEC.md § Data model is emphatic about the rebase, and about
 * `original_submission_deadline` being part of it: "Miss it and a round stalled for 31
 * days would open already expired. A round stalled for a week must not open with a week
 * already burnt off its submission window."
 */
export async function setPrompt(
  db: Db,
  roundId: string,
  input: { prompt: string; now: Date },
): Promise<RoundRow> {
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select({ round: rounds, timeZone: leagues.timeZone })
      .from(rounds)
      .innerJoin(seasons, eq(rounds.seasonId, seasons.id))
      .innerJoin(leagues, eq(seasons.leagueId, leagues.id))
      .where(eq(rounds.id, roundId))
      .for('update', { of: rounds })
      .limit(1)
    if (!found) throw new RoundError('no such round')

    const [updated] = await tx
      .update(rounds)
      .set({
        prompt: input.prompt,
        ...planRound(input.now, found.timeZone),
        // Part of the rebase. The round is starting from here, so it has been extended
        // zero times -- a count carried over from a placeholder deadline would have the
        // league told about extensions that happened before the round existed.
        extensionCount: 0,
      })
      .where(eq(rounds.id, roundId))
      .returning()
    if (!updated) throw new RoundError('the prompt could not be written')

    return updated
  })
}

/** The three deadlines a commissioner may push out by hand. `opens_at` is not one of them. */
export type ExtendableDeadline = 'submissionClosesAt' | 'votingOpensAt' | 'votingClosesAt'

/**
 * Push a live deadline later.
 *
 * Only later, ever. The derivation takes `max(stored, derived)`, so an earlier value
 * would be silently ignored -- which looks to the commissioner like it worked. SPEC.md:
 * "The API rejects it rather than appearing to accept it."
 */
export async function extendDeadline(
  db: Db,
  roundId: string,
  input: { deadline: ExtendableDeadline; to: Date },
): Promise<RoundRow> {
  return db.transaction(async (tx) => {
    const [round] = await tx
      .select()
      .from(rounds)
      .where(eq(rounds.id, roundId))
      .for('update')
      .limit(1)
    if (!round) throw new RoundError('no such round')

    if (!canExtendDeadline(round[input.deadline], input.to)) {
      throw new RoundError('a deadline can only ever be pushed later')
    }

    const [updated] = await tx
      .update(rounds)
      .set({ [input.deadline]: input.to })
      .where(eq(rounds.id, roundId))
      .returning()
    if (!updated) throw new RoundError('the deadline could not be written')

    return updated
  })
}

/**
 * Write the automatic extension the derivation has already made.
 *
 * This is the tick's one write to a deadline, and it is a **persistence, never a
 * decision**: the value stored is the one `effectiveDeadlines` derived, which every
 * page load has been showing since the moment it became true. SPEC.md § "Auto-extension
 * is derived, and must be monotone" -- "the tick persists the value to
 * `submission_closes_at` and sends the at-risk email".
 *
 * Only when the derived value is strictly later than the stored one, which is what
 * makes it safe to call every five minutes forever: a round that is keeping up, a round
 * whose commissioner pushed the deadline out further by hand, and a round whose
 * extension has already been persisted all take no write at all.
 *
 * **`voting_opens_at` and `voting_closes_at` are never written here.** SPEC.md § Data
 * model: "NOTHING may ever persist a value into [either] except a commissioner's manual
 * extension. A tick writing the deadline chain into either would be indistinguishable
 * from one" -- and M9 depends on exactly that, since `deadline_extended` detects a
 * manual extension by finding a stored deadline above its automatic value.
 *
 * `extension_count` is set to the derived index rather than incremented. It RECORDS
 * what has been announced, and a tick that missed three extensions must not report one.
 */
export async function persistExtension(
  db: Db,
  roundId: string,
  now: Date,
): Promise<RoundRow | null> {
  return db.transaction(async (tx) => {
    // The same self-destruct timer `finaliseRound` carries, and for the same pool:
    // `readTickLeague` may have just opened and closed that transaction, and this one
    // follows it over the instance's single connection on a request whose client is a
    // cron job that may already have given up waiting.
    await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '15s'`)

    const found = await roundWithZone(tx, roundId, true)
    if (!found) throw new RoundError('no such round')

    const { round, leagueId, timeZone } = found
    // Terminal rounds keep the columns they finished with. Rewriting a finalised
    // round's deadline changes no phase and no score, and it would make the row
    // disagree with the results already published against it.
    if (round.status !== 'active') return null

    // A round with no prompt has not opened and cannot: its five timestamps are a
    // placeholder that `setPrompt` will rebase. Its planned deadline still goes by, so
    // without this the derivation cheerfully extends a round nobody is waiting on --
    // M9's pre-review reproduced a replacement round sitting unprompted for six weeks
    // and being written `extension_count = 10`, then opening for real still carrying
    // it. SPEC.md § Data model: "a round with a null prompt cannot open".
    if (round.prompt === null) return null

    const state = stateOf(
      round,
      timeZone,
      await getSubmissionTimes(tx, round.id),
      await countActiveMembers(tx, leagueId),
      await countBallotedVoters(tx, round.id),
    )
    const schedule = effectiveDeadlines(state, now)
    if (schedule.autoSubmissionCloses.getTime() <= round.submissionClosesAt.getTime()) return null

    const [updated] = await tx
      .update(rounds)
      .set({
        submissionClosesAt: schedule.autoSubmissionCloses,
        extensionCount: schedule.extensionIndex,
      })
      .where(eq(rounds.id, roundId))
      .returning()
    if (!updated) throw new RoundError('the extension could not be written')

    return updated
  })
}

/**
 * The commissioner cancelling a stalled round, and the replacement that follows it.
 *
 * Whether the round is in a phase that may be cancelled is `canCancelRound`'s decision
 * and the route's to enforce; by the time this runs, that has been settled. What has to
 * be atomic is the pair: a cancelled round with no replacement would leave the season
 * with nothing to open.
 */
export async function cancelRound(
  db: Db,
  roundId: string,
  now: Date,
): Promise<{ cancelled: RoundRow; replacement: RoundRow }> {
  return db.transaction(async (tx) => {
    /**
     * **The season first, which is this package's lock order -- and the reason it is
     * not obvious here is that the second lock is invisible.**
     *
     * This function locks the round and then calls `appendRoundRow`, which INSERTs a
     * row carrying `rounds.season_id`. Postgres takes `FOR KEY SHARE` on the parent
     * `seasons` row to enforce that foreign key, and `FOR KEY SHARE` conflicts with
     * `FOR UPDATE`. So the real order here was rounds -> seasons, with nothing in the
     * source naming the second lock at all.
     *
     * That inverted `endSeasonEarly` and `appendRound`, and it inverted `finaliseRound`
     * the moment the prompt queue moved that to seasons-first -- a `40P01` between a
     * commissioner cancelling a round and any lazy finalisation, which fires from a
     * GET. Taking the season up front makes the order the same everywhere, and the lock
     * the insert needs is then already held.
     *
     * The `season_id` is read unlocked, purely to find the row to lock:
     * `rounds.season_id` is never updated anywhere in this package, so it cannot change
     * underneath us.
     */
    const [owner] = await tx
      .select({ seasonId: rounds.seasonId })
      .from(rounds)
      .where(eq(rounds.id, roundId))
      .limit(1)
    if (!owner) throw new RoundError('no such round')

    await tx
      .select({ id: seasons.id })
      .from(seasons)
      .where(eq(seasons.id, owner.seasonId))
      .for('update')
      .limit(1)

    const [found] = await tx
      .select({ round: rounds, timeZone: leagues.timeZone })
      .from(rounds)
      .innerJoin(seasons, eq(rounds.seasonId, seasons.id))
      .innerJoin(leagues, eq(seasons.leagueId, leagues.id))
      .where(eq(rounds.id, roundId))
      .for('update', { of: rounds })
      .limit(1)
    if (!found) throw new RoundError('no such round')
    if (found.round.status !== 'active') throw new RoundError('this round is already over')

    const [cancelled] = await tx
      .update(rounds)
      .set({ status: 'cancelled', cancelledAt: now })
      .where(eq(rounds.id, roundId))
      .returning()
    if (!cancelled) throw new RoundError('the round could not be cancelled')

    const replacement = await appendRoundRow(tx, {
      seasonId: found.round.seasonId,
      timeZone: found.timeZone,
      now,
      // SPEC.md § Edge cases: the replacement needs its own prompt, and the cancelled
      // round's is offered as a prefilled default by the UI rather than copied here.
      prompt: null,
      replacesRoundId: roundId,
    })

    return { cancelled, replacement }
  })
}

/**
 * One round and the league it belongs to, in a single query.
 *
 * The league id is reached *through* the round so a route can check membership before
 * reading anything else back -- and so a round id from another league cannot be used to
 * act on this one. Returning the pair from here rather than joining in the app is what
 * keeps `apps/web` free of drizzle: CLAUDE.md puts all data access behind this package.
 */
export async function getRoundWithLeague(
  db: Db,
  roundId: string,
): Promise<{ round: RoundRow; leagueId: string } | null> {
  const [found] = await db
    .select({ round: rounds, leagueId: seasons.leagueId })
    .from(rounds)
    .innerJoin(seasons, eq(rounds.seasonId, seasons.id))
    .where(eq(rounds.id, roundId))
    .limit(1)

  return found ?? null
}

/** Every round of a season in play order. The league page lists them. */
export async function listRounds(db: Db, seasonId: string): Promise<RoundRow[]> {
  return db.select().from(rounds).where(eq(rounds.seasonId, seasonId)).orderBy(asc(rounds.index))
}
