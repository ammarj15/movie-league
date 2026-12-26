import { beforeAll, describe, expect, it } from 'vitest'
import { config } from '../config'
import { researchSeed } from './prng'
import {
  exhaustiveSearch,
  rankedBelowSkippedCount,
  sampledSearch,
  type SearchCounts,
} from './search'

/**
 * SPEC.md § "What these numbers do and don't guarantee".
 *
 * The three invariants are provable from the formula; these runs guard the
 * implementation against regressing, they are not the argument. The margin figures are
 * pinned so that a change to `scoreRound` or to `skipPenalty` cannot quietly worsen the
 * known anomaly -- if one of these numbers moves, the scoring changed.
 *
 * Every search varies **every** voter's ballot. See DECISIONS.md, "Claimed penalty 2
 * closed the skip loophole, on a biased test", for what happens when it does not.
 */

const chosen = config
const penaltyOne = { ...config, skipPenalty: 1 }

/** ~10s: 2,000,000 configurations, two `scoreRound` calls per decision. */
const SAMPLE_TIMEOUT = 120_000

describe('invariant 1: a ranked film never receives less than a skipped one', () => {
  // A voter's awards depend only on their own ballot, so enumerating every ballot at a
  // given E settles it for that E outright -- no sampling involved.
  it.each([3, 4, 5])('holds for every possible ballot in a %i-film round', (films) => {
    expect(rankedBelowSkippedCount(films, chosen)).toBe(0)
  })
})

describe('invariant 3: a participant never finishes below a no-show', () => {
  // The configuration searches are fully-subscribed rounds, so they have no no-show to
  // compare against and the check degenerates into "score >= 0". This one adds a member
  // with no film, which is the case SPEC.md actually states.
  const withNoShow = exhaustiveSearch(4, chosen, 1)

  it('holds across every 4-film configuration with a member who never submitted', () => {
    expect(withNoShow.configurations).toBe(65_536)
    expect(withNoShow.participantBelowNoShow).toBe(0)
  })

  it('still holds at penalty 1', () => {
    expect(exhaustiveSearch(4, penaltyOne, 1).participantBelowNoShow).toBe(0)
  })
})

describe('exhaustive search, 3-film rounds', () => {
  const atTwo = exhaustiveSearch(3, chosen)
  const atOne = exhaustiveSearch(3, penaltyOne)

  it('enumerates the whole space', () => {
    expect(atTwo.configurations).toBe(125)
    expect(atTwo.decisions).toBe(100)
    expect(atOne.configurations).toBe(125)
  })

  it('never lowers a voter’s own score by ranking (invariant 2)', () => {
    expect(atTwo.rankingLoweredOwnScore).toBe(0)
    expect(atOne.rankingLoweredOwnScore).toBe(0)
  })

  it('never puts a participant below a no-show (invariant 3)', () => {
    expect(atTwo.participantBelowNoShow).toBe(0)
    expect(atOne.participantBelowNoShow).toBe(0)
  })

  it('pins the margin anomaly at the chosen penalty of 2', () => {
    expect(atTwo.marginViolations).toBe(12)
    expect(atTwo.marginViolationsForfeiture).toBe(12)
    expect(atTwo.marginViolationsRankedExactlyOne).toBe(0)
    expect(atTwo.marginViolationsOther).toBe(0)
  })

  it('pins the penalty-1 comparison that DECISIONS.md rests on', () => {
    expect(atOne.marginViolations).toBe(0)
  })
})

describe('exhaustive search, 4-film rounds', () => {
  const atTwo = exhaustiveSearch(4, chosen)
  const atOne = exhaustiveSearch(4, penaltyOne)

  it('enumerates the whole space', () => {
    expect(atTwo.configurations).toBe(65_536)
    expect(atTwo.decisions).toBe(61_440)
    expect(atTwo.decisionsRankedExactlyOne).toBe(24_576)
  })

  it('never lowers a voter’s own score by ranking (invariant 2)', () => {
    expect(atTwo.rankingLoweredOwnScore).toBe(0)
    expect(atOne.rankingLoweredOwnScore).toBe(0)
  })

  it('never puts a participant below a no-show (invariant 3)', () => {
    expect(atTwo.participantBelowNoShow).toBe(0)
    expect(atOne.participantBelowNoShow).toBe(0)
  })

  it('pins the margin anomaly at the chosen penalty of 2', () => {
    expect(atTwo.marginViolations).toBe(5_325)
    expect(atTwo.marginViolationsForfeiture).toBe(5_325)
    expect(atTwo.marginViolationsRankedExactlyOne).toBe(0)
    expect(atTwo.marginViolationsOther).toBe(0)
  })

  it('pins the penalty-1 comparison that DECISIONS.md rests on', () => {
    expect(atOne.marginViolations).toBe(882)
    expect(atOne.marginViolationsForfeiture).toBe(882)
    expect(atOne.marginViolationsRankedExactlyOne).toBe(0)
  })

  it('leaves no non-forfeiture violation at either penalty', () => {
    // This is the claim DECISIONS.md makes for penalty 2 at 3 and 4 films.
    expect(atTwo.marginViolations - atTwo.marginViolationsForfeiture).toBe(0)
    expect(atOne.marginViolations - atOne.marginViolationsForfeiture).toBe(0)
  })
})

describe('sampled search, 5-film rounds', () => {
  // The full space is 1,160,290,625 configurations. Pinned sample, pinned PRNG, pinned
  // seed: SPEC.md's 5-film figures are exactly these numbers and nothing else.
  let sampled: SearchCounts
  beforeAll(() => {
    sampled = sampledSearch(5, 2_000_000, researchSeed, chosen)
  }, SAMPLE_TIMEOUT)

  it('draws the sample SPEC.md states', () => {
    expect(sampled.configurations).toBe(2_000_000)
    expect(sampled.decisions).toBe(1_967_066)
    expect(sampled.decisionsRankedExactlyOne).toBe(366_699)
  })

  it('never lowers a voter’s own score by ranking (invariant 2)', () => {
    expect(sampled.rankingLoweredOwnScore).toBe(0)
  })

  it('never puts a participant below a no-show (invariant 3)', () => {
    expect(sampled.participantBelowNoShow).toBe(0)
  })

  it('pins the margin anomaly at the chosen penalty of 2', () => {
    expect(sampled.marginViolations).toBe(54_957)
    expect(sampled.marginViolationsForfeiture).toBe(40_017)
    expect(sampled.marginViolationsRankedExactlyOne).toBe(14_940)
    expect(sampled.marginViolationsOther).toBe(0)
  })

  it('keeps every surviving violation in the two cases DECISIONS.md names', () => {
    // Forfeiture, or a voter who had ranked exactly one film. Nothing else survives.
    expect(sampled.marginViolationsForfeiture + sampled.marginViolationsRankedExactlyOne).toBe(
      sampled.marginViolations,
    )
  })
})

describe('the sample is reproducible', () => {
  it('gives the same answer twice from the same seed', () => {
    const a = sampledSearch(5, 20_000, researchSeed, chosen)
    const b = sampledSearch(5, 20_000, researchSeed, chosen)
    expect(a).toEqual(b)
  })

  it('gives a different answer from a different seed', () => {
    const a = sampledSearch(5, 20_000, researchSeed, chosen)
    const b = sampledSearch(5, 20_000, researchSeed + 1, chosen)
    expect(a).not.toEqual(b)
  })
})
