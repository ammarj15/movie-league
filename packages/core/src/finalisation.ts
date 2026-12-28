/**
 * The three decisions finalisation makes, as pure functions of numbers the database
 * already holds.
 *
 * SPEC.md § "Phase is derived, not stored" draws the line this file sits on: *"Every
 * tick action is a persistence or a side effect, never a decision."* Finalisation is
 * the one place where that is easy to lose, because it is also the only write that
 * freezes anything -- so the deciding is here, where it can be tested without a
 * database, and `packages/db` only performs it.
 *
 * Note what is **not** here: whether results may be shown. That is
 * `submittersAreVisible` in `watch.ts`, and it is deliberately not duplicated. Scores,
 * submitter identity and reactions are revealed by one instant -- the completed write
 * -- and three predicates for one instant are three ways for them to disagree.
 */

import { minCountingRoundsForChampion } from './config'
import type { RoundPhase } from './round'

/**
 * Whether this round is owed a finalisation.
 *
 * Exactly one phase, and `awaiting_finalisation` already folds in both ways of getting
 * there: `roundPhase` returns it when the voting deadline has passed *and* the instant
 * the last eligible voter ballots. Nothing here needs to know which.
 *
 * False for `finalised`, which is what keeps the lazy trigger cheap -- a predicate that
 * stayed true after the write would have every page load open a transaction to discover
 * there was nothing to do.
 */
export const isDueForFinalisation = (phase: RoundPhase): boolean =>
  phase === 'awaiting_finalisation'

/**
 * Whether finalising a round leaves the season something to open.
 *
 * **Counting** rounds, not `rounds` rows. SPEC.md § Season lifecycle: "Cancelled rounds
 * don't count against the maximum... so `index` can exceed 8 while the number of rounds
 * that score stays at 8." A season of six that lost one to cancellation is still owed a
 * sixth that scores.
 *
 * `<` rather than `!==` so a season that somehow over-ran stops rather than opening
 * rounds forever.
 */
export const seasonNeedsAnotherRound = (countingRounds: number, plannedRounds: number): boolean =>
  countingRounds < plannedRounds

export type SeasonOutcome = 'complete' | 'abandoned'

/**
 * What to call a season that has run out of rounds.
 *
 * SPEC.md § Season lifecycle: "Below 2 completed rounds no champion is recorded;
 * `seasons.status` becomes `abandoned`." The threshold is the same one `seasonStandings`
 * reports as `championUndecided`, read from config in both places rather than written
 * out twice -- a season called `complete` with an empty `champion_ids` would be a
 * contradiction the leaderboard has no way to render.
 */
export const seasonOutcome = (
  countingRounds: number,
  config: { minCountingRoundsForChampion: number } = { minCountingRoundsForChampion },
): SeasonOutcome =>
  countingRounds >= config.minCountingRoundsForChampion ? 'complete' : 'abandoned'
