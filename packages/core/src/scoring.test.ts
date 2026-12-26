import { describe, expect, it } from 'vitest'
import { config } from './config'
import { roundBreakdown, scoreRound, type Ballot, type MemberId, type RoundInput } from './scoring'

/**
 * The six worked examples in SPEC.md, which are the authoritative fixtures.
 *
 * Each example states only what a member *received*; the ballots below are the unique
 * reconstruction of that table. Submission ids are deliberately not member ids, so a
 * scorer that conflates "who voted" with "whose film" fails here rather than in M7.
 */

const filmOf = (userId: MemberId) => `film-${userId}`

interface Example {
  readonly members: readonly MemberId[]
  readonly submitters: readonly MemberId[]
  /** Voter -> the members whose films they ranked, best first. Absent = ranked nothing. */
  readonly ballots: Readonly<Record<string, readonly MemberId[]>>
  readonly expected: Readonly<
    Record<string, { points: number; skipped: number; penalty: number; score: number }>
  >
  readonly winners: readonly MemberId[]
  /** Total points awarded across every ballot, per SPEC.md's conservation check. */
  readonly awarded: number
}

function inputFor(example: Example): RoundInput {
  const ballots: Ballot[] = Object.entries(example.ballots).map(([voterId, ranked]) => ({
    voterId,
    ranking: ranked.map(filmOf),
  }))
  return {
    members: example.members,
    submissions: example.submitters.map((userId) => ({ id: filmOf(userId), userId })),
    ballots,
  }
}

const examples: Readonly<Record<string, Example>> = {
  'A - four films, everyone ranks everything': {
    members: ['A', 'B', 'C', 'D'],
    submitters: ['A', 'B', 'C', 'D'],
    ballots: {
      A: ['B', 'C', 'D'],
      B: ['A', 'C', 'D'],
      C: ['A', 'B', 'D'],
      D: ['A', 'B', 'C'],
    },
    expected: {
      A: { points: 9, skipped: 0, penalty: 0, score: 9 },
      B: { points: 7, skipped: 0, penalty: 0, score: 7 },
      C: { points: 5, skipped: 0, penalty: 0, score: 5 },
      D: { points: 3, skipped: 0, penalty: 0, score: 3 },
    },
    winners: ['A'],
    awarded: 24,
  },

  'B - five films, A ranks only two of four': {
    members: ['A', 'B', 'C', 'D', 'E'],
    submitters: ['A', 'B', 'C', 'D', 'E'],
    ballots: {
      A: ['B', 'C'],
      B: ['A', 'C', 'D', 'E'],
      C: ['A', 'B', 'D', 'E'],
      D: ['B', 'A', 'C', 'E'],
      E: ['C', 'D', 'A', 'B'],
    },
    expected: {
      A: { points: 13, skipped: 2, penalty: 4, score: 9 },
      B: { points: 12, skipped: 0, penalty: 0, score: 12 },
      C: { points: 12, skipped: 0, penalty: 0, score: 12 },
      D: { points: 8, skipped: 0, penalty: 0, score: 8 },
      E: { points: 4, skipped: 0, penalty: 0, score: 4 },
    },
    winners: ['B', 'C'],
    awarded: 49,
  },

  'C - one member never submits, one submits but never votes': {
    members: ['A', 'B', 'C', 'D', 'E'],
    submitters: ['A', 'B', 'C', 'D'],
    ballots: {
      A: ['B', 'C', 'D'],
      B: ['A', 'C', 'D'],
      C: ['A', 'B', 'D'],
    },
    expected: {
      A: { points: 7, skipped: 0, penalty: 0, score: 7 },
      B: { points: 6, skipped: 0, penalty: 0, score: 6 },
      C: { points: 5, skipped: 0, penalty: 0, score: 5 },
      D: { points: 3, skipped: 3, penalty: 6, score: 0 },
      E: { points: 0, skipped: 0, penalty: 0, score: 0 },
    },
    winners: ['A'],
    awarded: 21,
  },

  'D - three films, the smallest round that can run': {
    members: ['A', 'B', 'C'],
    submitters: ['A', 'B', 'C'],
    ballots: {
      A: ['B', 'C'],
      B: ['A', 'C'],
      C: ['A', 'B'],
    },
    expected: {
      A: { points: 4, skipped: 0, penalty: 0, score: 4 },
      B: { points: 3, skipped: 0, penalty: 0, score: 3 },
      C: { points: 2, skipped: 0, penalty: 0, score: 2 },
    },
    winners: ['A'],
    awarded: 9,
  },

  'E - skipping drives a score to 0': {
    members: ['A', 'B', 'C', 'D'],
    submitters: ['A', 'B', 'C', 'D'],
    ballots: {
      A: ['B'],
      B: ['C', 'D'],
      C: ['B', 'D'],
      D: ['B', 'C'],
    },
    expected: {
      A: { points: 3, skipped: 2, penalty: 4, score: 0 },
      B: { points: 9, skipped: 1, penalty: 2, score: 7 },
      C: { points: 6, skipped: 1, penalty: 2, score: 4 },
      D: { points: 5, skipped: 1, penalty: 2, score: 3 },
    },
    winners: ['B'],
    awarded: 23,
  },

  'F - near-total disengagement, and a round with no winner': {
    members: ['A', 'B', 'C'],
    submitters: ['A', 'B', 'C'],
    ballots: {
      A: ['B'],
    },
    expected: {
      A: { points: 2, skipped: 1, penalty: 2, score: 0 },
      B: { points: 3, skipped: 2, penalty: 4, score: 0 },
      C: { points: 2, skipped: 2, penalty: 4, score: 0 },
    },
    winners: [],
    awarded: 7,
  },
}

describe.each(Object.entries(examples))('SPEC.md worked example %s', (_name, example) => {
  const { results } = scoreRound(inputFor(example))
  const byId = new Map(results.map((r) => [r.userId, r]))

  it.each(Object.entries(example.expected))('scores %s as SPEC.md states', (userId, want) => {
    const got = byId.get(userId)
    expect(got).toBeDefined()
    expect(got?.pointsReceived).toBe(want.points)
    expect(got?.filmsSkipped).toBe(want.skipped)
    expect(got?.penalty).toBe(want.penalty)
    expect(got?.score).toBe(want.score)
  })

  it('writes a row for every active member, never a null or a gap', () => {
    expect(results.map((r) => r.userId)).toEqual([...example.members])
  })

  it('records the round winners', () => {
    const won = results.filter((r) => r.isRoundWinner).map((r) => r.userId)
    expect(won).toEqual([...example.winners])
  })

  it('conserves points: awarded equals received', () => {
    const awarded = roundBreakdown(inputFor(example)).reduce((sum, a) => sum + a.points, 0)
    const received = results.reduce((sum, r) => sum + r.pointsReceived, 0)
    expect(awarded).toBe(example.awarded)
    expect(received).toBe(example.awarded)
  })
})

describe('scoreRound', () => {
  const threeWay: RoundInput = {
    members: ['A', 'B', 'C'],
    submissions: [
      { id: 'film-A', userId: 'A' },
      { id: 'film-B', userId: 'B' },
      { id: 'film-C', userId: 'C' },
    ],
    ballots: [{ voterId: 'A', ranking: ['film-B', 'film-C'] }],
  }
  const withBallots = (ballots: readonly Ballot[]): RoundInput => ({ ...threeWay, ballots })

  it('reports how many films each voter was eligible to rank', () => {
    expect(scoreRound(threeWay).eligibleFilms).toBe(2)
  })

  it('treats a missing ballot and an empty ballot identically', () => {
    const empty = scoreRound(withBallots([{ voterId: 'A', ranking: [] }]))
    const absent = scoreRound(withBallots([]))
    expect(empty.results).toEqual(absent.results)
  })

  it('still awards the skip minimum from a voter who ranked nothing', () => {
    const { results } = scoreRound(withBallots([]))
    expect(results.map((r) => r.pointsReceived)).toEqual([2, 2, 2])
    expect(results.map((r) => r.score)).toEqual([0, 0, 0])
  })

  it('records real points for a member forced to 0 for ranking nothing', () => {
    // SPEC.md example C: the explicit "ranked nothing" case fires before the floor, so a
    // non-voter whose film scored well still has points_received - penalty > 0 recorded.
    const { results } = scoreRound({
      members: ['A', 'B', 'C', 'D'],
      submissions: ['A', 'B', 'C', 'D'].map((u) => ({ id: `film-${u}`, userId: u })),
      ballots: [
        { voterId: 'A', ranking: ['film-D', 'film-B', 'film-C'] },
        { voterId: 'B', ranking: ['film-D', 'film-A', 'film-C'] },
        { voterId: 'C', ranking: ['film-D', 'film-A', 'film-B'] },
      ],
    })
    const d = results.find((r) => r.userId === 'D')
    expect(d?.pointsReceived).toBe(9)
    expect(d?.penalty).toBe(6)
    expect(d?.score).toBe(0)
    expect(d?.isRoundWinner).toBe(false)
  })

  it('honours a non-default scoring config', () => {
    const example = inputFor(examples['E - skipping drives a score to 0']!)
    const atPenaltyOne = scoreRound(example, { ...config, skipPenalty: 1 })
    const a = atPenaltyOne.results.find((r) => r.userId === 'A')
    expect(a?.penalty).toBe(2)
    expect(a?.score).toBe(1)

    // The floor and the skip award are configurable too, and the property search varies
    // them -- so each needs to actually reach the arithmetic.
    const atFloorOne = scoreRound(example, { ...config, scoreFloor: 1 })
    expect(atFloorOne.results.find((r) => r.userId === 'A')?.score).toBe(1)

    const generousSkip = scoreRound(example, { ...config, skippedFilmPoints: 2 })
    expect(generousSkip.results.find((r) => r.userId === 'A')?.pointsReceived).toBe(6)
  })

  it('refuses to score a round that never had enough submissions to run', () => {
    // SPEC.md: a round below 3 submissions never leaves `submitting`. A 2-film round is
    // degenerate -- it always ends 1-1. See DECISIONS.md.
    expect(() =>
      scoreRound({
        members: ['A', 'B'],
        submissions: [
          { id: 'film-A', userId: 'A' },
          { id: 'film-B', userId: 'B' },
        ],
        ballots: [{ voterId: 'A', ranking: ['film-B'] }],
      }),
    ).toThrow()
  })

  it.each([
    ['a voter who is not a member', [{ voterId: 'Z', ranking: [] }]],
    ['a voter with no submission in the round', [{ voterId: 'D', ranking: [] }]],
    [
      'two ballots from one voter',
      [
        { voterId: 'A', ranking: [] },
        { voterId: 'A', ranking: [] },
      ],
    ],
    ['a ranking of the voter’s own film', [{ voterId: 'A', ranking: ['film-A'] }]],
    ['a film that is not in this round', [{ voterId: 'A', ranking: ['film-Z'] }]],
    ['the same film ranked twice', [{ voterId: 'A', ranking: ['film-B', 'film-B'] }]],
  ])('rejects %s', (_label, ballots) => {
    const round = { ...withBallots(ballots as readonly Ballot[]), members: ['A', 'B', 'C', 'D'] }
    expect(() => scoreRound(round)).toThrow()
  })

  it.each([
    ['a submission from a non-member', { id: 'film-Z', userId: 'Z' }],
    ['a second submission from one member', { id: 'film-A2', userId: 'A' }],
  ])('rejects %s', (_label, extra) => {
    expect(() =>
      scoreRound({ ...threeWay, submissions: [...threeWay.submissions, extra] }),
    ).toThrow()
  })

  it('rejects a duplicate member', () => {
    expect(() => scoreRound({ ...threeWay, members: ['A', 'A', 'B', 'C'] })).toThrow()
  })
})

describe('roundBreakdown', () => {
  it('shows the arithmetic behind a score, marking skips', () => {
    // SPEC.md example B: A's 13 is "B:4 + C:4 + D:3 + E:2".
    const awards = roundBreakdown(inputFor(examples['B - five films, A ranks only two of four']!))
    const toA = awards
      .filter((a) => a.recipientId === 'A')
      .map((a) => `${a.voterId}:${a.points}${a.rank === null ? '*' : ''}`)
    expect(toA.sort()).toEqual(['B:4', 'C:4', 'D:3', 'E:2'])
  })

  it('marks the skip awards in example C', () => {
    const awards = roundBreakdown(inputFor(examples['E - skipping drives a score to 0']!))
    const toA = awards.filter((a) => a.recipientId === 'A')
    expect(toA.every((a) => a.rank === null && a.points === 1)).toBe(true)
    expect(toA).toHaveLength(3)
  })
})
