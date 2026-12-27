/**
 * Working out what redeeming a code would do, for the one page and the one route that
 * both need to know.
 *
 * `/join/<code>` has to render a confirmation before anything is written, and
 * `POST /api/leagues/join` has to decide whether to write — the same three facts and
 * the same predicate. Resolving it twice meant two decision sites and two sets of
 * wording for the same refusal, so it lives here once.
 */

import { canJoinLeague, LeagueError, validateInviteCode } from '@movie-league/core'
import { getJoinTarget, isSeasonInProgress } from '@movie-league/db'
import { now } from '@/lib/clock'
import { getDb } from '@/lib/db'

export interface JoinableLeague {
  readonly id: string
  readonly name: string
  readonly activeMembers: number
  readonly maxMembers: number
}

export type JoinView =
  | { readonly state: 'unknown_code' }
  | { readonly state: 'already_member'; readonly league: JoinableLeague }
  | { readonly state: 'can_join'; readonly league: JoinableLeague; readonly inviteCode: string }
  | {
      readonly state: 'refused'
      readonly reason: 'full' | 'season_underway'
      readonly league: JoinableLeague
    }

/**
 * `rawCode` is whatever the caller supplied -- a path segment Next has **already**
 * percent-decoded, or a JSON field. It is not decoded again here: doing so turned
 * `/join/%25` into a `URIError` and a 500, and `/join/%2541` into a silent `A`.
 * `validateInviteCode` normalises and rejects; nothing else needs to touch it.
 */
export async function resolveJoin(rawCode: string, userId: string): Promise<JoinView> {
  let inviteCode: string
  try {
    inviteCode = validateInviteCode(rawCode)
  } catch (error) {
    // A code that cannot be valid gets the same answer as a valid code nobody holds.
    // Telling them apart says which guesses were worth making.
    if (error instanceof LeagueError) return { state: 'unknown_code' }
    throw error
  }

  const db = getDb()
  const target = await getJoinTarget(db, inviteCode, userId)
  if (!target) return { state: 'unknown_code' }

  const league: JoinableLeague = {
    id: target.league.id,
    name: target.league.name,
    activeMembers: target.activeMembers,
    maxMembers: target.league.maxMembers,
  }

  const decision = canJoinLeague({
    activeMembers: target.activeMembers,
    maxMembers: target.league.maxMembers,
    seasonInProgress: await isSeasonInProgress(db, target.league.id, now()),
    alreadyActiveMember: target.alreadyActiveMember,
  })

  if (decision.outcome === 'already_member') return { state: 'already_member', league }
  if (decision.outcome === 'refused') {
    return { state: 'refused', reason: decision.reason, league }
  }

  return { state: 'can_join', league, inviteCode }
}

/** One wording per refusal, so the page and the route cannot drift apart. */
export const joinRefusalMessage = (reason: 'full' | 'season_underway'): string =>
  reason === 'full'
    ? 'This league is full. Ask the commissioner to make room, or start your own.'
    : 'This league has a season under way, so nobody new can join until it ends.'
