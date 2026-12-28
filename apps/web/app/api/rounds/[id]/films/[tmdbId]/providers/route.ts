import { lineupIsVisible } from '@movie-league/core'
import { listRoundTmdbIds } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { badRequest, conflict, notFound, ok, serviceUnavailable } from '@/lib/api/respond'
import { resolveRound } from '@/lib/api/seasons'
import { getWatchProviders, TmdbError } from '@/lib/tmdb'

interface Context {
  params: Promise<{ id: string; tmdbId: string }>
}

/** ISO 3166-1 alpha-2, which is how TMDB keys this answer. */
const regionPattern = /^[A-Za-z]{2}$/u

/**
 * The region to answer for when the client does not say.
 *
 * TMDB's own default, and the largest catalogue, so an unknown region gets a useful
 * answer rather than an empty one. The client sends the browser's region when it has
 * one; there is no column for a member's country and SPEC.md does not ask for one.
 */
const defaultRegion = 'US'

/**
 * Where to watch one film in one country, fetched live.
 *
 * SPEC.md § Watch step 2 puts "where to stream it in the member's region" on the film
 * card. It is the one piece of TMDB data this app does **not** cache in `films`: it is
 * a property of the film *and* a country *and* a week, and five members of one league
 * can be in five different countries. A column would be stale and wrong for everyone
 * but whoever filled it.
 *
 * Same proxy discipline as search -- SPEC.md § Visibility rule 7. Membership is checked
 * before TMDB is called, and the film has to be one in **this round's revealed
 * lineup**: that keeps the route from becoming a general-purpose TMDB proxy anybody
 * with a session can spend our rate limit through, and it means the route cannot answer
 * for a film whose existence in the round is still hidden.
 *
 * TMDB's terms for this endpoint are stricter than for the rest of their API -- the
 * data must be attributed to **JustWatch** -- which the film card does. See
 * `lib/tmdb.ts` and SETUP.md § 4.
 */
export async function GET(request: Request, context: Context): Promise<Response> {
  const { id, tmdbId } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { phase, round } = resolved.context

  if (!lineupIsVisible(phase)) {
    return conflict('round_not_watchable', 'The lineup for this round is not out yet.')
  }

  const wanted = Number(tmdbId)
  // One column from one table, rather than the whole lineup with its film join and
  // its user ids, to answer a yes-or-no question. M1's pool is deliberately `max: 1`,
  // so a query nobody renders is a query somebody else is waiting behind.
  const inLineup =
    Number.isInteger(wanted) && (await listRoundTmdbIds(getDb(), round.id)).includes(wanted)
  // Not 400: a film that is not in this round is a film this caller has no business
  // asking us about, and the answer is the one every out-of-reach thing gets.
  if (!inLineup) return notFound()

  const asked = new URL(request.url).searchParams.get('region') ?? defaultRegion
  if (!regionPattern.test(asked)) {
    return badRequest('That is not a two-letter country code.', 'bad_region')
  }

  try {
    // Upper-cased because TMDB keys its answer that way and `navigator.language` does
    // not promise to: `en-us` is a perfectly ordinary thing for a browser to report.
    const providers = await getWatchProviders(wanted, asked.toUpperCase())
    return ok({ providers })
  } catch (error) {
    // The same 503 search and submission give for the same failure, so a client
    // branching on the status does not have to know which route it called.
    if (error instanceof TmdbError) {
      return serviceUnavailable('Where-to-watch is unavailable right now. Try again in a minute.')
    }
    throw error
  }
}
