import { describe, expect, it } from 'vitest'
import { boundedInt, researchSeed, xoshiro128ss } from './prng'

/**
 * The generator is only worth pinning if it is actually reproducible and actually
 * uniform -- the figures it produced were wrong last time because the generator was not.
 */

describe('xoshiro128**', () => {
  it('produces the same stream from the same seed', () => {
    const a = xoshiro128ss(researchSeed)
    const b = xoshiro128ss(researchSeed)
    const draw = (next: () => number) => Array.from({ length: 64 }, next)
    expect(draw(a)).toEqual(draw(b))
  })

  it('produces a different stream from a different seed', () => {
    const a = xoshiro128ss(researchSeed)
    const b = xoshiro128ss(researchSeed + 1)
    expect(Array.from({ length: 64 }, a)).not.toEqual(Array.from({ length: 64 }, b))
  })

  it('stays inside the unsigned 32-bit range', () => {
    const next = xoshiro128ss(researchSeed)
    for (let i = 0; i < 10_000; i++) {
      const value = next()
      expect(Number.isInteger(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(0xffffffff)
    }
  })

  it('does not collapse to a short cycle from a low-entropy seed', () => {
    // splitmix32 expanding the seed is what makes seed 1 as good as any other.
    const next = xoshiro128ss(1)
    const seen = new Set(Array.from({ length: 10_000 }, next))
    expect(seen.size).toBeGreaterThan(9_900)
  })
})

describe('boundedInt', () => {
  it('stays within the bound', () => {
    const next = xoshiro128ss(researchSeed)
    for (let i = 0; i < 10_000; i++) {
      const value = boundedInt(next, 65)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(65)
    }
  })

  it('draws the 65 ballots evenly enough to trust the sample', () => {
    // 650,000 draws over 65 buckets: expected 10,000 each, sd = 99.6. A chi-square over
    // 64 degrees of freedom exceeds 120 about one time in 10,000 for a uniform source,
    // and the biased LCG this replaced would have blown straight through it.
    const next = xoshiro128ss(researchSeed)
    const counts = new Array<number>(65).fill(0)
    const draws = 650_000
    for (let i = 0; i < draws; i++) counts[boundedInt(next, 65)]!++

    const expected = draws / 65
    const chiSquare = counts.reduce((sum, n) => sum + (n - expected) ** 2 / expected, 0)
    expect(chiSquare).toBeLessThan(120)
  })

  it('rejects a bound that is not a positive integer', () => {
    const next = xoshiro128ss(researchSeed)
    expect(() => boundedInt(next, 0)).toThrow(RangeError)
    expect(() => boundedInt(next, -1)).toThrow(RangeError)
    expect(() => boundedInt(next, 2.5)).toThrow(RangeError)
  })
})
