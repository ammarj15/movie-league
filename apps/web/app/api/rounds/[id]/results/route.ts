import type { RoundPhase } from '@movie-league/core'
import { getDb } from '@/lib/db'
import { forbidden, ok } from '@/lib/api/respond'
import { buildResults } from '@/lib/api/results'
import { resolveRound } from '@/lib/api/seasons'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * Why there is nothing to show yet, for each phase that has no results.
 *
 * Every phase named, as the ballot and watch routes do: an `else` here would tell
 * somebody looking at a cancelled round that "the results are being counted", which is
 * true of no cancelled round and never will be.
 */
const notPublished = (phase: RoundPhase): string => {
  switch (phase) {
    case 'scheduled':
    case 'submitting':
      return 'This round has not been played yet.'
    case 'watching':
      return 'Nobody has voted yet. Results come out when voting closes.'
    case 'voting':
      return 'Voting is still open. Results are published when it closes.'
    case 'awaiting_finalisation':
      // Reachable only if finalisation refused the round between `resolveRound`
      // deriving this phase and this line -- which cannot happen on one request,
      // because `readRoundForMember` finalises before it answers. Named anyway, so
      // that a phase added later fails the typecheck here rather than falling
      // through to a 500.
      return 'Voting has closed. The results are being counted.'
    case 'cancelled':
      return 'This round was cancelled, so it has no results.'
    case 'expired':
      return 'This round never found three films, so it has no results.'
    case 'finalised':
      // Also unreachable: `buildResults` returns a shape for exactly this phase.
      return 'This round is done.'
  }
}

/**
 * A finalised round's scores, with the arithmetic behind each one.
 *
 * **403 until the round finalises** -- SPEC.md § API outline says so in those words,
 * and it is 403 rather than 404 because the caller is a member looking at a round they
 * can already see. A 404 would deny the existence of a round whose page they are on.
 * A non-member still gets 404, from `resolveRound`, before any of this is read.
 *
 * Finalised, not merely past the voting deadline. DECISIONS.md § "`awaiting_finalisation`
 * shows the films and hides the people": the two are different instants, and keying the
 * reveal on the clock rather than on the completed write would open the window SPEC.md
 * § Visibility rule 2 exists to close. In practice a member never sees this refusal for
 * a round whose voting has closed, because the request that would show them the results
 * is the request that writes them.
 */
export async function GET(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, league } = resolved.context
  const names = new Map(league.members.map((member) => [member.userId, member.displayName]))

  const results = await buildResults(getDb(), round.id, phase, names)
  if (!results) return forbidden(notPublished(phase))

  return ok({
    round: { id: round.id, index: round.index, prompt: round.prompt, phase },
    results,
  })
}
