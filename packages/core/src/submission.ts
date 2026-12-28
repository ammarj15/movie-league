/**
 * Whether a member may pick a given film, and what they should be warned about first.
 *
 * SPEC.md § Submit states three rules, and the shape of this file is the distinction
 * between them. Two are **blocks** -- a film already in the round, and a film the league
 * has played before -- and the third is a **warning** that exists to be clicked through.
 * Keeping the click-through here rather than as an `if` in a route is what stops it
 * quietly becoming a fourth block: a refusal nobody can get past is one `&&` away, and a
 * route is not where that would be noticed.
 *
 * Note what the warning is allowed to say. During `submitting` the lineup is hidden --
 * SPEC.md § Visibility rule 2 makes that a security property, not a nicety -- so an
 * overlap names the shared *thing* and never the film or the member it came from.
 */

import { minSubmissionsPerRound } from './config'

export interface FilmFacts {
  readonly tmdbId: number
  readonly title: string
  /** Null when TMDB has no director credited, which happens on older and smaller films. */
  readonly director: string | null
  /** Top-billed, which is TMDB's first cast entry. */
  readonly leadActor: string | null
  readonly collectionId: number | null
  readonly collectionName: string | null
}

/** The three things SPEC.md § Edge cases asks us to warn about: "director / lead actor / franchise". */
export type OverlapKind = 'director' | 'lead_actor' | 'collection'

export interface Overlap {
  readonly kind: OverlapKind
  /** The shared thing itself -- a person's name, or a collection's. Never a film, never a member. */
  readonly value: string
}

export interface SubmissionInput {
  readonly pick: FilmFacts
  /** The other films already in this round. The member's own is never among them. */
  readonly others: readonly FilmFacts[]
  /** Films this league has played in an earlier counting round, of any season. */
  readonly playedTmdbIds: readonly number[]
  /** Whether the member has already been shown the overlap warning and said yes. */
  readonly acknowledgedOverlap: boolean
}

export type SubmissionRefusal =
  | 'duplicate_in_round'
  | 'already_played'
  /** Not a block. The member has not seen the warning yet; it is sent with this refusal. */
  | 'overlap_unacknowledged'

export type SubmissionDecision =
  | { readonly allowed: true; readonly overlaps: readonly Overlap[] }
  | {
      readonly allowed: false
      readonly refusal: SubmissionRefusal
      readonly overlaps: readonly Overlap[]
    }

/**
 * Every kind of overlap the pick has with the rest of the round, each reported once.
 *
 * Once, not once per film: three films by the same director is still one fact the
 * member needs, and listing it three times would also leak how many of them there are.
 * A null on either side is not a match -- two films TMDB has no director for do not
 * share one.
 */
export function findOverlaps(pick: FilmFacts, others: readonly FilmFacts[]): Overlap[] {
  const overlaps: Overlap[] = []

  const shares = (kind: OverlapKind, value: string) => {
    if (!overlaps.some((found) => found.kind === kind && found.value === value)) {
      overlaps.push({ kind, value })
    }
  }

  for (const other of others) {
    if (pick.director !== null && pick.director === other.director) {
      shares('director', pick.director)
    }
    if (pick.leadActor !== null && pick.leadActor === other.leadActor) {
      shares('lead_actor', pick.leadActor)
    }
    if (pick.collectionId !== null && pick.collectionId === other.collectionId) {
      // `films` constrains the id and the name to be present or absent together, so
      // the name is there whenever the id matched.
      shares('collection', pick.collectionName ?? other.collectionName ?? '')
    }
  }

  return overlaps
}

/**
 * The answer to "may I submit this film", and what to say about it.
 *
 * The blocks are checked first, and acknowledging a warning cannot buy past either of
 * them: a click-through is consent to a risk the member is taking, not permission to
 * break a rule the league has. The overlaps are returned either way, so a successful
 * submission can still show what it overlapped with.
 */
export function decideSubmission(input: SubmissionInput): SubmissionDecision {
  const overlaps = findOverlaps(input.pick, input.others)

  // SPEC.md § Submit step 2 lists the round before the league, and so does this: a
  // member can do something about a duplicate right now, by picking again.
  if (input.others.some((other) => other.tmdbId === input.pick.tmdbId)) {
    return { allowed: false, refusal: 'duplicate_in_round', overlaps }
  }

  if (input.playedTmdbIds.includes(input.pick.tmdbId)) {
    return { allowed: false, refusal: 'already_played', overlaps }
  }

  if (overlaps.length > 0 && !input.acknowledgedOverlap) {
    return { allowed: false, refusal: 'overlap_unacknowledged', overlaps }
  }

  return { allowed: true, overlaps }
}

/**
 * Whether a member may take their pick back out of the round.
 *
 * SPEC.md § Edge cases: "Member withdraws, dropping the round below 3 | Rejected.
 * Withdrawal is blocked once the round has reached 3 submissions." The count is of the
 * round as it stands, including the withdrawer's own film -- a round of exactly three
 * is the smallest one that can run, and letting it fall to two would strand everybody
 * else's work.
 */
export const canWithdrawSubmission = (
  submissionsInRound: number,
  config: { minSubmissionsPerRound: number } = { minSubmissionsPerRound },
): boolean => submissionsInRound < config.minSubmissionsPerRound
