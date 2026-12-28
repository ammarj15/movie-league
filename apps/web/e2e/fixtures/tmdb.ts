/**
 * TMDB, in the three shapes `lib/tmdb.ts` asks for.
 *
 * Reached because `TMDB_API_BASE` points here, which means the **real** proxy client is
 * still the thing doing the work: it builds the query string, sets the bearer header,
 * appends `credits,videos` to the detail call, maps a 404 to null and everything else to
 * a `TmdbError`. A stubbed `searchFilms` would have tested none of that, and SPEC.md
 * § Visibility rule 7 is a rule about this module's behaviour, not about its signature.
 *
 * **It checks the token.** A request with no bearer, or with the wrong one, gets a 401
 * exactly as TMDB would -- so "the proxy sends the key, server-side" is a thing a test
 * can prove by watching a search succeed, and "the browser never sees it" is a thing
 * that would break loudly if a client component ever tried to call TMDB itself.
 */

import { everyFilm, filmByTmdbId, type CatalogueFilm } from './catalogue'
import { listen, type FixtureServer } from './http'

export interface FakeTmdb extends FixtureServer {
  /** How many requests arrived, by path shape. Lets a spec assert the proxy was used. */
  readonly calls: { search: number; detail: number; providers: number }
}

export async function startTmdb(readAccessToken: string, port: number): Promise<FakeTmdb> {
  const calls = { search: 0, detail: 0, providers: 0 }

  const server = await listen((request, url, reply) => {
    if (request.headers.authorization !== `Bearer ${readAccessToken}`) {
      // TMDB's own shape for this, which `lib/tmdb.ts` turns into a `TmdbError` rather
      // than into an empty result list.
      return reply(401, { status_code: 7, status_message: 'Invalid API key.', success: false })
    }

    if (url.pathname === '/3/search/movie') {
      calls.search += 1
      const query = (url.searchParams.get('query') ?? '').trim().toLowerCase()
      // Substring, case-insensitive, catalogue order -- which stands in for TMDB's
      // relevance ranking. The app never relies on the ordering, and a spec that typed
      // a whole title gets exactly one row back.
      const results = query
        ? everyFilm.filter((entry) => entry.title.toLowerCase().includes(query)).map(asMovie)
        : []
      return reply(200, { page: 1, total_pages: 1, total_results: results.length, results })
    }

    const detail = /^\/3\/movie\/(\d+)$/u.exec(url.pathname)
    if (detail) {
      calls.detail += 1
      const entry = filmByTmdbId.get(Number(detail[1]))
      // A 404 is an answer -- "no such film" -- and the proxy is written to tell it
      // apart from TMDB being down. Answering 500 here would hide that distinction.
      return entry
        ? reply(200, { ...asMovie(entry), ...creditsAndVideos(entry) })
        : reply(404, {
            status_code: 34,
            status_message: 'The resource you requested could not be found.',
            success: false,
          })
    }

    const providers = /^\/3\/movie\/(\d+)\/watch\/providers$/u.exec(url.pathname)
    if (providers) {
      calls.providers += 1
      const entry = filmByTmdbId.get(Number(providers[1]))
      return entry ? reply(200, providersFor(entry)) : reply(200, { id: 0, results: {} })
    }
  }, port)

  return { ...server, calls }
}

const asMovie = (entry: CatalogueFilm) => ({
  id: entry.tmdbId,
  title: entry.title,
  release_date: `${entry.year}-06-01`,
  // Deliberately repeats neither the title nor the director: a card renders both of
  // those in their own right, and an overview echoing them makes every `getByText` on
  // this page ambiguous.
  overview: `An invented film, number ${entry.tmdbId}, for the end-to-end suite.`,
  poster_path: `/poster-${entry.tmdbId}.jpg`,
  backdrop_path: `/backdrop-${entry.tmdbId}.jpg`,
  runtime: entry.runtime,
  belongs_to_collection: entry.collection
    ? { id: entry.collection.id, name: entry.collection.name }
    : null,
})

/**
 * What `append_to_response=credits,videos` adds.
 *
 * The crew list deliberately carries a non-director first: `lib/tmdb.ts` takes the
 * first member whose `job` is `Director`, and a list where that is also simply the
 * first entry would pass even if the filter were dropped.
 */
const creditsAndVideos = (entry: CatalogueFilm) => ({
  credits: {
    cast: entry.cast.map((name, order) => ({ name, order })),
    crew: [
      { job: 'Original Music Composer', name: `Composer ${entry.tmdbId}` },
      { job: 'Director', name: entry.director },
      { job: 'Editor', name: `Editor ${entry.tmdbId}` },
    ],
  },
  videos: {
    results: [
      // Unofficial first, for the same reason: the client prefers the official one, and
      // a single-entry list could not tell whether it had.
      { site: 'YouTube', type: 'Trailer', key: `fan-${entry.tmdbId}`, official: false },
      { site: 'Vimeo', type: 'Trailer', key: `wrong-site-${entry.tmdbId}`, official: true },
      { site: 'YouTube', type: 'Trailer', key: `trailer-${entry.tmdbId}`, official: true },
    ],
  },
})

/**
 * Where to watch it, which SPEC.md § Watch fetches live per region and never caches.
 *
 * Two regions with different answers, because "the streaming answer differs per
 * country" is the reason that endpoint exists at all.
 */
const providersFor = (entry: CatalogueFilm) => ({
  id: entry.tmdbId,
  results: {
    GB: {
      link: `https://www.themoviedb.org/movie/${entry.tmdbId}/watch?locale=GB`,
      flatrate: [{ provider_name: 'Fixture Stream GB', display_priority: 1 }],
      rent: [{ provider_name: 'Fixture Rentals', display_priority: 2 }],
    },
    US: {
      link: `https://www.themoviedb.org/movie/${entry.tmdbId}/watch?locale=US`,
      flatrate: [{ provider_name: 'Fixture Stream US', display_priority: 1 }],
    },
  },
})
