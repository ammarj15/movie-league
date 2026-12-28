/**
 * What a member may see of a round's lineup, and what they may say about a film.
 *
 * Two of the four predicates here are the security property SPEC.md § Visibility
 * states twice:
 *
 * > 2. **Submitter identity is hidden until the round is finalised.** During `watching`
 * >    and `voting`, the API must not return `submissions.user_id`, nor anything derived
 * >    from it, nor an ordering that leaks it. This is a **security property, not a UX
 * >    flourish**: the simulation showed a player who can identify the leader's film and
 * >    rank it last lifts their title chances from 29.4% to 36.1%.
 * > 3. **Reactions are hidden until finalised**, for the same reason.
 *
 * They live here, as functions of the phase, rather than as an `if` in a serialiser,
 * for the reason every other rule in this package does: a route is not where a
 * security boundary should be discoverable only by reading the route.
 */

import { filmCacheDays, reactionMaxLength } from './config'
import { LeagueError } from './league'
import { addLocalDays } from './time'
import type { RoundPhase } from './round'

/**
 * Whether the films in this round may be shown at all.
 *
 * From the moment submissions close -- SPEC.md § Watch step 1, "Once submissions close,
 * the full lineup is revealed" -- and never for a round that did not get there. A
 * cancelled or expired round can be holding one or two films; nobody is watching them,
 * they will never score, and `listPlayedTmdbIds` lets their submitters pick them again,
 * so showing them would only publish a pick its owner has not spent.
 */
export const lineupIsVisible = (phase: RoundPhase): boolean =>
  phase === 'watching' ||
  phase === 'voting' ||
  phase === 'awaiting_finalisation' ||
  phase === 'finalised'

/**
 * Whether the lineup may say who picked what, and what they said about each other's
 * films.
 *
 * Only `finalised`, which is the completed write and not merely the passing of the
 * voting deadline. `awaiting_finalisation` is the window between the two, and a ballot
 * can still arrive in it -- finalisation is lazy, so the window lasts until the next
 * request. Keying the reveal on "voting is over" rather than on the write would open
 * exactly the attack rule 2 exists to prevent, for however long that window happens to
 * be.
 */
export const submittersAreVisible = (phase: RoundPhase): boolean => phase === 'finalised'

/**
 * Whether a member may mark a film watched, or change what they said about it.
 *
 * SPEC.md § Watch step 4: "Reactions are private until results publish, and editable
 * until voting closes." Those are two different instants and this is the earlier one.
 * A reaction edited after the last ballot is in would rewrite what results night says
 * about a vote that has already been cast and can never be changed.
 */
export const canRecordWatch = (phase: RoundPhase): boolean =>
  phase === 'watching' || phase === 'voting'

/**
 * The reaction as it will be stored, or a `LeagueError` saying why not.
 *
 * Blank is a refusal rather than a stored empty string. SPEC.md § Watch step 3: "a
 * blank or whitespace-only reaction is rejected, and leaving it blank simply means no
 * watch is recorded, i.e. you haven't seen it." An empty reaction row would be a claim
 * to have watched a film with nothing to say about it -- indistinguishable from a
 * mis-tap, and still a watch when results are read.
 */
export function validateReaction(reaction: string): string {
  // Whitespace runs collapse to a single space, so the newlines a textarea lets
  // through cannot make a reaction two lines. The same normalisation league names and
  // display names get.
  const normalised = reaction.trim().replace(/\s+/gu, ' ')

  // Code points, not UTF-16 units: an emoji is one character to the person typing it.
  const length = [...normalised].length

  if (length === 0) {
    throw new LeagueError('reaction cannot be empty -- leave it blank to record no watch at all')
  }
  if (length > reactionMaxLength) {
    throw new LeagueError(`reaction cannot exceed ${reactionMaxLength} characters`)
  }
  // \p{Cc} is the Unicode control category. Tab, newline and carriage return are
  // controls too, but they are whitespace and cannot survive the collapse above.
  if (/\p{Cc}/u.test(normalised)) {
    throw new LeagueError('reaction cannot contain control characters')
  }

  return normalised
}

/** The two fields the lineup's order is decided by, and nothing else. */
export interface LineupEntry {
  readonly tmdbId: number
  readonly title: string
}

/**
 * The lineup, in the order it is served.
 *
 * **The ordering is part of rule 2, not a presentation choice.** The natural order --
 * `submissions.created_at`, which is the column the phase function reads and the one
 * every other query in the package sorts by -- is arrival order, and arrival order is
 * public: the league page has been counting "2 of 3 films in" as each one landed. A
 * lineup served in it hands anyone who watched that counter the mapping from film to
 * member, which is the whole attack. SPEC.md names it: "nor an ordering that leaks it".
 *
 * Alphabetical, with the tmdb id breaking a tie so two identical titles still have one
 * answer, and the locale pinned so two serverless instances cannot disagree -- an order
 * that varies by host is an order that means something.
 */
export function orderLineup<T extends LineupEntry>(entries: readonly T[]): T[] {
  return [...entries].sort(
    (left, right) => left.title.localeCompare(right.title, 'en') || left.tmdbId - right.tmdbId,
  )
}

/**
 * Whether a cached film is old enough to be worth asking TMDB about again.
 *
 * `cacheFilm` is an upsert and every pick goes through it, but only on a cache MISS --
 * which, without this, means a film is fetched once and never again. The claim that a
 * film picked a second time is re-cached was written before anything checked, and M6's
 * `top_cast` backfill leans on it: a row cached before that column existed carries one
 * name until something refetches it.
 *
 * In league-local calendar days, like every other duration here, and expressed as a
 * predicate in core rather than a date comparison in a route so it is testable without
 * a clock.
 */
export const filmCacheIsStale = (
  cachedAt: Date,
  now: Date,
  timeZone: string,
  days: number = filmCacheDays,
): boolean => addLocalDays(cachedAt, days, timeZone).getTime() <= now.getTime()
