import { describe, expect, it } from 'vitest'
import { seasonStandings, type FinalisedRound, type SeasonInput } from './standings'

/**
 * Season rules from SPEC.md § Season lifecycle: drop-lowest, the tiebreak chain, and the
 * thresholds below which a drop or a champion is withheld.
 */

/** A round built from `{member: score}`; winners are derived the way scoreRound derives them. */
function round(roundId: string, scores: Readonly<Record<string, number>>): FinalisedRound {
  const best = Math.max(...Object.values(scores))
  return {
    roundId,
    results: Object.entries(scores).map(([userId, score]) => ({
      userId,
      pointsReceived: score,
      filmsSkipped: 0,
      penalty: 0,
      score,
      isRoundWinner: best > 0 && score === best,
    })),
  }
}

const season = (rounds: readonly FinalisedRound[], dropLowest = true): SeasonInput => ({
  members: rounds[0]?.results.map((r) => r.userId) ?? [],
  rounds,
  dropLowest,
})

/**
 * SPEC.md forbids a league below three members, so the two-player tiebreak fixtures carry
 * a third who scores 0 in every round. Z changes no total, no round winner and no
 * tiebreak, but keeps each fixture a league that could actually exist.
 */
const withZ = (scores: Readonly<Record<string, number>>) => ({ ...scores, Z: 0 })

const fourRounds = [
  round('r1', { A: 9, B: 7, C: 5, D: 3 }),
  round('r2', { A: 0, B: 12, C: 12, D: 8 }),
  round('r3', { A: 7, B: 6, C: 5, D: 0 }),
  round('r4', { A: 4, B: 3, C: 2, D: 0 }),
]

describe('seasonStandings', () => {
  it('totals every round when drop-lowest is off', () => {
    const { rows, dropApplied } = seasonStandings(season(fourRounds, false))
    expect(dropApplied).toBe(false)
    expect(rows.map((r) => [r.userId, r.totalPoints])).toEqual([
      ['B', 28],
      ['C', 24],
      ['A', 20],
      ['D', 11],
    ])
    expect(rows.every((r) => r.droppedRoundId === null)).toBe(true)
  })

  it('drops each player’s single lowest round when the setting is on', () => {
    const { rows, dropApplied, countingRounds } = seasonStandings(season(fourRounds))
    expect(dropApplied).toBe(true)
    expect(countingRounds).toBe(4)
    expect(rows.map((r) => [r.userId, r.totalPoints, r.droppedRoundId])).toEqual([
      ['B', 25, 'r4'],
      ['C', 22, 'r4'],
      ['A', 20, 'r2'],
      ['D', 11, 'r3'],
    ])
  })

  it('drops exactly one round however long the season is', () => {
    const six = [
      ...fourRounds,
      round('r5', { A: 1, B: 1, C: 1, D: 1 }),
      round('r6', { A: 0, B: 0, C: 0, D: 0 }),
    ]
    const { rows } = seasonStandings(season(six))
    const a = rows.find((r) => r.userId === 'A')
    expect(a?.roundScores).toEqual([9, 0, 7, 4, 1, 0])
    // Raw 21, minus the single lowest (0, first seen at r2) = 21.
    expect(a?.droppedRoundId).toBe('r2')
    expect(a?.totalPoints).toBe(21)
  })

  it('ranks with ties sharing a place and the next place skipped', () => {
    const { rows } = seasonStandings(
      season([round('r1', { A: 5, B: 5, C: 1 }), round('r2', { A: 5, B: 5, C: 1 })], false),
    )
    expect(rows.map((r) => [r.userId, r.rank])).toEqual([
      ['A', 1],
      ['B', 1],
      ['C', 3],
    ])
  })
})

describe('drop-lowest thresholds', () => {
  const three = [
    round('r1', withZ({ A: 6, B: 5 })),
    round('r2', withZ({ A: 2, B: 3 })),
    round('r3', withZ({ A: 2, B: 2 })),
  ]

  it('applies at three counting rounds', () => {
    const { dropApplied, rows } = seasonStandings(season(three))
    expect(dropApplied).toBe(true)
    expect(rows.map((r) => [r.userId, r.totalPoints])).toEqual([
      ['A', 8],
      ['B', 8],
      ['Z', 0],
    ])
  })

  it('is withheld below three counting rounds even when the setting is on', () => {
    const { dropApplied, rows } = seasonStandings(season(three.slice(0, 2)))
    expect(dropApplied).toBe(false)
    expect(rows.map((r) => [r.userId, r.totalPoints])).toEqual([
      ['A', 8],
      ['B', 8],
      ['Z', 0],
    ])
  })
})

describe('the tiebreak chain', () => {
  it('breaks a points tie on round wins', () => {
    const { rows, championIds } = seasonStandings(
      season([
        round('r1', withZ({ A: 5, B: 4 })),
        round('r2', withZ({ A: 4, B: 5 })),
        round('r3', withZ({ A: 3, B: 2 })),
      ]),
    )
    expect(rows.map((r) => [r.userId, r.totalPoints, r.roundWins])).toEqual([
      ['A', 9, 2],
      ['B', 9, 1],
      ['Z', 0, 0],
    ])
    expect(championIds).toEqual(['A'])
  })

  it('breaks a round-wins tie on the highest single round', () => {
    const { rows, championIds } = seasonStandings(
      season([
        round('r1', withZ({ A: 6, B: 5 })),
        round('r2', withZ({ A: 2, B: 3 })),
        round('r3', withZ({ A: 2, B: 2 })),
      ]),
    )
    expect(rows.map((r) => [r.userId, r.totalPoints, r.roundWins, r.bestRoundScore])).toEqual([
      ['A', 8, 2, 6],
      ['B', 8, 2, 5],
      ['Z', 0, 0, 0],
    ])
    expect(championIds).toEqual(['A'])
  })

  it('shares the title when every tiebreak is level', () => {
    const { rows, championIds } = seasonStandings(
      season([
        round('r1', withZ({ A: 5, B: 5 })),
        round('r2', withZ({ A: 3, B: 1 })),
        round('r3', withZ({ A: 1, B: 3 })),
      ]),
    )
    expect(rows.map((r) => [r.userId, r.rank])).toEqual([
      ['A', 1],
      ['B', 1],
      ['Z', 3],
    ])
    expect(championIds).toEqual(['A', 'B'])
  })

  it('counts a round win that happened in the dropped round', () => {
    // A's only outright win is r1, which is also A's lowest and therefore dropped.
    const { rows, championIds } = seasonStandings(
      season([
        round('r1', withZ({ A: 1, B: 0 })),
        round('r2', withZ({ A: 5, B: 5 })),
        round('r3', withZ({ A: 5, B: 5 })),
      ]),
    )
    expect(rows.map((r) => [r.userId, r.totalPoints, r.roundWins, r.droppedRoundId])).toEqual([
      ['A', 10, 3, 'r1'],
      ['B', 10, 2, 'r1'],
      ['Z', 0, 0, 'r1'],
    ])
    expect(championIds).toEqual(['A'])
  })

  it('takes the highest single round from every round played, dropped or not', () => {
    // A scores the same in all three, so whichever round is dropped is also A's best.
    const { rows } = seasonStandings(
      season([
        round('r1', withZ({ A: 4, B: 9 })),
        round('r2', withZ({ A: 4, B: 0 })),
        round('r3', withZ({ A: 4, B: 0 })),
      ]),
    )
    expect(rows.map((r) => [r.userId, r.totalPoints, r.bestRoundScore, r.droppedRoundId])).toEqual([
      ['B', 9, 9, 'r2'],
      ['A', 8, 4, 'r1'],
      ['Z', 0, 0, 'r1'],
    ])
  })
})

describe('a season too short to crown anyone', () => {
  it('records no champion below two counting rounds', () => {
    const { championIds, championUndecided, rows } = seasonStandings(
      season([round('r1', withZ({ A: 4, B: 2 }))]),
    )
    expect(championUndecided).toBe(true)
    expect(championIds).toEqual([])
    expect(rows.every((r) => !r.isChampion)).toBe(true)
    expect(rows.map((r) => r.totalPoints)).toEqual([4, 2, 0])
  })

  it('crowns a champion at two counting rounds', () => {
    const { championIds, championUndecided } = seasonStandings(
      season([round('r1', withZ({ A: 4, B: 2 })), round('r2', withZ({ A: 1, B: 2 }))]),
    )
    expect(championUndecided).toBe(false)
    expect(championIds).toEqual(['A'])
  })

  it('returns zeroed rows for a season with no finalised rounds', () => {
    const { rows, championIds, championUndecided, dropApplied } = seasonStandings({
      members: ['A', 'B', 'Z'],
      rounds: [],
      dropLowest: true,
    })
    expect(rows.map((r) => [r.userId, r.totalPoints, r.bestRoundScore])).toEqual([
      ['A', 0, 0],
      ['B', 0, 0],
      ['Z', 0, 0],
    ])
    expect(championIds).toEqual([])
    expect(championUndecided).toBe(true)
    expect(dropApplied).toBe(false)
  })

  it('shares the title between everyone when the whole season scored 0', () => {
    // SPEC.md says an all-zero *round* has no winner but is silent on an all-zero season,
    // and "champion is the highest season total" carries no exception. Reachable by
    // repeating worked example F. Pinned so the behaviour is on the record rather than an
    // accident -- see DECISIONS.md, "An all-zero season still crowns everyone".
    const flat = ['r1', 'r2', 'r3', 'r4'].map((id) => round(id, { A: 0, B: 0, Z: 0 }))
    const { championIds, championUndecided, rows } = seasonStandings(season(flat))
    expect(championUndecided).toBe(false)
    expect(championIds).toEqual(['A', 'B', 'Z'])
    expect(rows.every((r) => r.rank === 1 && r.totalPoints === 0 && r.roundWins === 0)).toBe(true)
  })
})

describe('seasonStandings input validation', () => {
  it('rejects a round missing a row for an active member', () => {
    expect(() =>
      seasonStandings({
        members: ['A', 'B', 'C'],
        rounds: [round('r1', { A: 1, B: 2 })],
        dropLowest: false,
      }),
    ).toThrow()
  })

  it('rejects a round carrying a row for someone outside the roster', () => {
    expect(() =>
      seasonStandings({ members: ['A'], rounds: [round('r1', { A: 1, B: 2 })], dropLowest: false }),
    ).toThrow()
  })

  it('rejects duplicate round ids', () => {
    expect(() =>
      seasonStandings(season([round('r1', { A: 1, B: 2 }), round('r1', { A: 2, B: 1 })], false)),
    ).toThrow()
  })

  it('rejects more counting rounds than a season can have', () => {
    const nine = Array.from({ length: 9 }, (_, i) => round(`r${i}`, withZ({ A: 1, B: 2 })))
    expect(() => seasonStandings(season(nine, false))).toThrow()
    expect(() => seasonStandings(season(nine.slice(0, 8), false))).not.toThrow()
  })
})
