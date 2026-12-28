/**
 * How one round follows another: which round a season is on, where the chain currently
 * runs out to, and the insert that adds a link to it.
 *
 * Extracted from `rounds.ts` in M8 because finalisation needs all three and `rounds.ts`
 * needs finalisation -- the lazy trigger on `resolveCurrentRound` points one way and
 * the next round that finalisation opens points the other. Both modules importing this
 * one is the shape that has no cycle in it, and the pieces here are genuinely one
 * subject rather than a bag of leftovers: they are the chain.
 *
 * Nothing here decides a phase. `roundPhase` in `@movie-league/core` does that, and
 * what this module supplies is the rows it takes.
 */

import { and, asc, desc, eq, isNotNull, ne, sql } from 'drizzle-orm'
import { effectiveDeadlines, planRound, type RoundState } from '@movie-league/core'
import type { Db } from '../client'
import { leagues, rounds, seasons, submissions, type RoundRow } from '../schema'
import { countActiveMembers } from './roster'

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
 */
export async function getSubmissionTimes(db: Db, roundId: string): Promise<Date[]> {
  const rows = await db
    .select({ createdAt: submissions.createdAt })
    .from(submissions)
    .where(eq(submissions.roundId, roundId))
    .orderBy(asc(submissions.createdAt))

  return rows.map((row) => row.createdAt)
}

/** The inputs `roundPhase` and `effectiveDeadlines` take, assembled from rows. */
export const stateOf = (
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
 * The rounds of a season that are still in play: not cancelled, not finalised, and not
 * standing behind a replacement.
 *
 * The third condition is the one that is easy to forget. An **expired** round keeps
 * `status = 'active'` -- expiry is pure clock and is never stored -- so the only thing
 * that marks it as done with is the replacement that was materialised against it.
 */
const liveRounds = (seasonId: string) => {
  const replaced = (db: Db) =>
    db
      .select({ id: rounds.replacesRoundId })
      .from(rounds)
      .where(and(eq(rounds.seasonId, seasonId), isNotNull(rounds.replacesRoundId)))

  return (db: Db) =>
    and(
      eq(rounds.seasonId, seasonId),
      ne(rounds.status, 'cancelled'),
      ne(rounds.status, 'finalised'),
      sql`${rounds.id} NOT IN ${replaced(db)}`,
    )
}

/**
 * The **lowest**-indexed round of a season that is still in play, or null.
 *
 * Lowest, not highest. Rounds are chained and never overlap -- SPEC.md § Round
 * lifecycle: "A league has at most one active round at any time" -- so the current
 * round is the earliest one that has not been cancelled, replaced or finalised. Taking
 * the highest index instead means a commissioner pressing "add a round" mid-season
 * abandons the round the league is playing and opens two at once. M4 shipped that bug.
 */
export async function nextLiveRound(db: Db, seasonId: string): Promise<RoundRow | null> {
  const [round] = await db
    .select()
    .from(rounds)
    .where(liveRounds(seasonId)(db))
    .orderBy(asc(rounds.index))
    .limit(1)

  return round ?? null
}

/** The last round of a season to have finalised, for a season with no live round left. */
export async function lastFinalisedRound(db: Db, seasonId: string): Promise<RoundRow | null> {
  const [round] = await db
    .select()
    .from(rounds)
    .where(and(eq(rounds.seasonId, seasonId), eq(rounds.status, 'finalised')))
    .orderBy(desc(rounds.index))
    .limit(1)

  return round ?? null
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
 * rounds will actually score -- which the standings need, which `seasonNeedsAnotherRound`
 * compares against, and which a reader of the league page wants to see.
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
export async function chainEnd(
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

export interface AppendInput {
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
export async function appendRoundRow(db: Db, input: AppendInput): Promise<RoundRow> {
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

/** A round with the league it belongs to and that league's zone, for the writes. */
export async function roundWithZone(
  db: Db,
  roundId: string,
  lock: boolean,
): Promise<{ round: RoundRow; leagueId: string; timeZone: string } | null> {
  const query = db
    .select({ round: rounds, leagueId: seasons.leagueId, timeZone: leagues.timeZone })
    .from(rounds)
    .innerJoin(seasons, eq(rounds.seasonId, seasons.id))
    .innerJoin(leagues, eq(seasons.leagueId, leagues.id))
    .where(eq(rounds.id, roundId))

  // `of: rounds` so only the round row is locked. It is the row `castBallot` takes,
  // and DECISIONS.md § "M8 must take the same row lock `castBallot` takes" is why that
  // matters: locking the season or the league instead would serialise the wrong pair.
  const [found] = await (lock ? query.for('update', { of: rounds }) : query).limit(1)

  return found ?? null
}
