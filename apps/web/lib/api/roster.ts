/**
 * What every roster route needs before it can decide anything: who is calling, whether
 * they can see this league at all, and whether a season has locked the roster.
 *
 * The decisions themselves are in `@movie-league/core`. This resolves the facts those
 * predicates take, and nothing more -- no rule lives here, so there is no second place
 * for one to drift.
 */

import { formatInviteCode, inviteCodeBytesNeeded } from '@movie-league/core'
import { getLeagueForMember, isSeasonInProgress, type LeagueDetail } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { isUuid, notFound, unauthorized } from '@/lib/api/respond'
import { serialiseLeagueDetail } from '@/lib/api/leagues'

export interface RosterContext {
  readonly userId: string
  readonly league: LeagueDetail
  readonly seasonInProgress: boolean
  readonly actorIsCommissioner: boolean
}

/**
 * Either the context, or the response to send instead.
 *
 * Returning the refusal rather than throwing keeps every route's early exits visible in
 * its own body, and keeps `notFound` the single answer a non-member ever gets.
 */
export type Resolved =
  | { readonly ok: true; readonly context: RosterContext }
  | {
      readonly ok: false
      readonly response: Response
    }

export async function resolveRoster(leagueId: string): Promise<Resolved> {
  const userId = await getSessionUserId()
  if (!userId) return { ok: false, response: unauthorized() }

  if (!isUuid(leagueId)) return { ok: false, response: notFound() }

  const league = await getLeagueForMember(getDb(), leagueId, userId)
  // Null for a non-member and null for no such league, byte-identical from here on.
  if (!league) return { ok: false, response: notFound() }

  return {
    ok: true,
    context: {
      userId,
      league,
      seasonInProgress: await isSeasonInProgress(getDb(), league.id),
      actorIsCommissioner: league.myRole === 'commissioner',
    },
  }
}

/** Whether a user id names someone currently on this league's roster. */
export const isActiveMember = (league: LeagueDetail, userId: string): boolean =>
  league.members.some((member) => member.userId === userId)

/**
 * The league as it now stands, re-read so the caller sees the result of their own
 * write rather than the roster they sent it against.
 */
export async function freshLeague(leagueId: string, userId: string) {
  const league = await getLeagueForMember(getDb(), leagueId, userId)
  if (!league) throw new Error('league vanished between the write and the read')
  return serialiseLeagueDetail(league)
}

/** Cryptographic bytes from the platform; core turns them into a code. */
export const newInviteCode = (): string =>
  formatInviteCode(crypto.getRandomValues(new Uint8Array(inviteCodeBytesNeeded)))
