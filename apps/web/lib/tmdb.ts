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

import { castCachedPerFilm } from '@movie-league/core'
import type { FilmInput } from '@movie-league/db'
import { tmdbApiBase, tmdbReadAccessToken } from '@/lib/env'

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

/**
 * Raise, and say so in the server log on the way out.
 *
 * Every caller turns a `TmdbError` into a 503 carrying one fixed sentence, which is
 * right for the member and useless for whoever has to fix it -- and until beta, that
 * sentence was the only trace the failure left anywhere. Three routes caught this
 * error and not one of them logged it, so a deployed site whose search had never once
 * worked produced an empty log.
 *
 * `console.error` because that is what `lib/notifier.ts` does for the same class of
 * failure, and because it is what reaches Vercel's runtime logs with no collector to
 * set up. The path is named, never the query -- a member's search terms are theirs --
 * and never the token, which is a header and not in the URL.
 */
function failed(path: string, detail: string): TmdbError {
  console.error(`tmdb: ${path} ${detail}`)
  return new TmdbError(`TMDB ${detail}`)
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
 * Where to watch a film, in one region. Every list is provider *names* -- TMDB's logos
 * come with their own usage rules, and a name is what a member needs to go and look.
 */
export interface WatchProviders {
  /** The ISO 3166-1 country the answer is for, echoed back so the card can say it. */
  readonly region: string
  /** TMDB's own page for this film's availability. Their docs ask us to link it. */
  readonly link: string | null
  readonly stream: readonly string[]
  readonly rent: readonly string[]
  readonly buy: readonly string[]
}

interface TmdbProvider {
  readonly provider_name?: unknown
  readonly display_priority?: unknown
}

interface TmdbProvidersPayload {
  readonly results?: Record<
    string,
    | {
        link?: unknown
        flatrate?: readonly TmdbProvider[]
        free?: readonly TmdbProvider[]
        ads?: readonly TmdbProvider[]
        rent?: readonly TmdbProvider[]
        buy?: readonly TmdbProvider[]
      }
    | undefined
  >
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
  const url = new URL(`${tmdbApiBase()}${path}`)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)

  // Read OUTSIDE the try, and this is the whole point of the line being here rather
  // than inline in the headers below. `tmdbReadAccessToken` throws when the variable
  // is unset; thrown inside the try it was caught by the `catch` and rewrapped as
  // "TMDB could not be reached", which every caller turns into a 503 reading "try
  // again in a minute". A server with no API key is not an outage and will not fix
  // itself in a minute -- it is a deployment missing a variable, it stays broken
  // until somebody sets one, and it has to reach the logs saying so. Out here it
  // stays a plain Error, which the routes rethrow and Next logs as a 500.
  //
  // Found in beta: film search answered 503 on the deployed site for every query,
  // with nothing in the logs, because this call was two lines further down.
  const token = tmdbReadAccessToken()

  let response: Response
  try {
    response = await fetch(url.href, {
      headers: {
        authorization: `Bearer ${token}`,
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
    throw failed(path, `could not be reached: ${(error as Error).message}`)
  }

  if (response.status === 404) return null
  // 401 is the one worth naming, because it is not an outage either: the token is
  // present but wrong, expired, or revoked, and no amount of retrying fixes it.
  if (!response.ok) {
    throw failed(
      path,
      response.status === 401 ? 'rejected our token (401)' : `answered ${response.status}`,
    )
  }

  try {
    return (await response.json()) as T
  } catch {
    throw failed(path, 'sent something that was not JSON')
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
    // The first `castCachedPerFilm` names in TMDB's billing order, and `leadActor` is
    // the first of them. The two columns are CHECKed against each other in the
    // database, so they are read out of one array here rather than looked up twice.
    ...billedCast(movie),
    // `films` constrains these two to be present or absent together: the overlap
    // warning names the collection, so an id with no name would warn about nothing.
    collectionId: collectionName === null ? null : collectionId,
    collectionName: collectionId === null ? null : collectionName,
    trailerKey: trailerKeyOf(movie),
  }
}

/**
 * Where a film can be streamed, rented or bought in one country, today.
 *
 * **Not cached in `films`, deliberately.** Everything else this module fetches is a
 * property of the film -- its director does not change. This is a property of the film
 * *and a country and a week*: a title leaves one service and appears on another, and
 * five members of one league can be in five different countries. A column would be
 * stale the day after it was written and wrong for everyone but whoever filled it.
 *
 * **TMDB's terms for this endpoint are stricter than for the rest of the API**: "In
 * order to use this data you must attribute the source of the data as JustWatch. If we
 * find any usage not complying with these terms we will revoke access to the API." So
 * the card renders that attribution, and `link` -- the TMDB page their docs ask us to
 * send people to -- is passed through rather than dropped.
 *
 * Null means TMDB has nothing for this film in this region, which is different from
 * TMDB being down: that raises, like every other call here.
 *
 * "Not cached" means not cached by **us**, in a column we would have to invalidate.
 * The request still goes through `get`, so Next holds an identical one for an hour --
 * which is the right order of magnitude for data that moves weekly, and is what keeps
 * five members opening the same card off five round trips.
 */
export async function getWatchProviders(
  tmdbId: number,
  region: string,
): Promise<WatchProviders | null> {
  const payload = await get<TmdbProvidersPayload>(`/movie/${tmdbId}/watch/providers`, {})
  const forRegion = payload?.results?.[region]
  if (!forRegion) return null

  const providers: WatchProviders = {
    region,
    link: str(forRegion.link),
    // The three ways to watch something, kept apart because they cost different
    // amounts. `ads` and `free` are folded into `stream`: from a member's point of
    // view "it is there without paying for it tonight" is one answer.
    stream: namesOf(forRegion.flatrate, forRegion.free, forRegion.ads),
    rent: namesOf(forRegion.rent),
    buy: namesOf(forRegion.buy),
  }

  // TMDB answers with a region key holding nothing but a link often enough to matter.
  const nothing =
    providers.stream.length === 0 && providers.rent.length === 0 && providers.buy.length === 0
  return nothing ? null : providers
}

/** Provider names, de-duplicated, in TMDB's own display-priority order. */
function namesOf(...lists: (readonly TmdbProvider[] | undefined)[]): string[] {
  const seen = new Set<string>()
  for (const list of lists) {
    for (const provider of [...(list ?? [])].sort(
      (left, right) => (num(left.display_priority) ?? 0) - (num(right.display_priority) ?? 0),
    )) {
      const name = str(provider.provider_name)
      if (name !== null) seen.add(name)
    }
  }
  return [...seen]
}

/**
 * The top-billed names, and the first of them.
 *
 * TMDB orders `cast` by billing and keeps that order stable, which is what makes
 * "first" mean the same thing on every refresh -- the overlap warning compares
 * `leadActor` between two films, so a field that reshuffled would make the warning
 * reshuffle with it.
 */
function billedCast(movie: TmdbMoviePayload): Pick<FilmInput, 'leadActor' | 'topCast'> {
  const topCast = (movie.credits?.cast ?? [])
    .flatMap((member) => {
      const name = str(member.name)
      return name === null ? [] : [name]
    })
    .slice(0, castCachedPerFilm)

  // `?? null`, not `?? undefined`: a film TMDB credits nobody for stores a null lead
  // actor beside an empty array, which is the one pairing the CHECK also allows.
  return { leadActor: topCast[0] ?? null, topCast }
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
