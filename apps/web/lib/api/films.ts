/**
 * A film, as a member may see it.
 *
 * Its own module rather than a function in `seasons.ts`, because both the round
 * serialiser and the lineup builder need it and the lineup builder is what `seasons.ts`
 * calls -- one of the two had to move for the import to run one way.
 *
 * Everything here came from TMDB and is the same for every member of every league, so
 * there is nothing to redact: the redaction is about *whose* film this is, and that
 * lives in `watching.ts`.
 */

import type { FilmRow } from '@movie-league/db'

export const serialiseFilm = (film: FilmRow) => ({
  tmdbId: film.tmdbId,
  title: film.title,
  releaseYear: film.releaseYear,
  runtime: film.runtime,
  overview: film.overview,
  posterPath: film.posterPath,
  backdropPath: film.backdropPath,
  director: film.director,
  leadActor: film.leadActor,
  topCast: film.topCast,
  collectionName: film.collectionName,
  trailerKey: film.trailerKey,
})

export type FilmView = ReturnType<typeof serialiseFilm>
