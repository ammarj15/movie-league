import { describe, expect, it } from 'vitest'
import { minCountingRoundsForChampion } from './config'
import { isDueForFinalisation, seasonNeedsAnotherRound, seasonOutcome } from './finalisation'
import type { RoundPhase } from './round'

/**
 * The three decisions M8 has to make and the database must not: whether a round is
 * owed a finalisation, whether finalising it leaves the season anything to open, and
 * what a season that has run out of rounds is called.
 *
 * All three are pure functions of numbers the database already holds, for the same
 * reason the phase is: a missed scheduler run must never change the answer.
 */

const everyPhase: readonly RoundPhase[] = [
  'scheduled',
  'submitting',
  'watching',
  'voting',
  'awaiting_finalisation',
  'finalised',
  'cancelled',
  'expired',
]

describe('isDueForFinalisation', () => {
  it('is true for exactly one phase', () => {
    expect(everyPhase.filter(isDueForFinalisation)).toEqual(['awaiting_finalisation'])
  })

  it('is false for a round that has already been finalised', () => {
    // The write is what makes a round finalised, and it happens once. A predicate that
    // stayed true afterwards would have every page load re-enter the transaction to
    // discover there was nothing to do.
    expect(isDueForFinalisation('finalised')).toBe(false)
  })

  it('is false for a round whose voting deadline has not passed', () => {
    // `awaiting_finalisation` already covers the early close: `roundPhase` returns it
    // the instant the last eligible voter ballots, deadline or no deadline. Nothing
    // here needs to know which of the two got the round there.
    expect(isDueForFinalisation('voting')).toBe(false)
  })
})

describe('seasonNeedsAnotherRound', () => {
  it('opens the next round while the season is short of its planned length', () => {
    expect(seasonNeedsAnotherRound(1, 6)).toBe(true)
    expect(seasonNeedsAnotherRound(5, 6)).toBe(true)
  })

  it('stops at the planned length', () => {
    expect(seasonNeedsAnotherRound(6, 6)).toBe(false)
  })

  it('counts COUNTING rounds, so a cancelled round does not spend one', () => {
    // SPEC.md § Season lifecycle: "Cancelled rounds don't count against the maximum."
    // A season of six that lost one to cancellation has five counting rounds behind it
    // and is still owed a sixth, even though seven `rounds` rows exist.
    expect(seasonNeedsAnotherRound(5, 6)).toBe(true)
  })

  it('never asks for more rounds than the season plans, even if one appeared', () => {
    // Defensive, and the reason this is `<` rather than `!==`: a season that somehow
    // over-ran must stop rather than open rounds forever.
    expect(seasonNeedsAnotherRound(7, 6)).toBe(false)
  })
})

describe('seasonOutcome', () => {
  it('is complete for a season that produced a champion', () => {
    expect(seasonOutcome(6)).toBe('complete')
    expect(seasonOutcome(minCountingRoundsForChampion)).toBe('complete')
  })

  it('is abandoned below the champion threshold', () => {
    // SPEC.md § Season lifecycle: "Below 2 completed rounds no champion is recorded;
    // `seasons.status` becomes `abandoned`."
    expect(seasonOutcome(minCountingRoundsForChampion - 1)).toBe('abandoned')
    expect(seasonOutcome(0)).toBe('abandoned')
  })

  it('reads the threshold from config rather than repeating the number', () => {
    expect(seasonOutcome(2, { minCountingRoundsForChampion: 3 })).toBe('abandoned')
    expect(seasonOutcome(3, { minCountingRoundsForChampion: 3 })).toBe('complete')
  })
})
