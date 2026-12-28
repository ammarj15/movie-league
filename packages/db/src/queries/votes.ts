/**
 * Casting a ballot, and the two counts a live round is derived from.
 *
 * Whether a ballot may be cast, and whether it is well-formed, is `validateBallot` in
 * `@movie-league/core`. What lives here is the write -- which is the unusual one in
 * this package, because **a ballot is final the moment it is submitted** and there is
 * no update to pair with the insert.
 *
 * What is deliberately absent: any read that returns somebody else's ranking. SPEC.md
 * § Visibility rule 4 keeps ballots private to their author until the round finalises,
 * and M8's results are what will read them in full. `getMyBallot` answers for one
 * member and is safe at any phase; `countBallotedVoters` answers a number and names
 * nobody.
 */

import { and, asc, countDistinct, eq, sql } from 'drizzle-orm'
import type { Db } from '../client'
import { rounds, votes, type VoteRow } from '../schema'

export class VoteError extends Error {
  override readonly name = 'VoteError'
}

export interface CastBallotInput {
  readonly roundId: string
  readonly voterId: string
  /**
   * Best first, which is the shape `validateBallot` returns and `scoreRound` takes.
   *
   * **The precondition is load-bearing**, so it is stated rather than implied: the
   * caller has already proved the member's ranks were 1..k with no gaps, and sorted by
   * them. The rank written below is the array position, which is therefore *exactly*
   * the rank the member sent -- a reconstruction, not a renumbering. Handed an
   * unvalidated list this would quietly renumber it, which is the one thing
   * DECISIONS.md § "A ballot carries explicit ranks, not array order" rules out, so
   * nothing but `validateBallot`'s output may be passed here.
   */
  readonly ranking: readonly string[]
}

/**
 * Write a ballot, once.
 *
 * **One transaction behind a row lock on the round**, for the same reason
 * `withdrawSubmission` takes one: the rule being protected -- one ballot per voter --
 * spans the rows rather than living on any of them, and a check followed by an insert
 * cannot deliver it. Two requests from the same member arriving together would both
 * read "no ballot yet" and both insert.
 *
 * The database is the real guarantee even without the lock, and it is worth knowing
 * why: every valid ballot ranks at least one film and its ranks start at 1, so a second
 * ballot always carries a rank-1 row and always collides with
 * `votes_one_film_per_place`. The lock turns that collision into a clean refusal rather
 * than a 500, and makes the refusal the same whichever row loses.
 *
 * Throws rather than returning an outcome, unlike `withdrawSubmission`: a second ballot
 * is not a state the UI can be in. It means the client sent one after being told the
 * first was in, and the route turns it into the 409 SPEC.md § API outline requires.
 */
export async function castBallot(db: Db, input: CastBallotInput): Promise<VoteRow[]> {
  if (input.ranking.length === 0) {
    // `validateBallot` refuses this first and says why. Reaching it here would write a
    // ballot nothing could ever read as cast -- see DECISIONS.md.
    throw new VoteError('a ballot must rank at least one film')
  }

  return db.transaction(async (tx) => {
    const [round] = await tx
      .select({ id: rounds.id, status: rounds.status })
      .from(rounds)
      .where(eq(rounds.id, input.roundId))
      .for('update')
      .limit(1)
    if (!round) throw new VoteError('that round no longer exists')

    // The other end of the lock, added in M8. The route checks the PHASE outside this
    // transaction, so a ballot can arrive microseconds after finalisation began --
    // DECISIONS.md § "M8 must take the same row lock `castBallot` takes" names the
    // window. `finaliseRound` locks this same row, so by the time this read runs the
    // two have serialised, and a `status` that is no longer `active` means the round
    // was decided without this ballot. Status rather than phase, deliberately: a
    // phase check here would need the clock and the whole derivation inside a
    // database call, which is the layering `packages/core` exists to prevent. What
    // this reads is a stored fact about a completed write.
    if (round.status !== 'active') {
      throw new VoteError('this round has closed, and its results are already counted')
    }

    if (await hasVoted(tx, input.roundId, input.voterId)) {
      throw new VoteError('a ballot is final once submitted, and yours is already in')
    }

    return tx
      .insert(votes)
      .values(
        input.ranking.map((submissionId, index) => ({
          roundId: input.roundId,
          voterId: input.voterId,
          submissionId,
          rank: index + 1,
        })),
      )
      .returning()
  })
}

/** Whether this member's ballot is in. One row is a ballot; there is no partial one. */
export async function hasVoted(db: Db, roundId: string, voterId: string): Promise<boolean> {
  const [row] = await db
    .select({ one: sql<number>`1` })
    .from(votes)
    .where(and(eq(votes.roundId, roundId), eq(votes.voterId, voterId)))
    .limit(1)

  return row !== undefined
}

/**
 * How many eligible voters have balloted, which is what `voting` is waiting for.
 *
 * Distinct voters, not rows: a ballot is several rows and counting them would close
 * every round the moment one member ranked three films. SPEC.md § "A phase ends when
 * its work is done" compares this against the number of submissions, because an
 * eligible voter is a member with a film in the round.
 */
export async function countBallotedVoters(db: Db, roundId: string): Promise<number> {
  const [row] = await db
    .select({ voters: countDistinct(votes.voterId) })
    .from(votes)
    .where(eq(votes.roundId, roundId))

  return row?.voters ?? 0
}

/**
 * Which eligible voters have a ballot in.
 *
 * The ids rather than `countBallotedVoters`' tally, because the 48-hour voting warning
 * goes to the voters who have NOT balloted and a count cannot say who they are. The
 * count stays: it is what the phase derivation takes, and SPEC.md § "A phase ends when
 * its work is done" is explicit that nothing downstream of voting is measured from a
 * ballot, so the phase must not start reading identities it does not need.
 */
export async function listBallotedVoterIds(db: Db, roundId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ voterId: votes.voterId })
    .from(votes)
    .where(eq(votes.roundId, roundId))
    .orderBy(asc(votes.voterId))

  return rows.map((row) => row.voterId)
}

/**
 * One member's own ballot, best first.
 *
 * Safe at every phase: it carries only the caller's own ranking, which they wrote.
 * Nothing here reveals who submitted the films it names -- the ids are the ones the
 * redacted lineup already gave them.
 */
export async function getMyBallot(db: Db, roundId: string, voterId: string): Promise<VoteRow[]> {
  return db
    .select()
    .from(votes)
    .where(and(eq(votes.roundId, roundId), eq(votes.voterId, voterId)))
    .orderBy(asc(votes.rank))
}
