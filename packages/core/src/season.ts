/**
 * Starting a season and laying out its rounds.
 *
 * Pure, like the rest of this package: the caller supplies the instant a round opens and
 * the league's time zone, and gets back the five timestamps to store. Chaining is the
 * same call -- SPEC.md § "Chained rounds, never overlapping": round N+1 opens the moment
 * round N's voting closes, so planning it means planning from that instant.
 */

import {
  deadlineHourLocal,
  maxSeasonRounds,
  minSeasonRounds,
  submittingDays,
  votingDays,
  watchingDays,
} from './config'
import { canStartSeason, LeagueError, membersNeededToStartSeason } from './league'
import type { RoundTimes } from './round'
import { addLocalDays, deadlineAfter } from './time'

const fail = (message: string): never => {
  throw new LeagueError(message)
}

export interface RoundPlanConfig {
  readonly submittingDays: number
  readonly watchingDays: number
  readonly votingDays: number
  readonly deadlineHourLocal: number
}

const planning: RoundPlanConfig = {
  submittingDays,
  watchingDays,
  votingDays,
  deadlineHourLocal,
}

/**
 * The five timestamps a round is created with.
 *
 * Two different kinds of value, which is the thing to hold on to. The submission
 * deadline is a **prediction**: three local days on, at the deadline hour, and it is
 * what the round is actually waiting for. The two voting timestamps are a **floor** --
 * `effectiveDeadlines` takes `max(stored, derived)` at every link, so whatever is
 * written here can only ever push a deadline later, never bring one forward.
 *
 * So they are written at the earliest instant they could ever legitimately fall: 21 and
 * 25 local days past `opensAt`, which is where they would land if every member
 * submitted the moment the round opened. The duration template's own prediction --
 * `submissionClosesAt + 21` -- would be *above* the chain of any round that closed
 * early, and a floor that high would silently cancel SPEC.md § "A phase ends when its
 * work is done" for every league that keeps up. A floor should hold a deadline open
 * only because somebody decided to; a template is not a decision.
 *
 * All of it is added in the league's calendar, so a round spanning a DST change keeps
 * its 20:00 and shifts by an absolute hour instead.
 *
 * `originalSubmissionDeadline` is a copy, not a second calculation: it anchors the
 * 30-day backstop, and the two drifting apart would move when a round expires.
 */
export function planRound(
  opensAt: Date,
  timeZone: string,
  config: RoundPlanConfig = planning,
): RoundTimes {
  const submissionClosesAt = deadlineAfter(
    opensAt,
    config.submittingDays,
    timeZone,
    config.deadlineHourLocal,
  )
  const votingOpensAt = addLocalDays(opensAt, config.watchingDays, timeZone)
  const votingClosesAt = addLocalDays(votingOpensAt, config.votingDays, timeZone)

  return {
    opensAt,
    submissionClosesAt,
    votingOpensAt,
    votingClosesAt,
    originalSubmissionDeadline: submissionClosesAt,
  }
}

export interface SeasonSettingsInput {
  readonly plannedRounds: number
  readonly dropLowest: boolean
  /** Members whose `league_members.status` is 'active'. Departed members do not count. */
  readonly activeMembers: number
}

export interface SeasonSettings {
  readonly plannedRounds: number
  readonly dropLowest: boolean
}

/**
 * What `POST /api/leagues/:id/seasons` is allowed to create.
 *
 * `plannedRounds` is a **minimum**, not a ceiling -- the commissioner may add rounds
 * later, up to the same hard maximum of 8 -- but it still has to start inside the legal
 * range. The 3-member precondition is here rather than at the route because a round
 * needs 3 submissions, so a 2-person league could never run one, and that is a league
 * rule rather than an HTTP one.
 */
export function validateSeasonSettings(
  input: SeasonSettingsInput,
  config: { minSeasonRounds: number; maxSeasonRounds: number } = {
    minSeasonRounds,
    maxSeasonRounds,
  },
): SeasonSettings {
  const { plannedRounds, dropLowest, activeMembers } = input

  if (!Number.isInteger(plannedRounds)) fail('a season is a whole number of rounds')
  if (plannedRounds < config.minSeasonRounds || plannedRounds > config.maxSeasonRounds) {
    fail(`a season is ${config.minSeasonRounds} to ${config.maxSeasonRounds} rounds`)
  }
  if (!canStartSeason(activeMembers)) {
    const needed = membersNeededToStartSeason(activeMembers)
    fail(`a season needs ${needed} more member${needed === 1 ? '' : 's'}`)
  }

  return { plannedRounds, dropLowest }
}

/**
 * Whether the commissioner may add another round to a running season.
 *
 * SPEC.md § Season lifecycle: "Adding a round updates `planned_rounds`; attempting to
 * exceed 8 is rejected." So the cap is read off `planned_rounds` -- the number of rounds
 * the season intends to *score* -- and not off how many `rounds` rows exist. A cancelled
 * or expired round does not count toward season length and its replacement is appended
 * without touching `planned_rounds`, which is how `index` can exceed 8 while the number
 * of rounds that score stays at 8.
 */
export const canAppendRound = (
  plannedRounds: number,
  config: { maxSeasonRounds: number } = { maxSeasonRounds },
): boolean => plannedRounds < config.maxSeasonRounds
