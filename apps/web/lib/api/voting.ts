/**
 * What a member may be told about the voting half of a round, and the one thing they
 * can do to it.
 *
 * The rules are `canSubmitBallot`, `validateBallot` and `ballotCost` in
 * `@movie-league/core`; this resolves the facts they take and turns them into JSON.
 *
 * **Note what is not here.** There is no "everybody's ballots" shape, at any phase.
 * SPEC.md § Visibility rule 4 keeps a ballot private to its author until the round
 * finalises, and M8's results are what will read them all. The only ranking this file
 * can build is the caller's own, and the only thing it says about anyone else is a
 * count.
 */

import { ballotCost, type BallotCost, type RankedFilm } from '@movie-league/core'
import { countBallotedVoters, getMyBallot, listSubmissionOwners, type Db } from '@movie-league/db'

/**
 * The caller's own ballot, and how far the round has got.
 *
 * `ranking` is submission ids, best first -- the same ids the redacted lineup is keyed
 * by, so the client joins the two and nothing here needs to repeat a film's title. Null
 * means "not voted", which is distinct from an empty ballot: an empty ballot cannot
 * exist, because a ballot that ranks nothing is refused.
 */
export interface BallotFacts {
  readonly ranking: readonly string[] | null
  /**
   * How many eligible voters have balloted, and how many there are.
   *
   * A count names nobody, exactly as "2 of 3 films in" does during `submitting`. An
   * eligible voter is a member with a film in the round, which is why the denominator
   * is the submission count and not the roster.
   */
  readonly votersIn: number
  readonly eligibleVoters: number
  /**
   * Whether the caller is an eligible voter: a member with a film in this round.
   *
   * SPEC.md § Scoring, "No submission -- cannot vote". The route refuses their ballot
   * with 403 and this is what lets the page say so instead of rendering a form that
   * cannot be submitted. `cost` is zeroed for them, because a member who cannot vote
   * cannot skip either -- they score 0 whatever happens, and a penalty beside that
   * would be arithmetic about a ballot they will never cast.
   */
  readonly eligible: boolean
  /** What the caller would pay today for the films they have not ranked. */
  readonly cost: BallotCost
}

/**
 * The ballot facts for one viewer, or null when the round has no ballot to speak of.
 *
 * Null before the lineup is out, for the same reason `buildLineup` returns null: there
 * is nothing to rank yet and nothing to count, and a zero would read as "nobody has
 * voted" on a round where voting has not been invented.
 */
export async function buildBallotFacts(
  db: Db,
  roundId: string,
  userId: string,
  submissionCount: number,
  /** Whether the caller has a film in this round, which is what makes them a voter. */
  submitted: boolean,
  lineupVisible: boolean,
): Promise<BallotFacts | null> {
  if (!lineupVisible) return null

  const mine = await getMyBallot(db, roundId, userId)
  const votersIn = await countBallotedVoters(db, roundId)

  // E is the films this voter could rank: everyone else's. A member who did not submit
  // is not a voter at all, so there is no E and no cost -- not "all of them skipped",
  // which would put a penalty on screen for a ballot the API would refuse.
  const eligibleFilms = submitted ? Math.max(0, submissionCount - 1) : 0

  return {
    ranking: mine.length === 0 ? null : mine.map((row) => row.submissionId),
    votersIn,
    eligibleVoters: submissionCount,
    eligible: submitted,
    cost: ballotCost(eligibleFilms, mine.length),
  }
}

/**
 * Who submitted what, for `validateBallot` to check a ranking against.
 *
 * **Server-side only, and never serialised.** This is `submissions.user_id`, which
 * SPEC.md § Visibility rule 2 makes a security property -- it is read here to answer
 * "is this the voter's own film", and the answer that leaves this process is a refusal
 * code. `client-boundary.test.ts` pins the query to this module so a page cannot reach
 * for it.
 */
export const ballotTargets = (db: Db, roundId: string) => listSubmissionOwners(db, roundId)

/**
 * The `ranking` field of a PUT body, or null if it is not one.
 *
 * Parsed rather than trusted: everything past this point is `validateBallot`'s job, but
 * it takes numbers and strings, and a client sending `{rank: "1"}` would otherwise
 * reach the contiguity check as a value that is neither a gap nor a place.
 */
export function parseRanking(value: unknown): RankedFilm[] | null {
  if (!Array.isArray(value)) return null

  const ranked: RankedFilm[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) return null
    const { submissionId, rank } = entry as Record<string, unknown>
    if (typeof submissionId !== 'string' || typeof rank !== 'number') return null
    ranked.push({ submissionId, rank })
  }

  return ranked
}
