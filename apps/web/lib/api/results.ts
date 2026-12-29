/**
 * Results night: the frozen scores, and the arithmetic behind each one.
 *
 * This file is to `round_results` what `watching.ts` is to the lineup -- the one place
 * the shape can be built, with the phase gate inside it rather than in a route. The
 * gate is `submittersAreVisible`, and it is deliberately the **same** predicate the
 * lineup uses rather than a third one of its own: scores, submitter identity and
 * reactions are revealed by one instant, the completed write, and three predicates for
 * one instant are three ways for them to disagree.
 *
 * **Two numbers, two sources.** The score is read from `round_results` and never
 * recomputed -- SPEC.md § Data model: "Recomputing a finalised round is a bug." The
 * *itemisation* beside it is derived from `votes`, which cannot change either: a ballot
 * is final when submitted and `castBallot` refuses one once the round has closed. So
 * the two cannot drift, and the API test asserts that they agree rather than trusting
 * the argument.
 *
 * SPEC.md § Visibility rule 4 is what makes the itemisation publishable at all:
 * "every member can reconstruct every other member's full ranking once the round
 * closes -- you will know who ranked your film last. That is intended, not a leak: it
 * is the substance of results night."
 */

import {
  roundBreakdown,
  submittersAreVisible,
  type Award,
  type RoundPhase,
} from '@movie-league/core'
import {
  listDisplayNames,
  listRoundResults,
  listRoundSubmissions,
  readScoringInput,
  type Db,
} from '@movie-league/db'
import { serialiseFilm } from '@/lib/api/films'

/** What one voter gave one film, as a reader of results night sees it. */
export interface RevealedAward {
  readonly voterId: string
  readonly displayName: string
  /** The place they put it in, or null when they skipped it. */
  readonly rank: number | null
  readonly points: number
}

export interface MemberResult {
  readonly userId: string
  readonly displayName: string
  /** Their film, or null for a member who had none in this round. */
  readonly film: {
    readonly submissionId: string
    readonly film: ReturnType<typeof serialiseFilm>
  } | null
  readonly pointsReceived: number
  readonly filmsSkipped: number
  readonly penalty: number
  readonly score: number
  readonly isRoundWinner: boolean
  /**
   * Who gave their film what, best first. Empty for a member with no film -- they
   * received nothing because there was nothing of theirs to receive it.
   */
  readonly awards: readonly RevealedAward[]
}

export interface RoundResults {
  readonly roundId: string
  readonly finalisedAt: string
  /** E: the films each voter was eligible to rank. First place was worth this many. */
  readonly eligibleFilms: number
  /** In roster order, not score order -- the client sorts, so both views are available. */
  readonly results: readonly MemberResult[]
}

/**
 * The round's results, or null when there are none to show.
 *
 * Null rather than an empty list, on the same three-state convention the lineup uses:
 * a client can tell "not published yet" from "published and empty", which cannot
 * happen but would otherwise render as a round nobody scored in.
 *
 * Names come from `listDisplayNames` over the ids that were actually scored, which is
 * the same query `buildStandings` uses and deliberately not the league's **active**
 * roster. Two reasons: a member who never submitted has no row in any of this round's
 * tables but does have a `round_results` row of zeroes, and a member kicked between
 * seasons is not on the active roster at all -- their rows are kept precisely so a
 * finished round stays attributable. Reading the roster here named them "A former
 * member" on this page while the archive named them properly, for the same person in
 * the same league. Found by M8's pre-review.
 */
export async function buildResults(
  db: Db,
  roundId: string,
  phase: RoundPhase,
): Promise<RoundResults | null> {
  if (!submittersAreVisible(phase)) return null

  const stored = await listRoundResults(db, roundId)
  if (stored.length === 0) return null

  const scoring = await readScoringInput(db, roundId)
  const films = new Map((await listRoundSubmissions(db, roundId)).map((row) => [row.userId, row]))
  const memberNames = await listDisplayNames(
    db,
    stored.map((row) => row.userId),
  )
  const nameOf = (userId: string) => memberNames.get(userId) ?? 'A former member'

  // Derived from the same immutable rows the scores were computed from, and used only
  // to itemise them. `scoreRound` is not called again: every number below that a
  // member's standing depends on comes from `round_results`.
  const received = new Map<string, Award[]>()
  for (const award of scoring === null ? [] : roundBreakdown(scoring)) {
    received.set(award.recipientId, [...(received.get(award.recipientId) ?? []), award])
  }

  return {
    roundId,
    finalisedAt: stored[0]!.finalisedAt.toISOString(),
    eligibleFilms: Math.max(0, (scoring?.submissions.length ?? 0) - 1),
    results: stored.map((row) => {
      const submission = films.get(row.userId)

      return {
        userId: row.userId,
        displayName: nameOf(row.userId),
        film:
          submission === undefined
            ? null
            : { submissionId: submission.id, film: serialiseFilm(submission.film) },
        pointsReceived: row.pointsReceived,
        filmsSkipped: row.filmsSkipped,
        penalty: row.penalty,
        score: row.score,
        isRoundWinner: row.isRoundWinner,
        awards: (received.get(row.userId) ?? [])
          .map((award) => ({
            voterId: award.voterId,
            displayName: nameOf(award.voterId),
            rank: award.rank,
            points: award.points,
          }))
          // Best first, which puts a skip -- always the minimum -- last. Ties break on
          // the name so two voters who gave the same film the same points have one
          // order rather than whichever the map happened to yield.
          .sort(
            (left, right) =>
              right.points - left.points || left.displayName.localeCompare(right.displayName, 'en'),
          ),
      }
    }),
  }
}
