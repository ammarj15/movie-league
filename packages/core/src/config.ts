/**
 * Every tunable value in the league lives here, never inline in the code.
 *
 * M0 defined the league and season bounds. M2 adds the scoring values and the phase
 * durations; M4 is what consumes the durations, but they are stated here now so that
 * no later milestone has to reach for a literal.
 */

/** A league is capped at 5 and needs 3 active members before a season can start. */
export const minLeagueSize = 3
export const maxLeagueSize = 5

/** A season is 4-8 rounds. `planned_rounds` is a minimum, not a ceiling; 8 is hard. */
export const minSeasonRounds = 4
export const maxSeasonRounds = 8
export const defaultSeasonRounds = 6

/** A round needs this many submissions before it can leave `submitting`. */
export const minSubmissionsPerRound = 3

/**
 * Scoring, from SPEC.md § Scoring. First place is worth E (the films a voter was eligible
 * to rank), descending by one per place. `skippedFilmPoints` and `skipPenalty` move
 * together -- changing either means re-running the property search over every voter's
 * ballot, not just the focal voter's. See DECISIONS.md.
 */
export const skippedFilmPoints = 1
export const skipPenalty = 2
export const scoreFloor = 0

/**
 * Season scoring. Exactly one round is ever dropped, at any season length, so adding a
 * round mid-season can never change how an earlier round was scored. That count is not a
 * constant here on purpose -- SPEC.md fixes it at one, and a knob that must never move
 * reads like a knob that may.
 */
export const minCountingRoundsForDropLowest = 3
export const minCountingRoundsForChampion = 2

/**
 * Phase durations, from SPEC.md § Durations. Added in league-local calendar days and then
 * converted to UTC, never as fixed hours -- that is what keeps a deadline at 20:00 local
 * across a DST boundary. M4 owns the arithmetic; this is only the template.
 */
export const submittingDays = 3
export const watchingDays = 21
export const votingDays = 4
export const deadlineHourLocal = 20

/**
 * How many of TMDB's billed cast we keep, for the film card SPEC.md § Watch describes.
 * Four names is what fits beside a poster at 375px; the rest is a page of credits.
 */
export const castCachedPerFilm = 4

/**
 * A reaction is one line. Long enough for a sentence, short enough that it sits beside
 * a film on results night without pushing the table around -- which is where every
 * reaction in a round is rendered at once.
 */
export const reactionMaxLength = 140

/**
 * How long a cached film is trusted before the next member to pick it refetches it.
 *
 * TMDB's data does move -- a trailer appears, a runtime is corrected, a cast is
 * filled in -- but not weekly, and a film picked twice in one evening must not cost
 * two round trips. Thirty days is also what makes M6's `top_cast` backfill temporary
 * rather than permanent: a pre-M6 row carrying one name is refreshed into a real cast
 * the next time anybody picks it.
 */
export const filmCacheDays = 30

/** A short round extends by this much, repeatedly, until the backstop caps it. */
export const extensionIncrementDays = 3
export const backstopDays = 30

/**
 * How long before a deadline the "you still haven't" warning goes out.
 *
 * SPEC.md § Notifications names 48 hours twice, for submissions and for ballots. In
 * hours rather than days because it is a *reminder* and not a deadline: nothing is
 * generated at the league's deadline hour, and nothing about it crosses a calendar, so
 * the local-days arithmetic the rest of this file insists on would be ceremony here.
 * A DST boundary moves this warning by an hour, which is the correct answer for
 * "48 hours before" and would be the wrong one for a deadline.
 */
export const deadlineWarningHours = 48

export const config = {
  minLeagueSize,
  maxLeagueSize,
  minSeasonRounds,
  maxSeasonRounds,
  defaultSeasonRounds,
  minSubmissionsPerRound,
  skippedFilmPoints,
  skipPenalty,
  scoreFloor,
  minCountingRoundsForDropLowest,
  minCountingRoundsForChampion,
  submittingDays,
  watchingDays,
  votingDays,
  deadlineHourLocal,
  castCachedPerFilm,
  reactionMaxLength,
  filmCacheDays,
  extensionIncrementDays,
  backstopDays,
  deadlineWarningHours,
} as const

export type Config = typeof config
