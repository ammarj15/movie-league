/**
 * The lineup, redacted by phase.
 *
 * This file is where SPEC.md § Visibility rules 2 and 3 are actually enforced, and it
 * is deliberately the only place that can build the shape. Three facts are gated:
 *
 * - **the films themselves**, hidden until submissions close;
 * - **who picked each one**, hidden until the round finalises;
 * - **everybody's reactions**, hidden until the round finalises.
 *
 * The predicates are `lineupIsVisible` and `submittersAreVisible` in core. They are
 * asked here rather than in the route because every route that answers with a round --
 * `GET /api/rounds/:id`, the PUT that records a watch, the page -- goes through one
 * builder, and a second copy of the rule is how the two stop agreeing.
 *
 * Note what is absent even from the visible shape: `submissions.created_at`. Arrival
 * order is the leak the ordering rule exists to close, and a timestamp on each entry
 * would hand it back in a different field.
 */

import {
  lineupIsVisible,
  orderLineup,
  submittersAreVisible,
  type RoundPhase,
} from '@movie-league/core'
import {
  listMyWatches,
  listRoundSubmissions,
  listRoundSubmitters,
  listRoundWatches,
  type Db,
} from '@movie-league/db'
import { serialiseFilm } from '@/lib/api/films'

/** One member's reaction, once there is no longer a reason to hide it. */
export interface RevealedReaction {
  readonly userId: string
  readonly displayName: string
  readonly reaction: string
}

export interface LineupFilm {
  /** What a watch is recorded against. Says nothing about who submitted it. */
  readonly submissionId: string
  readonly film: ReturnType<typeof serialiseFilm>
  /**
   * Whether this is the caller's own pick.
   *
   * Not a leak: the caller already knows their own film, and the same response carries
   * it as `mySubmission`. It is here so the card can say so and withhold the
   * mark-watched control, rather than having the client match on a tmdb id and get it
   * wrong.
   */
  readonly mine: boolean
  /** The caller's own reaction, which they wrote. Null until they record one. */
  readonly myReaction: string | null
  /** Null until the round finalises. SPEC.md § Visibility rule 2. */
  readonly submittedBy: { readonly userId: string; readonly displayName: string } | null
  /** Null until the round finalises. SPEC.md § Visibility rule 3. */
  readonly reactions: readonly RevealedReaction[] | null
}

/**
 * Every film in the round, in the order SPEC.md's ordering rule requires, or null when
 * the phase says there is no lineup to show.
 *
 * Null rather than an empty array, so a client can tell "the lineup is not out yet"
 * from "the lineup is out and empty" -- which cannot happen, but a client that renders
 * "no films" over a hidden lineup would be its own kind of lie.
 */
export async function buildLineup(
  db: Db,
  roundId: string,
  phase: RoundPhase,
  userId: string,
): Promise<LineupFilm[] | null> {
  if (!lineupIsVisible(phase)) return null

  const submissions = await listRoundSubmissions(db, roundId)
  const myWatches = await listMyWatches(db, roundId, userId)
  const mine = new Map(myWatches.map((watch) => [watch.submissionId, watch.reaction]))

  // Read only when the phase allows them to be read at all. A query whose result is
  // thrown away is one refactor from a query whose result is returned.
  const revealed = submittersAreVisible(phase)
  const submitters = revealed ? await listRoundSubmitters(db, roundId) : []
  const watches = revealed ? await listRoundWatches(db, roundId) : []

  const bySubmission = new Map(submitters.map((row) => [row.submissionId, row]))
  const reactionsFor = new Map<string, RevealedReaction[]>()
  for (const watch of watches) {
    const list = reactionsFor.get(watch.submissionId) ?? []
    list.push({ userId: watch.userId, displayName: watch.displayName, reaction: watch.reaction })
    reactionsFor.set(watch.submissionId, list)
  }

  // Sorted on the film's own title before anything is serialised, so there is one
  // ordering and it is the one core defines.
  const ordered = orderLineup(
    submissions.map((submission) => ({
      tmdbId: submission.film.tmdbId,
      title: submission.film.title,
      submission,
    })),
  )

  return ordered.map(({ submission }) => {
    const submitter = bySubmission.get(submission.id)

    return {
      submissionId: submission.id,
      film: serialiseFilm(submission.film),
      mine: submission.userId === userId,
      myReaction: mine.get(submission.id) ?? null,
      submittedBy:
        revealed && submitter
          ? { userId: submitter.userId, displayName: submitter.displayName }
          : null,
      reactions: revealed ? (reactionsFor.get(submission.id) ?? []) : null,
    }
  })
}

/** Whether a round holds this submission, which is also "may a watch name it". */
export const filmInLineup = (lineup: readonly LineupFilm[], submissionId: string) =>
  lineup.find((entry) => entry.submissionId === submissionId) ?? null
