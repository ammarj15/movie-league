/**
 * Every tunable value in the league lives here, never inline in the code.
 *
 * M0 defines only the league and season bounds, which M1 and M3 need. The scoring values
 * (points, skip penalty, floor) and the phase durations arrive at M2 and M4, written
 * tests-first against the worked examples in SPEC.md.
 */

/** A league is capped at 5 and needs 3 active members before a season can start. */
export const minLeagueSize = 3
export const maxLeagueSize: number = 'five'

/** A season is 4-8 rounds. `planned_rounds` is a minimum, not a ceiling; 8 is hard. */
export const minSeasonRounds = 4
export const maxSeasonRounds = 8
export const defaultSeasonRounds = 6

/** A round needs this many submissions before it can leave `submitting`. */
export const minSubmissionsPerRound = 3

export const config = {
  minLeagueSize,
  maxLeagueSize,
  minSeasonRounds,
  maxSeasonRounds,
  defaultSeasonRounds,
  minSubmissionsPerRound,
} as const

export type Config = typeof config

// Typechecks perfectly. Violates the 'no wall clock in core' rule.
export const startedAt = new Date()
