import { canCancelRound } from '@movie-league/core'
import { cancelRound, RoundError } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import { conflict, forbidden, ok } from '@/lib/api/respond'
import { resolveRound, resolveSeason, serialiseCurrentRound } from '@/lib/api/seasons'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * The commissioner cancelling a stalled round.
 *
 * Only while it is still `submitting`. SPEC.md § Short rounds: once a round reaches
 * `watching` there are three films and people are watching them, and destroying it
 * would throw away work members have already done. A stuck watching or voting round is
 * handled by extending its deadline instead -- `PATCH /api/rounds/:id`.
 */
export async function POST(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, actorIsCommissioner, league } = resolved.context
  if (!actorIsCommissioner) {
    return forbidden('Only the commissioner can cancel a round.')
  }

  if (!canCancelRound(phase)) {
    return conflict(
      'cannot_cancel',
      phase === 'watching' || phase === 'voting'
        ? 'This round has its films and cannot be cancelled. Extend its deadline instead.'
        : 'This round is not open for submissions.',
    )
  }

  try {
    await cancelRound(getDb(), round.id, now())
  } catch (error) {
    if (error instanceof RoundError) return conflict('cannot_cancel', error.message)
    throw error
  }

  // The replacement is appended in the same transaction, so the league always has a
  // round to be on. Answer with it.
  const after = await resolveSeason(league.id)
  if (!after.ok || !after.context.current) {
    throw new Error('the round was cancelled but its replacement could not be read back')
  }

  return ok({ round: serialiseCurrentRound(after.context.current, after.context.mySubmission) })
}
