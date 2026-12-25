/**
 * Round scoring, from SPEC.md § Scoring. Pure and synchronous: no clock, no I/O, no
 * framework. The six worked examples in SPEC.md are the fixtures in `scoring.test.ts`.
 */

import { config } from './config'

export type MemberId = string
export type SubmissionId = string

export interface Submission {
  readonly id: SubmissionId
  readonly userId: MemberId
}

/**
 * One voter's ranking, best first. Ranks are the array positions, so SPEC.md's
 * "ranks must be contiguous 1..k with no gaps" is structural here and cannot be violated;
 * the API still rejects a gapped ballot before it ever reaches this module.
 */
export interface Ballot {
  readonly voterId: MemberId
  readonly ranking: readonly SubmissionId[]
}

export interface RoundInput {
  /** Every active member of the league, including those who never submitted. */
  readonly members: readonly MemberId[]
  readonly submissions: readonly Submission[]
  readonly ballots: readonly Ballot[]
}

export interface ScoringConfig {
  readonly skippedFilmPoints: number
  readonly skipPenalty: number
  readonly scoreFloor: number
  readonly minSubmissionsPerRound: number
}

/** One `round_results` row. A member who never submitted gets real zeroes, not nulls. */
export interface MemberRoundResult {
  readonly userId: MemberId
  readonly pointsReceived: number
  readonly filmsSkipped: number
  readonly penalty: number
  readonly score: number
  readonly isRoundWinner: boolean
}

export interface RoundScore {
  /** E: the films each voter was eligible to rank, = submissions - 1. */
  readonly eligibleFilms: number
  readonly results: readonly MemberRoundResult[]
}

/** One voter's award to one film. `rank` is null when the voter skipped it. */
export interface Award {
  readonly voterId: MemberId
  readonly submissionId: SubmissionId
  readonly recipientId: MemberId
  readonly rank: number | null
  readonly points: number
}

export class ScoringError extends Error {
  override readonly name = 'ScoringError'
}

const fail = (message: string): never => {
  throw new ScoringError(message)
}

interface Validated {
  readonly eligibleFilms: number
  readonly submissions: readonly Submission[]
  /** Submitter -> their ranking. A member who never voted is absent. */
  readonly rankings: ReadonlyMap<MemberId, readonly SubmissionId[]>
}

function validate(round: RoundInput, scoring: ScoringConfig): Validated {
  // A round below the minimum never leaves `submitting`, so scoring one means something
  // upstream is wrong. A 2-film round in particular is degenerate -- it always ends 1-1,
  // every time, with no winner. See DECISIONS.md, "Rounds wait for 3 submissions".
  if (round.submissions.length < scoring.minSubmissionsPerRound) {
    fail(
      `a round needs ${scoring.minSubmissionsPerRound} submissions to be scored, got ` +
        `${round.submissions.length}`,
    )
  }

  const members = new Set<MemberId>()
  for (const userId of round.members) {
    if (members.has(userId)) fail(`duplicate member ${userId}`)
    members.add(userId)
  }

  const submissionIds = new Set<SubmissionId>()
  const submitters = new Map<MemberId, SubmissionId>()
  for (const submission of round.submissions) {
    if (!members.has(submission.userId)) fail(`submission from non-member ${submission.userId}`)
    if (submitters.has(submission.userId)) fail(`member ${submission.userId} submitted twice`)
    if (submissionIds.has(submission.id)) fail(`duplicate submission ${submission.id}`)
    submissionIds.add(submission.id)
    submitters.set(submission.userId, submission.id)
  }

  const rankings = new Map<MemberId, readonly SubmissionId[]>()
  for (const ballot of round.ballots) {
    const own = submitters.get(ballot.voterId)
    if (!members.has(ballot.voterId)) fail(`ballot from non-member ${ballot.voterId}`)
    if (own === undefined) fail(`${ballot.voterId} has no submission and cannot vote`)
    if (rankings.has(ballot.voterId)) fail(`${ballot.voterId} submitted two ballots`)

    const seen = new Set<SubmissionId>()
    for (const id of ballot.ranking) {
      if (id === own) fail(`${ballot.voterId} ranked their own film`)
      if (!submissionIds.has(id)) fail(`${ballot.voterId} ranked ${id}, which is not in this round`)
      if (seen.has(id)) fail(`${ballot.voterId} ranked ${id} twice`)
      seen.add(id)
    }
    rankings.set(ballot.voterId, ballot.ranking)
  }

  return {
    eligibleFilms: Math.max(0, round.submissions.length - 1),
    submissions: round.submissions,
    rankings,
  }
}

/**
 * Every award in the round: what each voter gave each film, and whether they ranked it.
 *
 * This is the arithmetic a result page shows ("B:4 + C:4 + D:3 + E:2 = 13"), and the
 * evidence for SPEC.md's conservation check. It is kept out of `scoreRound` so the hot
 * path of the property search does not allocate a row per voter-film pair.
 */
export function roundBreakdown(
  round: RoundInput,
  scoring: ScoringConfig = config,
): readonly Award[] {
  const { eligibleFilms, submissions, rankings } = validate(round, scoring)
  const awards: Award[] = []

  for (const submission of submissions) {
    const voterId = submission.userId
    const ranking = rankings.get(voterId) ?? []
    for (const target of submissions) {
      if (target.userId === voterId) continue
      const index = ranking.indexOf(target.id)
      const ranked = index >= 0
      awards.push({
        voterId,
        submissionId: target.id,
        recipientId: target.userId,
        rank: ranked ? index + 1 : null,
        points: ranked ? eligibleFilms - index : scoring.skippedFilmPoints,
      })
    }
  }

  return awards
}

/**
 * Score a round. Returns one row per active member, in roster order.
 *
 * `points_received - 2 x films_skipped`, floored at 0, with "no submission" and "ranked
 * nothing" forced to 0 *before* the floor applies -- the explicit cases matter because a
 * non-voter whose film scored well can have `points_received - penalty > 0`.
 */
export function scoreRound(round: RoundInput, scoring: ScoringConfig = config): RoundScore {
  const { eligibleFilms, submissions, rankings } = validate(round, scoring)

  const received = new Map<MemberId, number>()
  const skipped = new Map<MemberId, number>()
  for (const submission of submissions) {
    received.set(submission.userId, 0)
    skipped.set(submission.userId, 0)
  }

  // Every eligible film gets something from every voter: `E - rank + 1` if ranked, the
  // skip minimum otherwise -- including from a voter who ranked nothing at all, which is
  // why D and E still hand out points in SPEC.md worked examples C and F.
  for (const submission of submissions) {
    const voterId = submission.userId
    const ranking = rankings.get(voterId) ?? []
    const rankOf = new Map<SubmissionId, number>()
    ranking.forEach((id, index) => rankOf.set(id, index))

    for (const target of submissions) {
      if (target.userId === voterId) continue
      const index = rankOf.get(target.id)
      const points = index === undefined ? scoring.skippedFilmPoints : eligibleFilms - index
      received.set(target.userId, received.get(target.userId)! + points)
    }
    skipped.set(voterId, eligibleFilms - ranking.length)
  }

  const scored = round.members.map((userId) => {
    const pointsReceived = received.get(userId)
    if (pointsReceived === undefined) {
      return { userId, pointsReceived: 0, filmsSkipped: 0, penalty: 0, score: 0 }
    }
    const filmsSkipped = skipped.get(userId)!
    const penalty = scoring.skipPenalty * filmsSkipped
    const rankedNothing = (rankings.get(userId) ?? []).length === 0
    const score = rankedNothing ? 0 : Math.max(scoring.scoreFloor, pointsReceived - penalty)
    return { userId, pointsReceived, filmsSkipped, penalty, score }
  })

  // A round where everyone scores 0 has no winner -- SPEC.md worked example F.
  const best = scored.reduce((max, r) => Math.max(max, r.score), 0)
  const results = scored.map((r) => ({ ...r, isRoundWinner: best > 0 && r.score === best }))

  return { eligibleFilms, results }
}
