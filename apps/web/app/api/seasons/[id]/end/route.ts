import { canEndSeasonEarly, type EndSeasonVerdict, type RoundPhase } from '@movie-league/core'
import { endSeasonEarly, finaliseRound, getSeason, RoundError } from '@movie-league/db'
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
 * **The season is read before and after resolving it**, which is not bookkeeping.
 * Resolving the league finalises a round whose voting has closed, and if that was the
 * season's last planned round the season *ends inside that call* — there is then no
 * running season left, and a route that only looked afterwards would answer 409
 * "this season is not running" for a request that had just succeeded. SPEC.md
 * § Edge cases puts this case under **allowed**. M8's pre-review reproduced the 409.
 */
export async function POST(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params
  if (!isUuid(id)) return notFound()

  const db = getDb()

  // The league is reached through the season, so a non-member gets the same 404 they
  // get everywhere else -- before anything about the season is read back to them.
  const before = await getSeason(db, id)
  if (!before) return notFound()

  const resolved = await resolveSeason(before.leagueId)
  if (!resolved.ok) return resolved.response

  const { actorIsCommissioner, current } = resolved.context
  if (!actorIsCommissioner) return forbidden('Only the commissioner can end a season.')

  if (before.status !== null) {
    return conflict('no_running_season', 'This season has already ended.')
  }

  // Resolving may have ended it, by finalising its last round. That is this request
  // succeeding, not failing.
  const after = await getSeason(db, id)
  if (after && after.status !== null) {
    return ok({
      season: { ...serialiseSeason(after), championIds: after.championIds },
      standings: await buildStandings(db, after),
    })
  }

  if (!current || current.season.id !== id) {
    return conflict('no_running_season', 'This season is not running.')
  }

  try {
    const verdict: EndSeasonVerdict = canEndSeasonEarly(current.phase)
    if (verdict === 'rejected') {
      return conflict('round_in_progress', whyNot(current.phase))
    }

    // Rarely reached: resolving the league above already finalises a closed round. It
    // stays because "already" is not a guarantee -- a round that became due between
    // the two reads must be finalised and counted rather than silently discarded.
    if (verdict === 'finalise_first') {
      await finaliseRound(db, current.round.id, now())
    }

    await endSeasonEarly(db, id, now())
  } catch (error) {
    // `endSeasonEarly` re-derives every live round's phase under its own row lock, so
    // a round that moved into `watching` since the check above is refused here rather
    // than cancelled. 409, because the request was well formed.
    if (error instanceof RoundError) return conflict('cannot_end', error.message)
    throw error
  }

  // Re-read, so the caller is told what the season now is rather than what they asked
  // for -- `abandoned` rather than `complete` when too few rounds were played, which
  // is a decision the write made and not one the request carried.
  const ended = await getSeason(db, id)
  if (!ended) throw new Error('the season was ended but could not be read back')

  return ok({
    season: { ...serialiseSeason(ended), championIds: ended.championIds },
    standings: await buildStandings(db, ended),
  })
}
