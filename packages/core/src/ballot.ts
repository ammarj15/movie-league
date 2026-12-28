/**
 * Whether a member may cast a given ballot, and what skipping is about to cost them.
 *
 * SPEC.md § Vote. The shape of this file is the one thing that makes voting different
 * from every other write in the league: **a ballot is final the moment it is
 * submitted.** There is no edit, which is what makes "everyone has voted" a question
 * with an answer, and therefore what makes the round able to end when its work is done
 * -- see DECISIONS.md § "A phase ends when its work is done, and a ballot is final when
 * submitted".
 *
 * Two consequences live here rather than in a route:
 *
 * - **the ranks are checked, not repaired.** A ballot of {1, 3} is refused rather than
 *   renumbered. SPEC.md § Data model: scoring awards `E - rank + 1`, so a gap could
 *   mean "second place left empty" or "two films ranked", and quietly choosing one of
 *   those for a member is choosing it on a decision they cannot take back.
 * - **the skip cost is computed here**, beside the rule that charges it, so the number
 *   shown before the button and the number `scoreRound` subtracts cannot drift apart.
 */

import { config } from './config'
import type { RoundPhase } from './round'
import type { MemberId, ScoringConfig, Submission, SubmissionId } from './scoring'

/** One line of a submitted ballot: a film, and the place the voter put it in. */
export interface RankedFilm {
  readonly submissionId: SubmissionId
  /** 1 is best. The set of ranks on a ballot must be exactly 1..k. */
  readonly rank: number
}

export interface BallotInput {
  readonly voterId: MemberId
  readonly ranked: readonly RankedFilm[]
  /** Every submission in the round, with who picked it. */
  readonly submissions: readonly Submission[]
  /** Whether this voter already has a ballot in this round. One is all they get. */
  readonly alreadyVoted: boolean
  readonly phase: RoundPhase
}

export type BallotRefusal =
  | 'not_voting'
  | 'already_voted'
  | 'no_submission'
  | 'ranked_nothing'
  | 'own_film'
  | 'not_in_round'
  | 'duplicate_film'
  | 'duplicate_rank'
  | 'ranks_not_contiguous'

/** What a member is about to pay for the films they left off. SPEC.md § Vote step 3. */
export interface BallotCost {
  /** E: the films this voter was eligible to rank, = submissions - 1. */
  readonly eligibleFilms: number
  readonly ranked: number
  readonly skipped: number
  /** `skipPenalty x skipped`, taken off their *own* film's score. */
  readonly penalty: number
}

export type BallotDecision =
  | {
      readonly allowed: true
      /** Best first, which is the shape `scoreRound` takes. */
      readonly ranking: readonly SubmissionId[]
      readonly cost: BallotCost
    }
  | { readonly allowed: false; readonly refusal: BallotRefusal }

/**
 * Whether a ballot may be cast at all right now.
 *
 * `voting` and nothing else. Not `watching`, where the films are still being seen and
 * the voting window has not opened; and not `awaiting_finalisation`, which is the
 * window between the deadline passing and the results being written -- finalisation is
 * lazy, so that window lasts until the next request, and a ballot landing in it would
 * be scored or not depending on who happened to load a page first.
 */
export const canSubmitBallot = (phase: RoundPhase): boolean => phase === 'voting'

/**
 * The films left off a ballot, and what they cost.
 *
 * SPEC.md § Vote step 3 requires this on screen *before* the button, and DECISIONS.md
 * says why that is load-bearing rather than a courtesy: it is the last thing a member
 * sees before a decision they cannot revise. `scoring.test.ts` and `ballot.test.ts`
 * both pin it against `scoreRound`, because a warning that under-states the cost is
 * worse than no warning at all.
 */
export function ballotCost(
  eligibleFilms: number,
  ranked: number,
  scoring: ScoringConfig = config,
): BallotCost {
  const skipped = Math.max(0, eligibleFilms - ranked)
  return { eligibleFilms, ranked, skipped, penalty: scoring.skipPenalty * skipped }
}

/**
 * The answer to "may I submit this ballot", and the ranking it becomes.
 *
 * The order of the checks is itself a rule, and `ballot.test.ts` pins it. The
 * questions a member can do nothing about come first -- voting is closed, you have
 * already voted, you never submitted -- because reporting a malformed ranking to
 * somebody whose ballot is already in invites them to correct and resend something
 * that was never going to be stored.
 */
export function validateBallot(input: BallotInput): BallotDecision {
  if (!canSubmitBallot(input.phase)) return refuse('not_voting')
  if (input.alreadyVoted) return refuse('already_voted')

  // An eligible voter is a member with a submission in this round. SPEC.md § Scoring:
  // "No submission -- cannot vote. Scores 0." It is also why the early close does not
  // wait for them.
  const own = input.submissions.find((submission) => submission.userId === input.voterId)
  if (!own) return refuse('no_submission')

  // A ballot that ranks nothing is refused rather than stored. It writes no `votes`
  // rows, so it would be indistinguishable from never having voted -- and "every
  // eligible voter has balloted" is the condition `voting` ends on, so an empty ballot
  // would be a member saying they are finished in a way nothing can read. It costs
  // them nothing either: SPEC.md § Scoring puts "submitted but ranked nothing" at 0,
  // which is what never voting already scores. See DECISIONS.md.
  if (input.ranked.length === 0) return refuse('ranked_nothing')

  const eligible = new Map(
    input.submissions
      .filter((submission) => submission.userId !== input.voterId)
      .map((submission) => [submission.id, submission] as const),
  )

  const films = new Set<SubmissionId>()
  const ranks = new Set<number>()
  for (const entry of input.ranked) {
    if (films.has(entry.submissionId)) return refuse('duplicate_film')
    films.add(entry.submissionId)

    if (!eligible.has(entry.submissionId)) {
      // Their own film and a film from another round are different mistakes and get
      // different answers: one is a rule they broke, the other is a request about
      // something that is not here. The route turns the second into a 404 for the
      // same reason the watch route does -- a submission id is what the hidden
      // lineup is keyed by.
      const mine = own.id === entry.submissionId
      return refuse(mine ? 'own_film' : 'not_in_round')
    }

    if (!Number.isInteger(entry.rank)) return refuse('ranks_not_contiguous')
    if (ranks.has(entry.rank)) return refuse('duplicate_rank')
    ranks.add(entry.rank)
  }

  // 1..k with no gaps. Checked as a set rather than by sorting and walking, because
  // the ballot may arrive in any order -- the ranks are what it means, not the array
  // positions, and a client that renders a different order than it numbers must not
  // have its ballot silently reversed.
  for (let rank = 1; rank <= input.ranked.length; rank += 1) {
    if (!ranks.has(rank)) return refuse('ranks_not_contiguous')
  }

  const ranking = [...input.ranked].sort((left, right) => left.rank - right.rank)

  return {
    allowed: true,
    ranking: ranking.map((entry) => entry.submissionId),
    cost: ballotCost(eligible.size, ranking.length),
  }
}

const refuse = (refusal: BallotRefusal): BallotDecision => ({ allowed: false, refusal })
