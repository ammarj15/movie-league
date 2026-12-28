/**
 * What the submission routes need before they can decide anything.
 *
 * As with `roster.ts` and `seasons.ts`, no rule lives here: `decideSubmission` and
 * `canWithdrawSubmission` are in `@movie-league/core`. This resolves the facts they
 * take, and turns a refusal into the response a client sees.
 */

import type { FilmFacts, Overlap, SubmissionRefusal } from '@movie-league/core'
import type { FilmRow } from '@movie-league/db'
import { conflict } from '@/lib/api/respond'

/** The columns the rules compare. Everything else about a film is for rendering. */
export const factsOf = (film: FilmRow): FilmFacts => ({
  tmdbId: film.tmdbId,
  title: film.title,
  director: film.director,
  leadActor: film.leadActor,
  collectionId: film.collectionId,
  collectionName: film.collectionName,
})

/**
 * A refusal, as a member reads it.
 *
 * Every message is careful about what it gives away. SPEC.md § Edge cases wants the
 * duplicate to name "which film it is" -- which the member just picked, so it tells
 * them nothing they did not type -- while the overlap names only the shared director,
 * actor or collection. Neither ever names *who*: the lineup is hidden until submissions
 * close, and SPEC.md § Visibility rule 2 makes that a security property.
 */
export function refusalResponse(
  refusal: SubmissionRefusal,
  pick: FilmFacts,
  overlaps: readonly Overlap[],
): Response {
  if (refusal === 'duplicate_in_round') {
    return conflict(
      'duplicate_in_round',
      `${pick.title} is already in this round. Pick something else.`,
    )
  }

  if (refusal === 'already_played') {
    return conflict('already_played', `This league has already played ${pick.title}.`)
  }

  return conflict('overlap_warning', describeOverlaps(overlaps), { overlaps })
}

/** One sentence per overlap, naming the thing shared and nothing around it. */
export const describeOverlaps = (overlaps: readonly Overlap[]): string =>
  overlaps
    .map((overlap) => {
      if (overlap.kind === 'director')
        return `another film in this round is also by ${overlap.value}`
      if (overlap.kind === 'lead_actor')
        return `another film in this round also stars ${overlap.value}`
      return `another film in this round is from ${overlap.value}`
    })
    .join(', and ')
