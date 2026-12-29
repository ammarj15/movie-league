/**
 * Finalisation: the one write in this application that freezes anything.
 *
 * SPEC.md § "Finalisation is lazy and idempotent" states the whole contract in three
 * sentences: a round whose voting has closed sits in `awaiting finalisation`; the
 * scheduler tick or the first request that needs results -- whichever comes first --
 * calls the same function; it "takes a row lock, writes `round_results` and sets
 * `status = 'finalised'`, and is a no-op if already finalised".
 *
 * **The lock is on the round row**, taken before a single vote is read. DECISIONS.md
 * § "M8 must take the same row lock `castBallot` takes" is the reason and names the
 * hazard: the ballot route checks the phase outside its transaction, so a ballot can
 * commit microseconds after the voting deadline. Locking the same row serialises the
 * two -- either the ballot commits first and is scored, or this commits first and the
 * ballot's own re-read sees `finalised` and refuses. Locking the season or the league
 * instead would serialise the wrong pair and buy nothing.
 *
 * **Nothing here decides anything.** Whether the round is due is `isDueForFinalisation`,
 * what the scores are is `scoreRound`, whether the season owes another round is
 * `seasonNeedsAnotherRound`, and what a finished season is called is `seasonOutcome` --
 * all in `@movie-league/core`, all pure. This module performs.
 */

import { and, asc, eq, sql } from 'drizzle-orm'
import {
  canEndSeasonEarly,
  isDueForFinalisation,
  planRound,
  roundPhase,
  scoreRound,
  seasonNeedsAnotherRound,
  seasonOutcome,
  seasonStandings,
  type FinalisedRound,
  type MemberRoundResult,
} from '@movie-league/core'
import type { Db } from '../client'
import {
  leagueMembers,
  leagues,
  roundResults,
  rounds,
  seasons,
  submissions,
  votes,
  type RoundResultRow,
  type RoundRow,
  type SeasonRow,
} from '../schema'
import { countActiveMembers, listActiveMemberIds, listAllMemberIds } from './roster'
import {
  appendRoundRow,
  countCountingRounds,
  getSubmissionTimes,
  nextLiveRound,
  RoundError,
  roundWithZone,
  stateOf,
} from './round-chain'
import { countBallotedVoters } from './votes'

/**
 * What a call to `finaliseRound` did.
 *
 * Three outcomes rather than a boolean, because the two that are not `finalised` mean
 * different things to a caller: `already_finalised` is the idempotent second call and
 * is success, while `not_due` means the round is still live and the caller derived its
 * phase from a stale read.
 */
export type FinaliseOutcome = 'finalised' | 'already_finalised' | 'not_due'

export interface Finalisation {
  readonly outcome: FinaliseOutcome
  /** The round as it now stands. */
  readonly round: RoundRow
}

/**
 * Finalise a round, if it is due.
 *
 * Safe to call on any round at any time, which is what makes it callable from a read
 * path: a round that is not due, or is already done, is left exactly as it was.
 */
export async function finaliseRound(db: Db, roundId: string, now: Date): Promise<Finalisation> {
  return db.transaction(async (tx) => {
    // A self-destruct timer on this transaction specifically, and the only one in the
    // package that has one. M8 made this the first transaction a **GET** can open --
    // every other write in this app is behind a POST, PUT, PATCH or DELETE -- and the
    // connection pool is `max: 1` per instance by design (see `createDb`). A render
    // abandoned mid-transaction, which on a phone is just somebody navigating away,
    // therefore leaves the instance's only connection inside an open transaction and
    // every later request queues behind it. The M8 live run produced exactly that:
    // one abandoned transaction, `ClientRead`, no ungranted locks, and page loads
    // going 1.2s -> 110s -> 2.9min until the backend was terminated by hand.
    //
    // SET LOCAL rather than a connection parameter: it is scoped to this transaction
    // and is issued *inside* it, so it survives Supabase's transaction-mode pooler,
    // which does not pass arbitrary startup parameters through.
    await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '15s'`)

    // Which season owns this round. Read **without a lock**, and used for nothing but
    // deciding which season row to lock on the next line -- every decision this
    // function makes is taken from rows read after both locks are held.
    const [owner] = await tx
      .select({ seasonId: rounds.seasonId })
      .from(rounds)
      .where(eq(rounds.id, roundId))
      .limit(1)
    if (!owner) throw new RoundError('no such round')

    /**
     * **The season BEFORE the round, which is the lock order of this whole package.**
     *
     * `endSeasonEarly` below takes `seasons FOR UPDATE` and then every active round of
     * that season; `appendRound` takes `seasons FOR UPDATE` first too. This function
     * used to take the round and then write `seasons` -- an ABBA cycle, and therefore
     * a `40P01 deadlock detected`, available whenever a finalisation and an
     * end-season overlapped.
     *
     * It was latent before the prompt queue: the only seasons-side write was
     * `endSeasonRow`, reached on the last round of a season alone. Taking the head of
     * `planned_prompts` made it every finalisation that opens a round, which is most
     * of them -- so the ordering was brought into line rather than left to luck. The
     * deadlock would have surfaced as a 500 on somebody's page render, because
     * finalisation is lazy and fires from a GET.
     *
     * The round lock is still taken, still here, and still the one `castBallot` takes
     * -- DECISIONS.md § "M8 must take the same row lock `castBallot` takes" is
     * untouched by this. `castBallot` never locks a season, so adding one above it
     * closes a cycle rather than opening one.
     */
    const [season] = await tx
      .select()
      .from(seasons)
      .where(eq(seasons.id, owner.seasonId))
      .for('update')
      .limit(1)
    if (!season) throw new RoundError('no such season')

    const found = await roundWithZone(tx, roundId, true)
    if (!found) throw new RoundError('no such round')

    const { round, leagueId, timeZone } = found

    // Both terminal, and neither is a phase this can move. `already_finalised` is the
    // idempotent case SPEC.md asks for by name; a cancelled round never had results
    // and never will.
    if (round.status === 'finalised') {
      return { outcome: 'already_finalised' as const, round }
    }
    if (round.status === 'cancelled') {
      return { outcome: 'not_due' as const, round }
    }

    // The phase, derived from rows read INSIDE the lock. Deriving it outside and
    // passing it in would reintroduce exactly the window this lock exists to close.
    const members = await listActiveMemberIds(tx, leagueId)
    const picks = await tx
      .select({
        id: submissions.id,
        userId: submissions.userId,
        createdAt: submissions.createdAt,
      })
      .from(submissions)
      .where(eq(submissions.roundId, roundId))
      .orderBy(asc(submissions.createdAt))

    const ballots = await readBallots(tx, roundId)
    const state = stateOf(
      round,
      timeZone,
      picks.map((pick) => pick.createdAt),
      members.length,
      ballots.length,
    )
    if (!isDueForFinalisation(roundPhase(state, now))) {
      return { outcome: 'not_due' as const, round }
    }

    const scored = scoreRound({
      members,
      submissions: picks.map((pick) => ({ id: pick.id, userId: pick.userId })),
      ballots,
    })

    await tx.insert(roundResults).values(
      scored.results.map((result) => ({
        roundId,
        userId: result.userId,
        pointsReceived: result.pointsReceived,
        filmsSkipped: result.filmsSkipped,
        penalty: result.penalty,
        score: result.score,
        isRoundWinner: result.isRoundWinner,
        finalisedAt: now,
      })),
    )

    const [finalised] = await tx
      .update(rounds)
      .set({ status: 'finalised' })
      .where(eq(rounds.id, roundId))
      .returning()
    if (!finalised) throw new RoundError('the round could not be finalised')

    // Nothing left to open means the season is over, and closing it is part of the
    // same transaction: a season whose last round is finalised but which is still
    // running would have no round to show and no standing to publish.
    if ((await openNextRound(tx, season, timeZone, now)) === null) {
      await endSeasonRow(tx, season, members, now)
    }

    return { outcome: 'finalised' as const, round: finalised }
  })
}

/**
 * The round that follows, opened at the instant this one finalised.
 *
 * **Now, not the voting deadline.** SPEC.md § Results step 3 is "the next round opens
 * immediately", and a round that closed early finalises before its deadline -- chaining
 * from the column would leave the league waiting out a clock nothing is watching, which
 * is the same mistake the stored voting deadlines were corrected for in M5.
 *
 * Three cases, in order:
 *
 * - a round already exists -- the commissioner appended one, or a cancellation left a
 *   replacement -- and is **rebased** from now rather than duplicated;
 * - the season is short of its planned length, so one is written;
 * - the season has had its rounds, and null says so.
 *
 * Either of the first two takes a prompt from `planned_prompts` if the round does not
 * already have one -- which is where beta's "set all the rounds before the season
 * starts" lands. A season whose queue has run dry behaves exactly as it always did:
 * the round arrives unworded, SPEC.md § Edge cases applies ("Round N+1 has no prompt
 * when N finalises | Season stalls in `scheduled`; commissioner emailed daily until a
 * prompt is set"), and the stall is a choice the commissioner made rather than a gap.
 */
async function openNextRound(
  tx: Db,
  season: SeasonRow,
  timeZone: string,
  now: Date,
): Promise<RoundRow | null> {
  const existing = await nextLiveRound(tx, season.id)
  if (existing) {
    // Only when it has none. A replacement round the commissioner has already worded,
    // or one appended with a prompt, must not have it overwritten by the queue -- the
    // queue is a plan, and a prompt on a row is a decision that has been taken.
    const prompt = existing.prompt ?? (await takeNextPrompt(tx, season.id))

    const [rebased] = await tx
      .update(rounds)
      .set({ ...planRound(now, timeZone), prompt })
      .where(eq(rounds.id, existing.id))
      .returning()
    if (!rebased) throw new RoundError('the next round could not be opened')
    return rebased
  }

  if (!seasonNeedsAnotherRound(await countCountingRounds(tx, season.id), season.plannedRounds)) {
    return null
  }

  return appendRoundRow(tx, {
    seasonId: season.id,
    timeZone,
    now,
    prompt: await takeNextPrompt(tx, season.id),
  })
}

/**
 * Pop the head of a season's prompt queue, or null if it is empty.
 *
 * `FOR UPDATE` on the season row, so two transactions cannot read the same head and
 * both take it -- which would skip a prompt and shift every later round's by one, a
 * corruption nothing downstream could detect because every prompt is a plausible
 * prompt for every round. `finaliseRound` already holds this exact lock, taken before
 * the round's; re-acquiring a row lock the transaction holds costs nothing, and it
 * keeps this function correct on its own terms rather than on its caller's.
 *
 * **Read and then write, not one `UPDATE ... RETURNING`.** The tempting single
 * statement is `SET planned_prompts = planned_prompts[2:] RETURNING planned_prompts[1]`,
 * and it is wrong: `RETURNING` is evaluated against the row as updated, so it hands
 * back the prompt for the round *after* this one and the queue silently loses its head
 * every time. Postgres 18 can say `RETURNING OLD.…`; Supabase is on 17.
 *
 * Safe as two statements because the caller is already inside `finaliseRound`'s
 * transaction, and the lock above covers the gap between them.
 */
async function takeNextPrompt(tx: Db, seasonId: string): Promise<string | null> {
  const [row] = await tx
    .select({ prompts: seasons.plannedPrompts })
    .from(seasons)
    .where(eq(seasons.id, seasonId))
    .for('update')
    .limit(1)

  const [next, ...rest] = row?.prompts ?? []
  if (next === undefined) return null

  await tx.update(seasons).set({ plannedPrompts: rest }).where(eq(seasons.id, seasonId))
  return next
}

/**
 * Close the season: a status, an end time and whoever won it.
 *
 * `champion_ids` is an array because a title can be shared, and it is empty for an
 * `abandoned` season -- SPEC.md: "Below 2 completed rounds no champion is recorded."
 * `seasonStandings` answers both questions from the same rule the live leaderboard
 * uses, which is the point: SPEC.md § Season lifecycle requires "the live leaderboard
 * uses the same rule as a final standing. No separate 'provisional' scoring."
 */
async function endSeasonRow(
  tx: Db,
  season: SeasonRow,
  members: readonly string[],
  now: Date,
): Promise<SeasonRow> {
  const played = await listFinalisedRounds(tx, season.id)
  const standings = seasonStandings({
    members: [...members],
    rounds: played.map(toFinalisedRound),
    dropLowest: season.dropLowest,
  })

  const [ended] = await tx
    .update(seasons)
    .set({
      status: seasonOutcome(played.length),
      endedAt: now,
      championIds: [...standings.championIds],
      // A season that has ended has no rounds left to word, so anything still queued
      // is a plan for rounds that will never exist. Left in place it rides on every
      // response that serialises this season -- the league page and the archive both
      // do -- as a list of questions nobody will ever be asked.
      plannedPrompts: [],
    })
    .where(eq(seasons.id, season.id))
    .returning()
  if (!ended) throw new RoundError('the season could not be closed')

  return ended
}

/**
 * End a season before it has run its rounds.
 *
 * `POST /api/seasons/:id/end`, deferred from M4 because SPEC.md requires an
 * `awaiting finalisation` round to be *finalised first and counted*, which needed
 * `round_results` to exist. Whether the current phase permits this at all is
 * `canEndSeasonEarly`'s decision and the route's to enforce; by the time this runs that
 * has been settled, and what has to be atomic is the pair -- a season marked over while
 * one of its rounds is still live would leave a round nobody can finish.
 *
 * Every remaining live round is cancelled, not just the current one. SPEC.md's table
 * speaks of the round the league is on because that is usually the only one, but a
 * commissioner who appended a round mid-season leaves a second, and a scheduled round
 * belonging to a season that has ended is a round that can never open.
 *
 * **Each of those rounds is locked and its phase re-derived here**, not merely in the
 * route. The route's check happened in a different transaction, and SPEC.md § Short
 * rounds is absolute: *"A round that has reached `watching` can never be cancelled or
 * expire."* A third film arriving between the two walks a round from `submitting` to
 * `watching`, and a blanket `UPDATE ... WHERE status = 'active'` would cancel it
 * anyway. This is the same check-then-write hazard M8's whole lock contract exists for,
 * so it gets the same answer: take the row, then decide. Found by M8's pre-review.
 */
export async function endSeasonEarly(
  db: Db,
  seasonId: string,
  now: Date,
): Promise<{ season: SeasonRow; cancelled: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '15s'`)

    const [season] = await tx
      .select()
      .from(seasons)
      .where(eq(seasons.id, seasonId))
      .for('update')
      .limit(1)
    if (!season) throw new RoundError('no such season')
    if (season.status !== null) throw new RoundError('this season has already ended')

    const [league] = await tx
      .select({ timeZone: leagues.timeZone })
      .from(leagues)
      .where(eq(leagues.id, season.leagueId))
      .limit(1)
    if (!league) throw new RoundError('no such league')

    const live = await tx
      .select()
      .from(rounds)
      .where(and(eq(rounds.seasonId, seasonId), eq(rounds.status, 'active')))
      .for('update')
    const activeMembers = await countActiveMembers(tx, season.leagueId)

    for (const round of live) {
      const state = stateOf(
        round,
        league.timeZone,
        await getSubmissionTimes(tx, round.id),
        activeMembers,
        await countBallotedVoters(tx, round.id),
      )
      if (canEndSeasonEarly(roundPhase(state, now)) === 'rejected') {
        throw new RoundError(
          'a round that is being watched or voted on cannot be cancelled, so the season cannot end yet',
        )
      }
    }

    const discarded = await tx
      .update(rounds)
      .set({ status: 'cancelled', cancelledAt: now })
      .where(and(eq(rounds.seasonId, seasonId), eq(rounds.status, 'active')))
      .returning({ id: rounds.id })

    const members = await listActiveMemberIds(tx, season.leagueId)
    return { season: await endSeasonRow(tx, season, members, now), cancelled: discarded.length }
  })
}

/** One member's frozen row, as stored. */
export type { RoundResultRow }

export interface FinalisedRoundResults {
  readonly roundId: string
  readonly index: number
  readonly prompt: string | null
  readonly finalisedAt: Date
  readonly results: readonly RoundResultRow[]
}

/**
 * One round's results, in roster order. Empty for a round that has not finalised.
 *
 * Ordered through `league_members` rather than by `user_id`, which would be an order
 * with no meaning -- a results table sorted by uuid reads as random, and the roster
 * order is the one every other list of members in this app uses. The join also reaches
 * the league through the round, so a result row for somebody who has since left the
 * league is simply absent rather than crashing the page; their score stays stored and
 * attributable, which is why their `league_members` row is kept at all.
 */
export async function listRoundResults(db: Db, roundId: string): Promise<RoundResultRow[]> {
  const rows = await db
    .select({ result: roundResults })
    .from(roundResults)
    .innerJoin(rounds, eq(rounds.id, roundResults.roundId))
    .innerJoin(seasons, eq(seasons.id, rounds.seasonId))
    .innerJoin(
      leagueMembers,
      and(
        eq(leagueMembers.leagueId, seasons.leagueId),
        eq(leagueMembers.userId, roundResults.userId),
      ),
    )
    .where(eq(roundResults.roundId, roundId))
    .orderBy(asc(leagueMembers.joinedAt), asc(roundResults.userId))

  return rows.map((row) => row.result)
}

/**
 * Every finalised round of a season, in play order, with its rows.
 *
 * This is what the leaderboard stands on, and it reads `round_results` rather than
 * recomputing from `votes`: SPEC.md § Data model is explicit that recomputing a
 * finalised round is a bug. A cancelled round has no rows and therefore never appears,
 * which is also the rule for season length -- the two cannot disagree because they are
 * the same absence.
 */
export async function listFinalisedRounds(
  db: Db,
  seasonId: string,
): Promise<FinalisedRoundResults[]> {
  // One query, not one per round. The archive renders every season of a league and the
  // league page renders one on every load, both over a `max: 1` pool -- a `listRoundResults`
  // per round turned an eight-round season into eight round-trips of a three-table
  // join. Ordered the same way `listRoundResults` orders a single round, so a table
  // read from here and one read from there cannot disagree about who comes first.
  const rows = await db
    .select({ round: rounds, result: roundResults })
    .from(rounds)
    .innerJoin(roundResults, eq(roundResults.roundId, rounds.id))
    .innerJoin(seasons, eq(seasons.id, rounds.seasonId))
    .innerJoin(
      leagueMembers,
      and(
        eq(leagueMembers.leagueId, seasons.leagueId),
        eq(leagueMembers.userId, roundResults.userId),
      ),
    )
    .where(and(eq(rounds.seasonId, seasonId), eq(rounds.status, 'finalised')))
    .orderBy(asc(rounds.index), asc(leagueMembers.joinedAt), asc(roundResults.userId))

  const byRound = new Map<string, FinalisedRoundResults>()
  for (const { round, result } of rows) {
    const existing = byRound.get(round.id)
    if (existing) {
      ;(existing.results as RoundResultRow[]).push(result)
      continue
    }
    byRound.set(round.id, {
      roundId: round.id,
      index: round.index,
      prompt: round.prompt,
      // Every row of a round carries the same instant -- one statement wrote them.
      finalisedAt: result.finalisedAt,
      results: [result],
    })
  }

  return [...byRound.values()]
}

/** The shape `seasonStandings` takes, from the shape the database holds. */
export const toFinalisedRound = (round: FinalisedRoundResults): FinalisedRound => ({
  roundId: round.roundId,
  results: round.results.map((row): MemberRoundResult => ({
    userId: row.userId,
    pointsReceived: row.pointsReceived,
    filmsSkipped: row.filmsSkipped,
    penalty: row.penalty,
    score: row.score,
    isRoundWinner: row.isRoundWinner,
  })),
})

/**
 * Everything `roundBreakdown` needs to itemise a finalised round's arithmetic.
 *
 * **Server-side only, and never serialised as it stands.** `submissions.user_id` is
 * here, which SPEC.md § Visibility rule 2 makes a security property -- the caller is
 * `buildResults` in `apps/web`, which refuses to build anything for a round that has
 * not finalised. Rule 4 is explicit that after finalisation "every member can
 * reconstruct every other member's full ranking", and that this is the substance of
 * results night rather than a leak; what matters is that nothing here can be reached
 * while voting is open.
 *
 * Null for a round that holds no submissions, which `scoreRound` would refuse anyway.
 */
export async function readScoringInput(db: Db, roundId: string): Promise<RoundScoringInput | null> {
  const found = await roundWithZone(db, roundId, false)
  if (!found) return null

  const picks = await db
    .select({ id: submissions.id, userId: submissions.userId })
    .from(submissions)
    .where(eq(submissions.roundId, roundId))
    .orderBy(asc(submissions.createdAt))
  if (picks.length === 0) return null

  return {
    // EVERY member, departed included -- not `listActiveMemberIds`. `roundBreakdown`
    // refuses a submission from somebody who is not in this list, and kicking is legal
    // between seasons, so the active roster makes every results page of every round
    // that member submitted to throw the moment they are kicked. Their rows are kept
    // precisely so a finished round stays readable; this is the read that needs them.
    // Found by M8's pre-review, which reproduced the 500.
    members: await listAllMemberIds(db, found.leagueId),
    submissions: picks,
    ballots: await readBallots(db, roundId),
  }
}

export interface RoundScoringInput {
  readonly members: readonly string[]
  readonly submissions: readonly { readonly id: string; readonly userId: string }[]
  readonly ballots: readonly { readonly voterId: string; readonly ranking: readonly string[] }[]
}

/**
 * Every ballot in the round, each one best first.
 *
 * `scoreRound` takes array order as the rank, which is exact here because the rows are
 * read ordered by `rank` and `validateBallot` proved them contiguous 1..k before they
 * were written. The same precondition `castBallot` states, from the other end.
 */
async function readBallots(
  db: Db,
  roundId: string,
): Promise<{ voterId: string; ranking: string[] }[]> {
  const rows = await db
    .select({ voterId: votes.voterId, submissionId: votes.submissionId })
    .from(votes)
    .where(eq(votes.roundId, roundId))
    .orderBy(asc(votes.voterId), asc(votes.rank))

  const byVoter = new Map<string, string[]>()
  for (const row of rows) {
    const ranking = byVoter.get(row.voterId) ?? []
    ranking.push(row.submissionId)
    byVoter.set(row.voterId, ranking)
  }

  return [...byVoter].map(([voterId, ranking]) => ({ voterId, ranking }))
}
