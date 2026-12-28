/**
 * TMDB, reached only from the server.
 *
 * CLAUDE.md: "TMDB calls are proxied server-side. The key never reaches the browser."
 * This module is what makes that true -- it reads the token from the environment and
 * puts it in an `Authorization` header, and nothing it returns carries it. The browser
 * calls `/api/rounds/:id/search`, which calls this, which calls TMDB.
 *
 * Nothing here knows anything about leagues. It maps TMDB's payloads to the shape
 * `films` stores and raises `TmdbError` when TMDB will not answer; every rule about
 * what a member may pick lives in `@movie-league/core`.
 *
 * Attribution is required by TMDB's terms and is rendered in the UI -- see
 * `app/tmdb-attribution.tsx` and SETUP.md § 4.
 */

import type { FilmInput } from '@movie-league/db'
import { tmdbReadAccessToken } from '@/lib/env'

const apiBase = 'https://api.themoviedb.org/3'

/**
 * How long we will wait for TMDB before calling it down.
 *
 * SPEC.md § Edge cases wants "a clear error" when TMDB is down, and a hang is not one.
 * It matters more here than it would elsewhere: M1's connection pool is deliberately
 * `max: 1` for serverless, so one request parked on a dead socket serialises the whole
 * instance behind it.
 */
const timeoutMs = 8_000

/** TMDB's image CDN. Public, and unrelated to the token -- a path is useless without it. */
export const tmdbImageBase = 'https://image.tmdb.org/t/p'

/** TMDB would not answer. Never carries TMDB's response body, which could be anything. */
export class TmdbError extends Error {
  override readonly name = 'TmdbError'
}

/** What a search result needs to be choosable: enough to recognise the film. */
export interface FilmSearchResult {
  readonly tmdbId: number
  readonly title: string
  readonly releaseYear: number | null
  readonly overview: string
  readonly posterPath: string | null
}

interface TmdbSearchPayload {
  readonly results?: readonly TmdbMoviePayload[]
}

interface TmdbMoviePayload {
  readonly id?: unknown
  readonly title?: unknown
  readonly release_date?: unknown
  readonly overview?: unknown
  readonly poster_path?: unknown
  readonly backdrop_path?: unknown
  readonly runtime?: unknown
  readonly belongs_to_collection?: { id?: unknown; name?: unknown } | null
  readonly credits?: {
    readonly cast?: readonly { name?: unknown }[]
    readonly crew?: readonly { job?: unknown; name?: unknown }[]
  }
  readonly videos?: {
    readonly results?: readonly {
      site?: unknown
      type?: unknown
      key?: unknown
      official?: unknown
    }[]
  }
}

/**
 * One request to TMDB.
 *
 * A 404 is an answer -- that film does not exist -- and comes back as null so a caller
 * can say so. Everything else is TMDB failing us, and SPEC.md § Edge cases wants that
 * to reach the member as a clear error rather than as an empty list that looks like
 * "no such film".
 */
async function get<T>(path: string, query: Record<string, string>): Promise<T | null> {
  const url = new URL(`${apiBase}${path}`)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)

  let response: Response
  try {
    response = await fetch(url.href, {
      headers: {
        authorization: `Bearer ${tmdbReadAccessToken()}`,
        accept: 'application/json',
      },
      // TMDB's catalogue is not news. Letting Next cache identical queries keeps us
      // well inside their rate limit when five people search "heat" the same evening.
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    // Covers the timeout above as well as a refused connection or a DNS failure: all
    // of them are "TMDB did not answer", and all of them have to become a sentence
    // rather than an unhandled rejection in a route.
    throw new TmdbError(`TMDB could not be reached: ${(error as Error).message}`)
  }

  if (response.status === 404) return null
  if (!response.ok) throw new TmdbError(`TMDB answered ${response.status}`)

  try {
    return (await response.json()) as T
  } catch {
    throw new TmdbError('TMDB sent something that was not JSON')
  }
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value : null

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/** TMDB sends `""` for an unknown release date, and sometimes a date with no year. */
const yearOf = (releaseDate: unknown): number | null => {
  const year = Number.parseInt(String(releaseDate ?? '').slice(0, 4), 10)
  return Number.isInteger(year) ? year : null
}

/** Films matching a query, most relevant first, as TMDB orders them. */
export async function searchFilms(query: string): Promise<FilmSearchResult[]> {
  const payload = await get<TmdbSearchPayload>('/search/movie', {
    query,
    include_adult: 'false',
    language: 'en-US',
    page: '1',
  })

  return (payload?.results ?? []).flatMap((movie) => {
    const tmdbId = num(movie.id)
    const title = str(movie.title)
    if (tmdbId === null || title === null) return []

    return [
      {
        tmdbId,
        title,
        releaseYear: yearOf(movie.release_date),
        overview: str(movie.overview) ?? '',
        posterPath: str(movie.poster_path),
      },
    ]
  })
}

/**
 * Everything we cache about one film, or null if TMDB has no such film.
 *
 * `credits` and `videos` are appended to the same request rather than fetched
 * separately: three round trips per submission would be three times the rate limit for
 * data that is always wanted together.
 *
 * The director is the first crew member credited as such, and the lead actor is the
 * first cast entry -- which is TMDB's own billing order. Both are the overlap warning's
 * inputs, so "first" has to mean the same thing every time rather than "whichever the
 * API happened to list first today"; TMDB orders `cast` by billing and keeps it stable.
 */
export async function getFilmDetail(tmdbId: number): Promise<FilmInput | null> {
  const movie = await get<TmdbMoviePayload>(`/movie/${tmdbId}`, {
    append_to_response: 'credits,videos',
    language: 'en-US',
  })
  if (!movie) return null

  const id = num(movie.id)
  const title = str(movie.title)
  if (id === null || title === null) return null

  const collectionId = num(movie.belongs_to_collection?.id)
  const collectionName = str(movie.belongs_to_collection?.name)

  return {
    tmdbId: id,
    title,
    releaseYear: yearOf(movie.release_date),
    runtime: num(movie.runtime),
    overview: str(movie.overview) ?? '',
    posterPath: str(movie.poster_path),
    backdropPath: str(movie.backdrop_path),
    director: str(movie.credits?.crew?.find((member) => member.job === 'Director')?.name),
    leadActor: str(movie.credits?.cast?.[0]?.name),
    // `films` constrains these two to be present or absent together: the overlap
    // warning names the collection, so an id with no name would warn about nothing.
    collectionId: collectionName === null ? null : collectionId,
    collectionName: collectionId === null ? null : collectionName,
    trailerKey: trailerKeyOf(movie),
  }
}

/**
 * The best YouTube trailer TMDB has, or null.
 *
 * Official first, because the alternative is a fan edit or a reaction video. Only
 * YouTube, because that is the only site the player in M6 will embed.
 */
function trailerKeyOf(movie: TmdbMoviePayload): string | null {
  const videos = (movie.videos?.results ?? []).filter(
    (video) => video.site === 'YouTube' && video.type === 'Trailer' && str(video.key) !== null,
  )
  const best = videos.find((video) => video.official === true) ?? videos[0]

  return best ? str(best.key) : null
}
