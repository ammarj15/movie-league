import { ok } from '@/lib/api/respond'
import { resolveRoster } from '@/lib/api/roster'
import { serialiseLeagueDetail } from '@/lib/api/leagues'
import { resolveSeason, serialiseCurrentRound, serialiseSeason } from '@/lib/api/seasons'

/**
 * SPEC.md § API outline specifies "league detail + current round + standings". M4 adds
 * the middle one; standings still wait for M8, which creates `round_results` -- there
 * is nothing to stand on until a round can finalise.
 *
 * `currentRound` is null for a league with no running season, which is the ordinary
 * state before a league's first season and between seasons.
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

  const season = await resolveSeason(id)
  const current = season.ok ? season.context.current : null
  const mySubmission = season.ok ? season.context.mySubmission : null

  return ok({
    league: serialiseLeagueDetail(resolved.context.league),
    season: current ? serialiseSeason(current.season) : null,
    currentRound: current ? serialiseCurrentRound(current, mySubmission) : null,
  })
}
