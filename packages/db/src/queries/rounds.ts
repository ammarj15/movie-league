/**
 * Reading the round a league is currently on, and the writes that move it.
 *
 * The phase itself is never stored and never decided here: `roundPhase` in
 * `@movie-league/core` derives it from the timestamps, the submissions and the clock.
 * What this module does is fetch those inputs, and perform the two *materialisations*
 * the derivation implies -- a replacement for a round that expired, and a round the
 * commissioner appended.
 */

import { and, asc, desc, eq, isNotNull, ne, sql } from 'drizzle-orm'
import {
  canAppendRound,
  canExtendDeadline,
  effectiveDeadlines,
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
import { leagues, rounds, seasons, submissions, type RoundRow, type SeasonRow } from '../schema'
import { countActiveMembers } from './roster'
import { countBallotedVoters } from './votes'

export class RoundError extends Error {
  override readonly name = 'RoundError'
}

/**
 * When each submission in a round arrived, ascending.
 *
 * **Timestamps, not a count.** The auto-extension needs to know when the THIRD film
 * landed and the early close when the LAST one did, so a count would answer neither.
 * One row per member -- the unique on `(round_id, user_id)` says so -- which is what
 * lets the phase function read the Nth entry as "the moment member N picked".
 *
 * This was a seam returning `[]` through M4, because `submissions` did not exist.
 */
export async function getSubmissionTimes(db: Db, roundId: string): Promise<Date[]> {
  const rows = await db
    .select({ createdAt: submissions.createdAt })
    .from(submissions)
    .where(eq(submissions.roundId, roundId))
    .orderBy(asc(submissions.createdAt))

  return rows.map((row) => row.createdAt)
}

export interface CurrentRound {
  readonly season: SeasonRow
  readonly round: RoundRow
  readonly phase: RoundPhase
  readonly schedule: RoundSchedule
  /** The league's zone, which is what every deadline above was generated in. */
  readonly timeZone: string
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

const stateOf = (
  round: RoundRow,
  timeZone: string,
  submittedAt: readonly Date[],
  activeMembers: number,
  ballotsCast: number,
): RoundState => ({
  status: round.status,
  prompt: round.prompt,
  timeZone,
  activeMembers,
  ballotsCast,
  times: {
    opensAt: round.opensAt,
    submissionClosesAt: round.submissionClosesAt,
    votingOpensAt: round.votingOpensAt,
    votingClosesAt: round.votingClosesAt,
    originalSubmissionDeadline: round.originalSubmissionDeadline,
  },
  submittedAt,
})

/**
 * The round a league is on, with its derived phase -- materialising a replacement if
 * the round it was on has expired.
 *
 * SPEC.md § "The replacement round is materialised lazily", on the same
 * whichever-comes-first rule as finalisation: the scheduler tick, or the first request
 * that needs the league's current round. Without it, a derived `expired` round leaves
 * the season with nothing to open, and the guarantee that a missing scheduler changes
 * nothing would be false.
 *
 * Returns null when the league has no running season, which is the ordinary state of a
 * league before its first one and between seasons.
 */
export async function resolveCurrentRound(
  db: Db,
  leagueId: string,
  now: Date,
): Promise<CurrentRound | null> {
  const [found] = await db
    .select({ season: seasons, timeZone: leagues.timeZone })
    .from(seasons)
    .innerJoin(leagues, eq(seasons.leagueId, leagues.id))
    .where(and(eq(seasons.leagueId, leagueId), sql`${seasons.status} IS NULL`))
    .limit(1)
  if (!found) return null

  const { season, timeZone } = found
  const round = await latestLiveRound(db, season.id)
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

  if (phase !== 'expired') {
    return {
      season,
      round,
      phase,
      schedule: effectiveDeadlines(state, now),
      timeZone,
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
 * The round a season is actually on: the **lowest**-indexed round that is still live.
 *
 * Lowest, not highest. Rounds are chained and never overlap -- SPEC.md § Round lifecycle:
 * "A league has at most one active round at any time" -- so the current round is the
 * earliest one that has not been cancelled, replaced or finalised. Taking the highest
 * index instead means a commissioner pressing "add a round" mid-season abandons the round
 * the league is playing and opens two at once.
 *
 * When every round is finalised there is no live one; the last finalised round is returned
 * so the league still has something to show. M8, which owns finalisation and chaining,
 * decides what comes after it.
 */
async function latestLiveRound(db: Db, seasonId: string): Promise<RoundRow | null> {
  const replaced = db
    .select({ id: rounds.replacesRoundId })
    .from(rounds)
    .where(and(eq(rounds.seasonId, seasonId), isNotNull(rounds.replacesRoundId)))

  const live = and(
    eq(rounds.seasonId, seasonId),
    ne(rounds.status, 'cancelled'),
    ne(rounds.status, 'finalised'),
    sql`${rounds.id} NOT IN ${replaced}`,
  )

  const [current] = await db.select().from(rounds).where(live).orderBy(asc(rounds.index)).limit(1)
  if (current) return current

  const [last] = await db
    .select()
    .from(rounds)
    .where(and(eq(rounds.seasonId, seasonId), eq(rounds.status, 'finalised')))
    .orderBy(desc(rounds.index))
    .limit(1)

  return last ?? null
}

/**
 * The instant the chain currently runs out to: the last round's **effective** voting
 * close.
 *
 * Effective, not the stored column, and the distinction is load-bearing. Since M5 the
 * stored `voting_closes_at` is a FLOOR written at the earliest instant it could ever
 * fall -- `opens_at` + 25 local days -- while a round that waits out its deadline
 * really closes at `opens_at` + 28. Reading the column would open the next round three
 * days before this one finished, and SPEC.md § Round lifecycle opens with "Rounds are
 * chained and never overlap… A league has at most one active round at any time".
 *
 * Found by the M5 pre-review. The test that should have caught it asserted the appended
 * round opened at `roundOne.votingClosesAt` -- the very column whose meaning changed --
 * so it passed on both sides of the regression.
 */
async function chainEnd(
  db: Db,
  seasonId: string,
  timeZone: string,
  now: Date,
): Promise<Date | null> {
  const [last] = await db
    .select()
    .from(rounds)
    .where(eq(rounds.seasonId, seasonId))
    .orderBy(desc(rounds.index))
    .limit(1)
  if (!last) return null

  const [season] = await db
    .select({ leagueId: seasons.leagueId })
    .from(seasons)
    .where(eq(seasons.id, seasonId))
    .limit(1)
  if (!season) return null

  const state = stateOf(
    last,
    timeZone,
    await getSubmissionTimes(db, last.id),
    await countActiveMembers(db, season.leagueId),
    // Zero, and not read: only `votingCloses` is wanted here, and ballots move no
    // deadline. What ends early when they are all in is the phase, never the clock --
    // `effectiveDeadlines` does not take `ballotsCast` as an input at all.
    0,
  )

  return effectiveDeadlines(state, now).votingCloses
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

interface AppendInput {
  readonly seasonId: string
  readonly timeZone: string
  readonly now: Date
  readonly prompt: string | null
  readonly replacesRoundId?: string
}

/**
 * The insert itself. Timestamps are planned from `now`; a round with no prompt will
 * have all five rebased the moment one is written, so for a replacement they are a
 * placeholder rather than a promise.
 */
async function appendRoundRow(db: Db, input: AppendInput): Promise<RoundRow> {
  const [last] = await db
    .select({ index: rounds.index })
    .from(rounds)
    .where(eq(rounds.seasonId, input.seasonId))
    .orderBy(desc(rounds.index))
    .limit(1)

  const [round] = await db
    .insert(rounds)
    .values({
      seasonId: input.seasonId,
      index: (last?.index ?? 0) + 1,
      prompt: input.prompt,
      replacesRoundId: input.replacesRoundId ?? null,
      ...planRound(input.now, input.timeZone),
    })
    .returning()
  if (!round) throw new RoundError('the round could not be created')

  return round
}

/**
 * How many of a season's rounds count toward its length.
 *
 * A round that was cancelled, or that expired and has been replaced, is excluded --
 * which is expressible without deriving a phase, because both are exactly the rounds
 * something else stands in for.
 *
 * NOT the gate on appending: SPEC.md caps `planned_rounds` at 8, and that is what
 * `canAppendRound` reads. This is the other half of the same sentence -- how many
 * rounds will actually score -- which the standings need and a reader of the league
 * page wants to see.
 */
export async function countCountingRounds(db: Db, seasonId: string): Promise<number> {
  const replaced = db
    .select({ id: rounds.replacesRoundId })
    .from(rounds)
    .where(and(eq(rounds.seasonId, seasonId), isNotNull(rounds.replacesRoundId)))

  const [tally] = await db
    .select({ counting: sql<number>`count(*)::int` })
    .from(rounds)
    .where(
      and(
        eq(rounds.seasonId, seasonId),
        ne(rounds.status, 'cancelled'),
        sql`${rounds.id} NOT IN ${replaced}`,
      ),
    )

  return tally?.counting ?? 0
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
    // current, with no submission window at all. M8 rewrites these when the round
    // before it finalises; until then they are a coherent placeholder rather than a
    // date already in the past.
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
      .set({ prompt: input.prompt, ...planRound(input.now, found.timeZone) })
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
