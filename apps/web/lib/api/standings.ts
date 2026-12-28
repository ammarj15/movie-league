/**
 * The leaderboard, live and final, from the same calculation.
 *
 * SPEC.md § Season lifecycle: *"The live leaderboard uses the same rule as a final
 * standing -- it shows what the table would be if the season ended now, including
 * drop-lowest once 3 rounds have finalised. No separate 'provisional' scoring."* So
 * there is one function here and no mode flag, and `seasonStandings` in core is the
 * whole of it.
 *
 * It stands on `round_results` and never on `votes`: a finalised round's score is the
 * one that was written, and recomputing it is the bug SPEC.md § Data model names.
 */

import { seasonStandings, type SeasonStandings } from '@movie-league/core'
import {
  listDisplayNames,
  listFinalisedRounds,
  listSeasons,
  toFinalisedRound,
  type Db,
  type SeasonRow,
} from '@movie-league/db'

export interface StandingRowView {
  readonly userId: string
  readonly displayName: string
  /** Every round's score in play order, before the drop. */
  readonly roundScores: readonly number[]
  readonly droppedRoundId: string | null
  readonly totalPoints: number
  readonly roundWins: number
  readonly bestRoundScore: number
  /** Competition ranking: a shared 1st is followed by 3rd. */
  readonly rank: number
  readonly isChampion: boolean
}

export interface StandingsView {
  readonly seasonId: string
  readonly seasonNumber: number
  readonly status: SeasonRow['status']
  readonly plannedRounds: number
  readonly dropLowest: boolean
  /** Whether the drop is actually being applied yet, which needs 3 counting rounds. */
  readonly dropApplied: boolean
  readonly countingRounds: number
  /**
   * Too few rounds for a champion to mean anything.
   *
   * **Not the same as `status = 'abandoned'`**, and the distinction matters on a live
   * leaderboard: a season one round in reports `true` here and is perfectly healthy.
   * `abandoned` additionally requires that the season has ended.
   */
  readonly championUndecided: boolean
  /** The rounds the table is built from, in play order -- its columns. */
  readonly rounds: readonly { readonly roundId: string; readonly index: number }[]
  /** Ordered by rank: the table as it would be printed. */
  readonly rows: readonly StandingRowView[]
}

/**
 * A season's table, or null when it has no finalised round to stand on.
 *
 * Null rather than a table of zeroes. A league in its first round has no standings, and
 * a column of noughts beside everybody's name invites a reading -- "everyone is level"
 * -- that is not what is true; what is true is that nothing has been scored yet.
 *
 * **Who is in the table comes from the results, not from the roster.** Every finalised
 * round carries a row for every member active when it finalised, and the roster is
 * locked for the season, so the two agree for a running season. They do not agree for a
 * past one: a member kicked between seasons keeps their rows -- that is why the row is
 * kept -- and `seasonStandings` would throw given a roster they are missing from.
 */
export async function buildStandings(db: Db, season: SeasonRow): Promise<StandingsView | null> {
  const played = await listFinalisedRounds(db, season.id)
  if (played.length === 0) return null

  const members = played[0]!.results.map((row) => row.userId)
  const names = await listDisplayNames(db, members)

  const standings: SeasonStandings = seasonStandings({
    members,
    rounds: played.map(toFinalisedRound),
    dropLowest: season.dropLowest,
  })

  return {
    seasonId: season.id,
    seasonNumber: season.number,
    status: season.status,
    plannedRounds: season.plannedRounds,
    dropLowest: season.dropLowest,
    dropApplied: standings.dropApplied,
    countingRounds: standings.countingRounds,
    championUndecided: standings.championUndecided,
    rounds: played.map((round) => ({ roundId: round.roundId, index: round.index })),
    rows: standings.rows.map((row) => ({
      ...row,
      displayName: names.get(row.userId) ?? 'A former member',
    })),
  }
}

/**
 * The newest season this league has a table for, and that table.
 *
 * **Newest with a table**, not simply newest. A season's first round has not finalised
 * for days or weeks, and keying on the latest season blanks the leaderboard for all of
 * it -- so starting season 2 would hide season 1's final standings, which is the
 * opposite of what a leaderboard is for and the opposite of what the decision to read
 * the latest season was written to achieve. Found by M8's pre-review.
 *
 * Null for a league that has never finalised a round anywhere.
 */
export async function latestStandings(db: Db, leagueId: string): Promise<StandingsView | null> {
  for (const season of await listSeasons(db, leagueId)) {
    const standings = await buildStandings(db, season)
    if (standings) return standings
  }

  return null
}
