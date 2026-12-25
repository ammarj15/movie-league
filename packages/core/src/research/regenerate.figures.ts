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
 * rejected: they justify the choice rather than describe the system, and they take ~40s.
 *
 * Re-run this whenever `scoreRound`, `skipPenalty`, `skippedFilmPoints` or `scoreFloor`
 * changes, and update both documents from its output.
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

const columns = [
  ['decisions', (c: SearchCounts) => n(c.decisions)],
  ['ranked-1', (c: SearchCounts) => n(c.decisionsRankedExactlyOne)],
  ['violations', (c: SearchCounts) => n(c.marginViolations)],
  ['forfeit', (c: SearchCounts) => n(c.marginViolationsForfeiture)],
  ['viol-rk1', (c: SearchCounts) => n(c.marginViolationsRankedExactlyOne)],
  ['other', (c: SearchCounts) => n(c.marginViolationsOther)],
  ['inv2', (c: SearchCounts) => String(c.rankingLoweredOwnScore)],
  ['inv3', (c: SearchCounts) => String(c.participantBelowNoShow)],
] as const

it('regenerates the figures quoted in SPEC.md and DECISIONS.md', () => {
  const rows: { label: string; counts: SearchCounts }[] = []

  for (const scoreFloor of [0, 1]) {
    for (const skipPenalty of [1, 2, 3]) {
      const scoring = { ...config, skipPenalty, scoreFloor }
      const suffix = `penalty ${skipPenalty}, floor ${scoreFloor}`
      for (const films of [3, 4]) {
        rows.push({
          label: `${films}-film exhaustive, ${suffix}`,
          counts: exhaustiveSearch(films, scoring),
        })
      }
      rows.push({
        label: `5-film sampled,     ${suffix}`,
        counts: sampledSearch(5, SAMPLES, researchSeed, scoring),
      })
    }
  }

  const widths = columns.map(([head], i) =>
    Math.max(head.length, ...rows.map((r) => columns[i]![1](r.counts).length)),
  )
  const labelWidth = Math.max(...rows.map((r) => r.label.length))
  const line = (label: string, cells: readonly string[]) =>
    [label.padEnd(labelWidth), ...cells.map((c, i) => c.padStart(widths[i]!))].join('  ')

  process.stdout.write(
    [
      `PRNG:   xoshiro128** seeded through splitmix32, seed 0x${researchSeed.toString(16)}`,
      `sample: ${n(SAMPLES)} of 1,160,290,625 configurations, 5-film rows only`,
      '',
      line(
        'case',
        columns.map(([head]) => head),
      ),
      ...rows.map((r) =>
        line(
          r.label,
          columns.map(([, cell]) => cell(r.counts)),
        ),
      ),
      '',
      'inv2 = times ranking lowered the voter’s own score.',
      'inv3 = times a participant finished below a no-show. Both are 0 by proof.',
    ].join('\n'),
  )

  // The two universal invariants must hold at every penalty and floor, not just ours.
  for (const { label, counts } of rows) {
    expect(counts.rankingLoweredOwnScore, label).toBe(0)
    expect(counts.participantBelowNoShow, label).toBe(0)
  }
})
