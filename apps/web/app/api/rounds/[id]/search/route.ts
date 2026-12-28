import { listPlayedTmdbIds } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { badRequest, conflict, ok, serviceUnavailable } from '@/lib/api/respond'
import { resolveRound } from '@/lib/api/seasons'
import { searchFilms, TmdbError } from '@/lib/tmdb'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * TMDB search, proxied.
 *
 * SPEC.md § Visibility rule 7: "TMDB is proxied. The API key is server-side only; the
 * browser never sees it." Membership is checked before TMDB is called at all, so an
 * outsider holding a round id cannot spend our rate limit either.
 *
 * **Results say whether the league has PLAYED a film, and never whether somebody has
 * picked it in THIS round.** The first is public -- it is in finished rounds anybody in
 * the league can read -- and saves a member the trouble of choosing a film they cannot
 * have. The second is the hidden lineup, and a flag on a search result would let any
 * member reconstruct it by typing: search, read the flags, repeat. That is exactly the
 * attack SPEC.md § Visibility rule 2 exists to stop, and no convenience is worth it.
 * The duplicate is refused at submit time instead, one film at a time, which SPEC.md
 * § Edge cases requires anyway.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, league } = resolved.context

  // Searching is for picking. A round that is not taking films has nothing to search
  // for, and refusing keeps the proxy's surface as small as the feature needs.
  if (phase !== 'submitting') {
    return conflict('round_not_open', 'This round is not taking films.')
  }

  const query = new URL(request.url).searchParams.get('q')?.trim() ?? ''
  if (query.length === 0) {
    return badRequest('Type something to search for.', 'empty_query')
  }

  let results
  try {
    results = await searchFilms(query)
  } catch (error) {
    // SPEC.md § Edge cases: "TMDB is down | Search returns a clear error; cached film
    // data continues to serve." 503 rather than 500 -- the request was fine and
    // retrying in a minute is the right thing to do.
    if (error instanceof TmdbError) {
      return serviceUnavailable('Film search is unavailable right now. Try again in a minute.')
    }
    throw error
  }

  const played = new Set(await listPlayedTmdbIds(getDb(), league.id, round.id))

  return ok({
    results: results.map((film) => ({ ...film, alreadyPlayed: played.has(film.tmdbId) })),
  })
}
