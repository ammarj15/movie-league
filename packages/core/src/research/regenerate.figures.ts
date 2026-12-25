import { expect, it } from 'vitest'
import { config } from '../config'
import { researchSeed } from './prng'
import { exhaustiveSearch, sampledSearch, type SearchCounts } from './search'

/**
 * Regenerates every measured figure quoted in SPEC.md § "What these numbers do and don't
 * guarantee" and in DECISIONS.md § Scoring. Run it with `pnpm figures`.
 *
 * It is not part of `pnpm verify`, and `vitest.config.ts` does not know it exists.
 * `pnpm verify` pins the *shipped* config -- penalty 2, floor 0 -- because that is the
 * only one a regression could break. The rows below also cover penalties and floors we
 * rejected: they justify the choice rather than describe the system, and they take ~60s.
 *
 * Every row is nonetheless pinned against `EXPECTED`, because the docs quote these
 * numbers and a printed-but-unasserted table rots silently. Re-run after any change to
 * `scoreRound`, `skipPenalty`, `skippedFilmPoints` or `scoreFloor`, update both
 * documents from the output, and update `EXPECTED` in the same commit.
 */

/**
 * Declared here rather than by adding `@types/node` to this package. `packages/core` is
 * framework-free and has no Node types on purpose -- an unresolved `process` elsewhere in
 * core should stay a type error. `console.log` is not an option: vitest intercepts it and
 * this file's whole output is the point.
 */
declare const process: { readonly stdout: { write(text: string): void } }

const SAMPLES = 2_000_000
const n = (value: number) => value.toLocaleString('en-GB')

/** `films/penalty/floor` -> [decisions, rankedOne, violations, forfeit, viaRankedOne, other] */
const EXPECTED: Readonly<
  Record<string, readonly [number, number, number, number, number, number]>
> = {
  '3/1/0': [100, 50, 0, 0, 0, 0],
  '4/1/0': [61_440, 24_576, 882, 882, 0, 0],
  '5/1/0': [1_967_066, 366_699, 365_951, 4_856, 361_095, 0],
  '3/2/0': [100, 50, 12, 12, 0, 0],
  '4/2/0': [61_440, 24_576, 5_325, 5_325, 0, 0],
  '5/2/0': [1_967_066, 366_699, 54_957, 40_017, 14_940, 0],
  '3/3/0': [100, 50, 24, 24, 0, 0],
  '4/3/0': [61_440, 24_576, 10_725, 9_297, 1_428, 0],
  '5/3/0': [1_967_066, 366_699, 162_681, 92_056, 70_625, 0],
  '3/1/1': [100, 50, 0, 0, 0, 0],
  '4/1/1': [61_440, 24_576, 882, 882, 0, 0],
  '5/1/1': [1_967_066, 366_699, 365_951, 4_856, 361_095, 0],
  '3/2/1': [100, 50, 0, 0, 0, 0],
  '4/2/1': [61_440, 24_576, 6_633, 5_013, 1_620, 0],
  '5/2/1': [1_967_066, 366_699, 75_813, 39_719, 36_094, 0],
  '3/3/1': [100, 50, 0, 0, 0, 0],
  '4/3/1': [61_440, 24_576, 11_415, 7_659, 3_756, 0],
  '5/3/1': [1_967_066, 366_699, 210_976, 88_714, 113_939, 8_323],
}

const cells = (c: SearchCounts): readonly [number, number, number, number, number, number] => [
  c.decisions,
  c.decisionsRankedExactlyOne,
  c.marginViolations,
  c.marginViolationsForfeiture,
  c.marginViolationsRankedExactlyOne,
  c.marginViolationsOther,
]

const headings = ['decisions', 'ranked-1', 'violations', 'forfeit', 'viol-rk1', 'other'] as const

it('regenerates the figures quoted in SPEC.md and DECISIONS.md', () => {
  const rows: { key: string; label: string; counts: SearchCounts }[] = []

  for (const scoreFloor of [0, 1]) {
    for (const skipPenalty of [1, 2, 3]) {
      const scoring = { ...config, skipPenalty, scoreFloor }
      const suffix = `penalty ${skipPenalty}, floor ${scoreFloor}`
      for (const films of [3, 4]) {
        rows.push({
          key: `${films}/${skipPenalty}/${scoreFloor}`,
          label: `${films}-film exhaustive, ${suffix}`,
          counts: exhaustiveSearch(films, scoring),
        })
      }
      rows.push({
        key: `5/${skipPenalty}/${scoreFloor}`,
        label: `5-film sampled,     ${suffix}`,
        counts: sampledSearch(5, SAMPLES, researchSeed, scoring),
      })
    }
  }

  const printed = rows.map((r) => cells(r.counts).map(n))
  const widths = headings.map((head, i) =>
    Math.max(head.length, ...printed.map((cs) => cs[i]!.length)),
  )
  const labelWidth = Math.max(...rows.map((r) => r.label.length))
  const line = (label: string, values: readonly string[]) =>
    [label.padEnd(labelWidth), ...values.map((v, i) => v.padStart(widths[i]!))].join('  ')

  process.stdout.write(
    [
      `PRNG:   xoshiro128** seeded through splitmix32, seed 0x${researchSeed.toString(16)}`,
      `sample: ${n(SAMPLES)} of 1,160,290,625 configurations, 5-film rows only`,
      '',
      line('case', headings),
      ...rows.map((r, i) => line(r.label, printed[i]!)),
      '',
      'Every row above is asserted against EXPECTED in this file.',
      '',
    ].join('\n'),
  )

  for (const { key, label, counts } of rows) {
    expect(cells(counts), label).toEqual(EXPECTED[key])
    // The two universal invariants hold at every penalty and floor, not only at ours.
    expect(counts.rankingLoweredOwnScore, label).toBe(0)
    expect(counts.participantBelowNoShow, label).toBe(0)
  }
})
