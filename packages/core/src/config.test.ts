import { describe, expect, it } from 'vitest'
import { config } from './config'

describe('config', () => {
  it('matches the league bounds stated in SPEC.md', () => {
    expect(config.minLeagueSize).toBe(3)
    expect(config.maxLeagueSize).toBe(5)
  })

  it('matches the season bounds stated in SPEC.md', () => {
    expect(config.minSeasonRounds).toBe(4)
    expect(config.maxSeasonRounds).toBe(8)
    expect(config.defaultSeasonRounds).toBe(6)
  })

  it('needs 3 submissions for a round to run, per SPEC.md', () => {
    expect(config.minSubmissionsPerRound).toBe(3)
  })

  it('keeps its bounds internally coherent', () => {
    expect(config.minLeagueSize).toBeLessThanOrEqual(config.maxLeagueSize)
    expect(config.minSeasonRounds).toBeLessThanOrEqual(config.maxSeasonRounds)
    expect(config.defaultSeasonRounds).toBeGreaterThanOrEqual(config.minSeasonRounds)
    expect(config.defaultSeasonRounds).toBeLessThanOrEqual(config.maxSeasonRounds)
  })

  it('matches the scoring values stated in SPEC.md', () => {
    expect(config.skippedFilmPoints).toBe(1)
    expect(config.skipPenalty).toBe(2)
    expect(config.scoreFloor).toBe(0)
  })

  it('matches the season scoring thresholds stated in SPEC.md', () => {
    expect(config.minCountingRoundsForDropLowest).toBe(3)
    expect(config.minCountingRoundsForChampion).toBe(2)
  })

  it('matches the phase durations stated in SPEC.md', () => {
    // Nothing else pins these until M4 builds the scheduler, and by then a wrong value
    // would look deliberate.
    expect(config.submittingDays).toBe(3)
    expect(config.watchingDays).toBe(21)
    expect(config.votingDays).toBe(4)
    expect(config.deadlineHourLocal).toBe(20)
    expect(config.extensionIncrementDays).toBe(3)
    expect(config.backstopDays).toBe(30)
  })

  it('cannot require more submissions than the smallest league can provide', () => {
    // SPEC.md: "A 3-member league has no slack" -- these two being equal is the reason.
    expect(config.minSubmissionsPerRound).toBeLessThanOrEqual(config.minLeagueSize)
  })
})
