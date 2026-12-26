/**
 * Season standings, from SPEC.md § Season lifecycle. Pure and synchronous.
 *
 * Only *counting* rounds reach this function -- cancelled and expired rounds never
 * produce results and are not part of the season. The live leaderboard and the final
 * standing are the same calculation; there is no provisional mode.
 */

import { config } from './config'
import { ScoringError, type MemberId, type MemberRoundResult } from './scoring'

export interface FinalisedRound {
  readonly roundId: string
  readonly results: readonly MemberRoundResult[]
}

export interface SeasonInput {
  readonly members: readonly MemberId[]
  /** Finalised rounds in play order. */
  readonly rounds: readonly FinalisedRound[]
  readonly dropLowest: boolean
}

export interface SeasonConfig {
  readonly minCountingRoundsForDropLowest: number
  readonly minCountingRoundsForChampion: number
  readonly maxSeasonRounds: number
}

export interface StandingRow {
  readonly userId: MemberId
  /** Every round's score in play order, before the drop. */
  readonly roundScores: readonly number[]
  readonly droppedRoundId: string | null
  /** Season points, with the dropped round excluded. */
  readonly totalPoints: number
  /** Counted across every round played, including a dropped one. */
  readonly roundWins: number
  /** The best score achieved, including in a dropped round. */
  readonly bestRoundScore: number
  /** Competition ranking: a shared 1st is followed by 3rd. */
  readonly rank: number
  readonly isChampion: boolean
}

export interface SeasonStandings {
  readonly rows: readonly StandingRow[]
  readonly countingRounds: number
  readonly dropApplied: boolean
  readonly championIds: readonly MemberId[]
  /**
   * Too few counting rounds for a champion to mean anything, so `championIds` is empty.
   *
   * This is NOT `seasons.status = 'abandoned'`, and M8 must not write it as one. A season
   * one round in reports `true` here and is perfectly healthy; `abandoned` additionally
   * requires that the season has *ended*. This flag answers only "could these rounds crown
   * anyone", which is the same question for a live leaderboard and a final standing --
   * SPEC.md requires both to use one rule.
   */
  readonly championUndecided: boolean
}

function scoresByMember(
  season: SeasonInput,
  seasonConfig: SeasonConfig,
): Map<MemberId, MemberRoundResult[]> {
  if (season.rounds.length > seasonConfig.maxSeasonRounds) {
    throw new ScoringError(
      `a season counts at most ${seasonConfig.maxSeasonRounds} rounds, got ${season.rounds.length}`,
    )
  }

  const roster = new Set(season.members)
  if (roster.size !== season.members.length) {
    throw new ScoringError('duplicate member in the roster')
  }

  const byMember = new Map<MemberId, MemberRoundResult[]>(season.members.map((id) => [id, []]))
  const roundIds = new Set<string>()

  for (const round of season.rounds) {
    if (roundIds.has(round.roundId)) throw new ScoringError(`duplicate round ${round.roundId}`)
    roundIds.add(round.roundId)

    const seen = new Set<MemberId>()
    for (const result of round.results) {
      const scores = byMember.get(result.userId)
      if (scores === undefined) {
        throw new ScoringError(
          `round ${round.roundId} scores ${result.userId}, who is not a member`,
        )
      }
      if (seen.has(result.userId)) {
        throw new ScoringError(`round ${round.roundId} has two rows for ${result.userId}`)
      }
      seen.add(result.userId)
      scores.push(result)
    }
    // SPEC.md: `round_results` carries a row for EVERY active member, so a missing row is
    // a corrupted round rather than an implied zero.
    for (const userId of season.members) {
      if (!seen.has(userId)) {
        throw new ScoringError(`round ${round.roundId} has no row for ${userId}`)
      }
    }
  }

  return byMember
}

/**
 * Index of the lowest score; ties resolve to the earliest round, so the drop is stable.
 *
 * Exactly one round is dropped and the count is deliberately not configurable: SPEC.md
 * fixes it at one for every season length, which is what lets the commissioner add a
 * round mid-season without retroactively rescoring the earlier ones.
 */
function lowestScoreIndex(scores: readonly number[]): number {
  let lowest = 0
  for (let i = 1; i < scores.length; i++) {
    if (scores[i]! < scores[lowest]!) lowest = i
  }
  return lowest
}

export function seasonStandings(
  season: SeasonInput,
  seasonConfig: SeasonConfig = config,
): SeasonStandings {
  const byMember = scoresByMember(season, seasonConfig)
  const countingRounds = season.rounds.length
  const dropApplied =
    season.dropLowest && countingRounds >= seasonConfig.minCountingRoundsForDropLowest

  const unranked = season.members.map((userId) => {
    const results = byMember.get(userId)!
    const roundScores = results.map((r) => r.score)
    const raw = roundScores.reduce((sum, s) => sum + s, 0)
    const dropIndex = dropApplied && roundScores.length > 0 ? lowestScoreIndex(roundScores) : -1

    return {
      userId,
      roundScores,
      droppedRoundId: dropIndex >= 0 ? season.rounds[dropIndex]!.roundId : null,
      totalPoints: dropIndex >= 0 ? raw - roundScores[dropIndex]! : raw,
      // Both tiebreakers read every round played. A round win is a matter of record and
      // the best single score is the best achieved -- neither is erased by the drop.
      roundWins: results.filter((r) => r.isRoundWinner).length,
      bestRoundScore: roundScores.reduce((max, s) => Math.max(max, s), 0),
    }
  })

  const ordered = [...unranked].sort(
    (a, b) =>
      b.totalPoints - a.totalPoints ||
      b.roundWins - a.roundWins ||
      b.bestRoundScore - a.bestRoundScore ||
      season.members.indexOf(a.userId) - season.members.indexOf(b.userId),
  )

  const level = (a: (typeof ordered)[number], b: (typeof ordered)[number]) =>
    a.totalPoints === b.totalPoints &&
    a.roundWins === b.roundWins &&
    a.bestRoundScore === b.bestRoundScore

  const championUndecided = countingRounds < seasonConfig.minCountingRoundsForChampion
  let rank = 0
  const rows = ordered.map((row, index) => {
    if (index === 0 || !level(row, ordered[index - 1]!)) rank = index + 1
    return { ...row, rank, isChampion: !championUndecided && rank === 1 }
  })

  return {
    rows,
    countingRounds,
    dropApplied,
    championIds: rows.filter((r) => r.isChampion).map((r) => r.userId),
    championUndecided,
  }
}
