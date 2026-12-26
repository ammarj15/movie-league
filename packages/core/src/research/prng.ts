/**
 * The pinned generator behind every sampled figure in SPEC.md.
 *
 * SPEC.md requires the sampled figures to be regenerated "with a stated PRNG and seed".
 * It never stated either, so the 5-film numbers it shipped with could not be reproduced
 * -- and the version of the analysis before that used a naive LCG biased enough to
 * inflate the decision count by ~3%. This file is the statement: xoshiro128** seeded
 * through splitmix32, and `researchSeed` below.
 *
 * xoshiro128** because it is a published, widely tested generator that passes BigCrush,
 * needs only 32-bit integer operations (so it is exactly reproducible in JavaScript,
 * where a float-based LCG is not), and is fast enough to run millions of draws inside
 * `pnpm verify`. `splitmix32` expands the single seed word into the four-word state,
 * which is what keeps a low-entropy seed like `1` from producing a poor stream.
 */

/** The seed every figure in SPEC.md and DECISIONS.md was generated with. */
export const researchSeed = 0x5eed1eaf

export type Random = () => number

/** Seed expander. Any 32-bit seed produces a well-distributed state. */
function splitmix32(seed: number): Random {
  let state = seed >>> 0
  return () => {
    state = (state + 0x9e3779b9) >>> 0
    let z = state
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad)
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97)
    return (z ^ (z >>> 15)) >>> 0
  }
}

/** xoshiro128**: returns a uniform unsigned 32-bit integer. */
export function xoshiro128ss(seed: number): Random {
  const expand = splitmix32(seed)
  let s0 = expand()
  let s1 = expand()
  let s2 = expand()
  let s3 = expand()

  return () => {
    const mixed = Math.imul(s1, 5) >>> 0
    const result = Math.imul(((mixed << 7) | (mixed >>> 25)) >>> 0, 9) >>> 0
    const t = (s1 << 9) >>> 0

    s2 ^= s0
    s3 ^= s1
    s1 ^= s2
    s0 ^= s3
    s2 ^= t
    s3 = ((s3 << 11) | (s3 >>> 21)) >>> 0

    return result
  }
}

/**
 * A uniform integer in `[0, bound)`.
 *
 * Rejection, not `% bound`: 2^32 is not a multiple of 65, so the modulo would make the
 * first 56 ballots of 65 very slightly likelier than the rest. That is precisely the
 * class of bias that made the previous figures wrong, so it is worth the rejected draws.
 */
export function boundedInt(next: Random, bound: number): number {
  if (!Number.isInteger(bound) || bound <= 0) {
    throw new RangeError(`bound must be a positive integer, got ${bound}`)
  }
  const limit = Math.floor(0x100000000 / bound) * bound
  let draw = next()
  while (draw >= limit) draw = next()
  return draw % bound
}
