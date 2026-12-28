import { listSeasons } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { ok } from '@/lib/api/respond'
import { resolveRoster } from '@/lib/api/roster'
import { serialiseLeagueDetail } from '@/lib/api/leagues'
import { resolveSeason, serialiseCurrentRound, serialiseSeason } from '@/lib/api/seasons'
import { latestStandings } from '@/lib/api/standings'

/**
 * SPEC.md § API outline specifies "league detail + current round + standings". M4
 * added the middle one; M8 adds the third, which had nothing to stand on until
 * `round_results` existed.
 *
 * `currentRound` is null for a league with no running season, which is the ordinary
 * state before a league's first one and between seasons. `season` and `standings`
 * outlive it: they describe the league's LATEST season, so the table of the one that
 * just finished is still there to read. `standings` is null until that season's first
 * round finalises -- a table of noughts would invite the reading "everyone is level",
 * which is not the same thing as "nothing has been scored yet".
 */
interface Context {
  params: Promise<{ id: string }>
}

export async function GET(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  // Session, uuid shape and membership in one place, so the 404-not-403 rule is the
  // same function every route in this group calls rather than a habit each repeats.
  const resolved = await resolveRoster(id)
  if (!resolved.ok) return resolved.response

  // Resolved first, and the order matters: this is what finalises a round whose voting
  // has closed, so the standings read below include it rather than lagging a request
  // behind. SPEC.md § "Finalisation is lazy and idempotent" -- the first request that
  // needs results is this one.
  const season = await resolveSeason(id)
  const current = season.ok ? season.context.current : null
  const mySubmission = season.ok ? season.context.mySubmission : null

  // The LATEST season, which is not the same as the running one and deliberately so.
  // Finalising the last round of a season ends it, and an ended season has no current
  // round -- so reading the running season here would blank the table at the exact
  // moment it matters most, and a league between seasons would show nothing of the one
  // it just played. `status` is on the wire, so a client can tell which it is.
  const [latest] = await listSeasons(getDb(), id)

  return ok({
    league: serialiseLeagueDetail(resolved.context.league),
    season: latest ? serialiseSeason(latest) : null,
    currentRound: current ? serialiseCurrentRound(current, mySubmission) : null,
    // The newest season that HAS a table, which is not always the newest season: the
    // first round of a new one takes weeks to finalise, and blanking the leaderboard
    // for all of it would hide the season that just finished.
    standings: await latestStandings(getDb(), id),
  })
}
