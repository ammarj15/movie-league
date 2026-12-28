import { canEndSeasonEarly, type EndSeasonVerdict, type RoundPhase } from '@movie-league/core'
import {
  endSeasonEarly,
  finaliseRound,
  getSeasonLeagueId,
  listSeasons,
  RoundError,
} from '@movie-league/db'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import { conflict, forbidden, isUuid, notFound, ok } from '@/lib/api/respond'
import { resolveSeason, serialiseSeason } from '@/lib/api/seasons'
import { buildStandings } from '@/lib/api/standings'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * Why the current round will not let the season end.
 *
 * Only two phases refuse, and SPEC.md § Season lifecycle gives the reason in a
 * sentence: the round "can be neither cancelled nor finalised, so there is no coherent
 * standing to publish. Wait, or extend and let it finish."
 */
const whyNot = (phase: RoundPhase): string =>
  phase === 'watching'
    ? 'This round cannot be ended while people are still watching. Wait for it to finish, or extend its deadline.'
    : 'This round cannot be ended while voting is open. Wait for it to finish, or extend its deadline.'

/**
 * The commissioner ending a season before it has run its rounds.
 *
 * **Deferred from M4 to here**, and DECISIONS.md says why: SPEC.md requires an
 * `awaiting finalisation` round to be *finalised first and counted*, which needed
 * `round_results` to exist. `canEndSeasonEarly` has shipped in core since M4 with all
 * eight phases tested; this is the half that was missing.
 *
 * Three answers, from that one predicate:
 *
 * - `rejected` -- `watching` or `voting`. 409, because the request is well-formed and
 *   the league's state refuses it.
 * - `finalise_first` -- `awaiting finalisation`. The round is finalised through the
 *   same function every other path uses, and counts normally. Note this almost never
 *   fires: resolving the season above already finalises a closed round, so by the time
 *   the verdict is read the phase is usually `finalised`. It stays because "usually"
 *   is not a guarantee, and because a round that became due between the two reads must
 *   not be silently discarded.
 * - `allowed` -- everything else. Every live round is cancelled and the season closes
 *   on the rounds that did complete.
 */
export async function POST(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params
  if (!isUuid(id)) return notFound()

  // The league is reached through the season, so a non-member gets the same 404 they
  // get everywhere else -- before anything about the season is read back to them.
  const leagueId = await getSeasonLeagueId(getDb(), id)
  if (!leagueId) return notFound()

  const resolved = await resolveSeason(leagueId)
  if (!resolved.ok) return resolved.response

  const { actorIsCommissioner, current } = resolved.context
  if (!actorIsCommissioner) return forbidden('Only the commissioner can end a season.')

  // No running season, or one that is not this one. Either way there is nothing here
  // to end, and saying which would tell a member about a season they are not in.
  if (!current || current.season.id !== id) {
    return conflict('no_running_season', 'This season is not running.')
  }

  const verdict: EndSeasonVerdict = canEndSeasonEarly(current.phase)
  if (verdict === 'rejected') {
    return conflict('round_in_progress', whyNot(current.phase))
  }

  if (verdict === 'finalise_first') {
    await finaliseRound(getDb(), current.round.id, now())
  }

  try {
    await endSeasonEarly(getDb(), id, now())
  } catch (error) {
    if (error instanceof RoundError) return conflict('cannot_end', error.message)
    throw error
  }

  // Re-read, so the caller is told what the season now is rather than what they asked
  // for -- `abandoned` rather than `complete` when too few rounds were played, which
  // is a decision the write made and not one the request carried.
  const [ended] = (await listSeasons(getDb(), leagueId)).filter((season) => season.id === id)
  if (!ended) throw new Error('the season was ended but could not be read back')

  return ok({
    season: { ...serialiseSeason(ended), championIds: ended.championIds },
    standings: await buildStandings(getDb(), ended),
  })
}
