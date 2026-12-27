/**
 * What every season and round route needs before it can decide anything, and how a
 * round reaches a client.
 *
 * As with `roster.ts`, no rule lives here. `canCancelRound`, `canExtendDeadline` and
 * the phase derivation are all in `@movie-league/core`; this resolves the facts they
 * take and turns rows into JSON.
 */

import {
  effectiveDeadlines,
  latest,
  roundPhase,
  type RoundPhase,
  type RoundSchedule,
} from '@movie-league/core'
import {
  getLeagueForMember,
  getRoundWithLeague,
  getSubmissionTimes,
  resolveCurrentRound,
  type CurrentRound,
  type Db,
  type LeagueDetail,
  type RoundRow,
  type SeasonRow,
} from '@movie-league/db'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import { isUuid, notFound, unauthorized } from '@/lib/api/respond'
import { getSessionUserId } from '@/lib/auth'

/**
 * A round, as a member may see it at this phase.
 *
 * Note what is **not** here: anything about who submitted what. SPEC.md § Visibility
 * rule 2 makes submitter identity a security property rather than a UX one, and the
 * safest time to leave it out of a serialiser is before the column it would come from
 * exists. M5 and M6 add a lineup to this shape; they do not add a `userId`.
 */
export const serialiseRound = (
  round: RoundRow,
  phase: RoundPhase,
  schedule: RoundSchedule,
  timeZone: string,
) => ({
  id: round.id,
  index: round.index,
  prompt: round.prompt,
  phase,
  timeZone,
  opensAt: round.opensAt.toISOString(),
  // The EFFECTIVE deadlines, not the stored columns. A client rendering the columns
  // would show a date that has already passed on any round that extended -- exactly
  // the scheduler lag SPEC.md promises no member ever sees.
  submissionClosesAt: schedule.submissionCloses.toISOString(),
  votingOpensAt: schedule.votingOpens.toISOString(),
  votingClosesAt: schedule.votingCloses.toISOString(),
  extensionIndex: schedule.extensionIndex,
  /**
   * When an unfilled round gives up. The LATER of the backstop and the effective
   * close, not the raw backstop: a commissioner who deliberately extended past day 30
   * defers expiry, and showing the raw backstop would print a date already in the past
   * beside a round that is still happily open.
   */
  expiresAt: latest(schedule.backstop, schedule.submissionCloses).toISOString(),
})

export const serialiseCurrentRound = (current: CurrentRound) =>
  serialiseRound(current.round, current.phase, current.schedule, current.timeZone)

export const serialiseSeason = (season: SeasonRow) => ({
  id: season.id,
  number: season.number,
  plannedRounds: season.plannedRounds,
  dropLowest: season.dropLowest,
  status: season.status,
  startedAt: season.startedAt.toISOString(),
})

export interface SeasonContext {
  readonly userId: string
  readonly league: LeagueDetail
  readonly actorIsCommissioner: boolean
  readonly current: CurrentRound | null
}

export type ResolvedSeason =
  | { readonly ok: true; readonly context: SeasonContext }
  | { readonly ok: false; readonly response: Response }

/**
 * The caller, the league they are asking about, and the round it is on.
 *
 * Membership first, and a non-member gets `notFound` -- SPEC.md § Visibility rule 1,
 * the same single answer every route in the app gives.
 */
export async function resolveSeason(leagueId: string): Promise<ResolvedSeason> {
  // One instant for the whole resolution. Two calls to `now()` can straddle a deadline,
  // and then the phase and the schedule in the same response disagree.
  const instant = now()
  const userId = await getSessionUserId()
  if (!userId) return { ok: false, response: unauthorized() }
  if (!isUuid(leagueId)) return { ok: false, response: notFound() }

  const league = await getLeagueForMember(getDb(), leagueId, userId)
  if (!league) return { ok: false, response: notFound() }

  return {
    ok: true,
    context: {
      userId,
      league,
      actorIsCommissioner: league.myRole === 'commissioner',
      current: await resolveCurrentRound(getDb(), league.id, instant),
    },
  }
}

export interface RoundContext {
  readonly userId: string
  readonly league: LeagueDetail
  readonly actorIsCommissioner: boolean
  readonly round: RoundRow
  readonly phase: RoundPhase
  readonly schedule: RoundSchedule
}

export type ResolvedRound =
  | { readonly ok: true; readonly context: RoundContext }
  | { readonly ok: false; readonly response: Response }

/**
 * The same, from a round id rather than a league id.
 *
 * The league is reached *through* the round, so a non-member asking about a round gets
 * `notFound` before anything about it is read -- and a round id belonging to another
 * league cannot be used to act on this one.
 *
 * This derives the phase of **that** round rather than the league's current one. They
 * are usually the same round; they are not when a commissioner is looking back at a
 * finalised one, and a route that assumed otherwise would authorise an action against
 * the wrong phase.
 */
export async function resolveRound(roundId: string): Promise<ResolvedRound> {
  const instant = now()
  const userId = await getSessionUserId()
  if (!userId) return { ok: false, response: unauthorized() }
  if (!isUuid(roundId)) return { ok: false, response: notFound() }

  const db: Db = getDb()
  const found = await getRoundWithLeague(db, roundId)
  if (!found) return { ok: false, response: notFound() }

  const league = await getLeagueForMember(db, found.leagueId, userId)
  if (!league) return { ok: false, response: notFound() }

  const state = {
    status: found.round.status,
    prompt: found.round.prompt,
    timeZone: league.timeZone,
    times: found.round,
    submittedAt: await getSubmissionTimes(db, found.round.id),
  }

  return {
    ok: true,
    context: {
      userId,
      league,
      actorIsCommissioner: league.myRole === 'commissioner',
      round: found.round,
      phase: roundPhase(state, instant),
      schedule: effectiveDeadlines(state, instant),
    },
  }
}
