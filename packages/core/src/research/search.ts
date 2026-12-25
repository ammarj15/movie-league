/**
 * The property search behind SPEC.md § "What these numbers do and don't guarantee".
 *
 * This exists to guard the implementation, not to make the argument -- all three
 * invariants are provable from the formula. What it catches is a change to `scoreRound`
 * that quietly breaks one of them, and a change to the penalty that quietly worsens the
 * margin anomaly.
 *
 * It varies **every** voter's ballot. Fixing the other voters to a convenient
 * configuration is how the original analysis proved a false result -- see DECISIONS.md,
 * "Claimed penalty 2 closed the skip loophole, on a biased test".
 */

import {
  roundBreakdown,
  scoreRound,
  type Ballot,
  type MemberId,
  type RoundInput,
  type ScoringConfig,
  type SubmissionId,
} from '../scoring'
import { boundedInt, xoshiro128ss } from './prng'

const member = (i: number): MemberId => `m${i}`
const film = (i: number): SubmissionId => `f${i}`

/** Every ordered selection of 0..n of `items`: the full space of legal ballots. */
export function partialPermutations<T>(items: readonly T[]): T[][] {
  const out: T[][] = []
  const walk = (prefix: T[], rest: readonly T[]): void => {
    out.push([...prefix])
    for (let i = 0; i < rest.length; i++) {
      prefix.push(rest[i]!)
      walk(prefix, [...rest.slice(0, i), ...rest.slice(i + 1)])
      prefix.pop()
    }
  }
  walk([], items)
  return out
}

/** Voter index -> every ballot that voter could cast in an `films`-film round. */
export function ballotSpace(films: number): SubmissionId[][][] {
  return Array.from({ length: films }, (_, voter) =>
    partialPermutations(
      Array.from({ length: films }, (_, i) => i)
        .filter((i) => i !== voter)
        .map(film),
    ),
  )
}

export interface SearchCounts {
  readonly films: number
  readonly configurations: number
  /** `(configuration, focal voter, candidate film)` triples examined. */
  readonly decisions: number
  readonly decisionsRankedExactlyOne: number
  /** Skipping beat ranking, measured as a margin against the film's owner. */
  readonly marginViolations: number
  /** Of those: the focal voter had ranked nothing and scores 0 either way. */
  readonly marginViolationsForfeiture: number
  readonly marginViolationsRankedExactlyOne: number
  readonly marginViolationsOther: number
  /** Invariant 2: ranking a film never lowers the voter's own score. */
  readonly rankingLoweredOwnScore: number
  /** Invariant 3: a member who ranked >= 1 film never scores below a no-show's 0. */
  readonly participantBelowNoShow: number
}

interface Mutable extends Omit<SearchCounts, 'films'> {
  configurations: number
  decisions: number
  decisionsRankedExactlyOne: number
  marginViolations: number
  marginViolationsForfeiture: number
  marginViolationsRankedExactlyOne: number
  marginViolationsOther: number
  rankingLoweredOwnScore: number
  participantBelowNoShow: number
}

const emptyCounts = (): Mutable => ({
  configurations: 0,
  decisions: 0,
  decisionsRankedExactlyOne: 0,
  marginViolations: 0,
  marginViolationsForfeiture: 0,
  marginViolationsRankedExactlyOne: 0,
  marginViolationsOther: 0,
  rankingLoweredOwnScore: 0,
  participantBelowNoShow: 0,
})

/**
 * Roster and submissions are the same in every configuration, and so are all 325 of the
 * ballot objects, so they are built once. `scoreRound` still does its full validation on
 * every call -- the saving is the harness not re-allocating constants a few million times.
 */
interface Fixture {
  readonly films: number
  /** Index of the first member with no submission, or -1 when everyone submitted. */
  readonly noShowIndex: number
  readonly space: readonly (readonly Ballot[])[]
  readonly build: (ballots: readonly Ballot[]) => RoundInput
}

/**
 * `nonSubmitters` adds members who have no film in the round. They are what invariant 3
 * is measured against, so without at least one the invariant has nothing to compare to
 * and degenerates into "score >= 0".
 */
function fixture(films: number, nonSubmitters = 0): Fixture {
  const members = Array.from({ length: films + nonSubmitters }, (_, i) => member(i))
  const submissions = members.slice(0, films).map((userId, i) => ({ id: film(i), userId }))
  const space = ballotSpace(films).map((ballots, voter) =>
    ballots.map((ranking): Ballot => ({ voterId: member(voter), ranking })),
  )
  return {
    films,
    noShowIndex: nonSubmitters > 0 ? films : -1,
    space,
    build: (ballots) => ({ members, submissions, ballots }),
  }
}

/**
 * Examine one configuration. The focal voter is voter 0; for each film they left off
 * their ballot, compare skipping it against appending it in last place.
 */
function examine(
  fix: Fixture,
  ballots: readonly Ballot[],
  scoring: ScoringConfig,
  acc: Mutable,
): void {
  acc.configurations++
  const films = fix.films
  const base = scoreRound(fix.build(ballots), scoring).results

  // Against a real no-show's row where the fixture has one, against the 0 a no-show
  // scores by rule where it does not.
  const noShow = fix.noShowIndex >= 0 ? base[fix.noShowIndex]!.score : 0
  for (let i = 0; i < films; i++) {
    if (ballots[i]!.ranking.length > 0 && base[i]!.score < noShow) acc.participantBelowNoShow++
  }

  const focal = ballots[0]!.ranking

  for (let target = 1; target < films; target++) {
    if (focal.includes(film(target))) continue
    acc.decisions++
    if (focal.length === 1) acc.decisionsRankedExactlyOne++

    const appended = [...ballots]
    appended[0] = { voterId: member(0), ranking: [...focal, film(target)] }
    const after = scoreRound(fix.build(appended), scoring).results

    const gainToVoter = after[0]!.score - base[0]!.score
    const gainToRival = after[target]!.score - base[target]!.score

    if (gainToVoter < 0) acc.rankingLoweredOwnScore++
    if (gainToRival > gainToVoter) {
      acc.marginViolations++
      if (focal.length === 0) acc.marginViolationsForfeiture++
      else if (focal.length === 1) acc.marginViolationsRankedExactlyOne++
      else acc.marginViolationsOther++
    }
  }
}

/** Every configuration of every voter's ballot. 125 at 3 films, 65,536 at 4. */
export function exhaustiveSearch(
  films: number,
  scoring: ScoringConfig,
  nonSubmitters = 0,
): SearchCounts {
  const fix = fixture(films, nonSubmitters)
  const acc = emptyCounts()
  const chosen = new Array<Ballot>(films)

  const walk = (voter: number): void => {
    if (voter === films) {
      examine(fix, chosen, scoring, acc)
      return
    }
    for (const ballot of fix.space[voter]!) {
      chosen[voter] = ballot
      walk(voter + 1)
    }
  }
  walk(0)

  return { films, ...acc }
}

/**
 * A uniform sample of configurations, for 5-film rounds where the full space is
 * 1,160,290,625. Each voter's ballot is drawn independently and uniformly from their 65,
 * so every configuration is equally likely.
 */
export function sampledSearch(
  films: number,
  samples: number,
  seed: number,
  scoring: ScoringConfig,
): SearchCounts {
  const fix = fixture(films)
  const next = xoshiro128ss(seed)
  const acc = emptyCounts()
  const chosen = new Array<Ballot>(films)

  for (let n = 0; n < samples; n++) {
    for (let voter = 0; voter < films; voter++) {
      const ballots = fix.space[voter]!
      chosen[voter] = ballots[boundedInt(next, ballots.length)]!
    }
    examine(fix, chosen, scoring, acc)
  }

  return { films, ...acc }
}

/**
 * Invariant 1, checked over the whole space of ballots rather than a sample of rounds.
 *
 * A voter's awards depend only on their own ballot, so enumerating every ballot at a
 * given E is a complete proof for that E -- strictly stronger than sampling it inside
 * the configuration search. Returns the number of violations found.
 */
export function rankedBelowSkippedCount(films: number, scoring: ScoringConfig): number {
  const fix = fixture(films)
  let violations = 0

  for (const ballot of fix.space[0]!) {
    const ballots = Array.from({ length: films }, (_, voter) =>
      voter === 0 ? ballot : ({ voterId: member(voter), ranking: [] } as Ballot),
    )
    const mine = roundBreakdown(fix.build(ballots), scoring).filter(
      (award) => award.voterId === member(0),
    )
    const lowestRanked = mine
      .filter((award) => award.rank !== null)
      .reduce((min, award) => Math.min(min, award.points), Infinity)
    const highestSkipped = mine
      .filter((award) => award.rank === null)
      .reduce((max, award) => Math.max(max, award.points), -Infinity)

    if (lowestRanked < highestSkipped) violations++
  }

  return violations
}
