import Link from 'next/link'
import { minCountingRoundsForDropLowest } from '@movie-league/core'
import type { StandingsView } from '@/lib/api/standings'

/**
 * The season table, live or final -- there is only one, which is SPEC.md's rule and
 * not a shortcut: *"The live leaderboard uses the same rule as a final standing... No
 * separate 'provisional' scoring."*
 *
 * A server component. Nothing here decides anything; `seasonStandings` in core did the
 * deciding and `buildStandings` turned it into this shape.
 *
 * Mobile-first: rank, name and total on one line, with the per-round scores underneath
 * as small numbers rather than as columns. Five members and eight rounds is a 40-cell
 * grid, which does not fit at 375px and does not need to.
 */
export function Leaderboard({
  standings,
  leagueId,
  /**
   * Whether to offer the archive. False on the archive itself, which otherwise
   * renders a link to the page it is already on, once per season listed.
   */
  linkToArchive = true,
}: {
  standings: StandingsView
  leagueId: string
  linkToArchive?: boolean
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold">
          Season {standings.seasonNumber}
          {standings.status === 'complete' && ' · final'}
          {standings.status === 'abandoned' && ' · abandoned'}
        </h2>
        {linkToArchive && (
          <Link
            href={`/leagues/${leagueId}/seasons`}
            className="text-sm underline underline-offset-4 opacity-70"
          >
            Past seasons
          </Link>
        )}
      </div>

      <p className="text-sm opacity-70">{summary(standings)}</p>

      <ol className="flex flex-col gap-2">
        {standings.rows.map((row) => (
          <li
            key={row.userId}
            className="border-ink/15 flex flex-col gap-1 rounded-xl border px-4 py-3"
          >
            <div className="flex items-baseline gap-3">
              <span className="w-6 shrink-0 text-sm opacity-60 tabular-nums">{row.rank}</span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {row.displayName}
                {row.isChampion && (
                  <span className="ml-2 text-xs font-normal uppercase tracking-wide opacity-70">
                    champion
                  </span>
                )}
              </span>
              <span className="text-lg font-semibold tabular-nums">{row.totalPoints}</span>
            </div>

            <div className="flex flex-wrap gap-x-3 gap-y-1 pl-9 text-xs opacity-70">
              <span>
                {row.roundScores.join(' · ')}
                {/* Named rather than merely subtracted: a total that does not add up
                    from the row of numbers beside it is the kind of thing somebody
                    reads as a bug in the scoring. */}
                {row.droppedRoundId !== null &&
                  ` (lowest dropped: ${Math.min(...row.roundScores)})`}
              </span>
              {row.roundWins > 0 && (
                <span>
                  {row.roundWins} round win{row.roundWins === 1 ? '' : 's'}
                </span>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

/**
 * One line about where the season is, and what the table is and is not doing yet.
 *
 * The drop threshold is said out loud before it applies. Otherwise the totals change
 * meaning between round 2 and round 3 with nothing on the page to explain it -- and
 * SPEC.md's whole reason for one rule rather than two is that a member should never
 * have to wonder whether what they are looking at counts.
 */
function summary(standings: StandingsView): string {
  const played = `${standings.countingRounds} of ${standings.plannedRounds} rounds`
  const over = standings.status !== null

  if (standings.status === 'abandoned') {
    return `${played} played. Too few to decide a champion, so none was recorded.`
  }
  if (standings.dropApplied) {
    return over
      ? `${played} played, each player's lowest dropped.`
      : `${played}, each player's lowest dropped.`
  }
  // Asked BEFORE "the season is over", not after. A finished season with the setting
  // switched off was being told there were "too few rounds for a drop" -- true of a
  // short season and a lie about a six-round one that simply never wanted the drop.
  // M8's pre-review.
  if (!standings.dropLowest) {
    return over
      ? `${played} played. Every round counted; drop-lowest was off for this season.`
      : `${played}. Every round counts; drop-lowest is off for this season.`
  }
  if (over) {
    return `${played} played. Too few for a drop, so every round counted.`
  }

  return `${played}. Drop-lowest starts at ${minCountingRoundsForDropLowest}, so every round counts so far.`
}
