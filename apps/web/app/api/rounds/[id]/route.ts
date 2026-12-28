import { canExtendDeadline, validatePrompt, type RoundPhase } from '@movie-league/core'
import { extendDeadline, RoundError, setPrompt, type ExtendableDeadline } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import {
  badRequest,
  badRequestFrom,
  conflict,
  forbidden,
  ok,
  readJsonBody,
  stringField,
} from '@/lib/api/respond'
import { resolveRound, serialiseRound } from '@/lib/api/seasons'

interface Context {
  params: Promise<{ id: string }>
}

/** A round as its league's members may see it. Non-members get 404, never 403. */
export async function GET(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, schedule, league, viewer } = resolved.context
  return ok({ round: serialiseRound(round, phase, schedule, league.timeZone, viewer) })
}

/**
 * The one deadline a round's current phase is actually waiting on.
 *
 * A commissioner may only push *that* one. Extending `submissionClosesAt` on a round in
 * `watching` would make `now < submissionCloses` true again and walk the round backwards
 * into `submitting`, re-opening submissions after the lineup was revealed and restarting
 * the 21-day watch window. SPEC.md protects a round past `watching` from being ended; it
 * should equally be protected from being reopened, and the commissioner's stated tool for
 * a stuck round is extending *its live* deadline.
 */
function liveDeadline(phase: RoundPhase): ExtendableDeadline | null {
  if (phase === 'submitting') return 'submissionClosesAt'
  if (phase === 'watching') return 'votingOpensAt'
  if (phase === 'voting') return 'votingClosesAt'
  return null
}

const deadlineNames: Record<string, ExtendableDeadline> = {
  submissionClosesAt: 'submissionClosesAt',
  votingOpensAt: 'votingOpensAt',
  votingClosesAt: 'votingClosesAt',
}

/**
 * The commissioner writing a prompt, or pushing a deadline later.
 *
 * Two powers in one route because SPEC.md § API outline puts them there: "commissioner:
 * prompt (pre-open only) / deadlines".
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, schedule, actorIsCommissioner, league } = resolved.context
  if (!actorIsCommissioner) {
    return forbidden('Only the commissioner can change a round.')
  }

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const prompt = stringField(body, 'prompt')
  if (prompt !== null) {
    // Pre-open only. Once a round is open its prompt is what people submitted
    // against, and rewriting it would change the question after the answers.
    if (phase !== 'scheduled') {
      return conflict('round_open', 'A prompt can only be set before the round opens.')
    }

    let validated
    try {
      validated = validatePrompt(prompt)
    } catch (error) {
      return badRequestFrom(error)
    }

    // Setting the prompt rebases all five timestamps from this moment, so a round
    // stalled for a week does not open with a week burnt off its window.
    await setPrompt(getDb(), round.id, { prompt: validated, now: now() })
    return await reread(id, league.timeZone)
  }

  const requested = stringField(body, 'deadline')
  const to = stringField(body, 'to')
  if (requested === null || to === null) {
    return badRequest('Send either a prompt, or a deadline and the instant to move it to.')
  }

  const deadline = deadlineNames[requested]
  if (!deadline) return badRequest('That is not a deadline this round has.')

  const live = liveDeadline(phase)
  if (live === null) {
    return conflict('no_live_deadline', 'This round has no deadline left to extend.')
  }
  if (deadline !== live) {
    return conflict(
      'not_the_live_deadline',
      'Only the deadline this round is currently waiting on can be extended.',
    )
  }

  const instant = new Date(to)
  if (Number.isNaN(instant.getTime())) return badRequest('That is not a date.')

  // Compared against the EFFECTIVE deadline, not the stored column. The derivation
  // takes max(stored, derived), so anything below the effective value is what gets
  // silently ignored -- and a round that has auto-extended has an effective deadline
  // well past its column. Checking the column would accept a write that changes
  // nothing and answer 200, which is exactly the "appearing to accept it" SPEC.md
  // tells this route not to do.
  if (!canExtendDeadline(schedule[effectiveFor(deadline)], instant)) {
    return conflict('not_later', 'A deadline can only ever be pushed later, never pulled in.')
  }

  try {
    await extendDeadline(getDb(), round.id, { deadline, to: instant })
  } catch (error) {
    if (error instanceof RoundError) return conflict('cannot_extend', error.message)
    throw error
  }

  return await reread(id, league.timeZone)
}

/** The schedule field that corresponds to each stored column. */
const effectiveFor = (deadline: ExtendableDeadline) =>
  ({
    submissionClosesAt: 'submissionCloses',
    votingOpensAt: 'votingOpens',
    votingClosesAt: 'votingCloses',
  })[deadline] as 'submissionCloses' | 'votingOpens' | 'votingCloses'

/** Answer with the round as it now derives, not as the caller imagined it would. */
async function reread(roundId: string, timeZone: string): Promise<Response> {
  const after = await resolveRound(roundId)
  if (!after.ok) return after.response

  return ok({
    round: serialiseRound(
      after.context.round,
      after.context.phase,
      after.context.schedule,
      timeZone,
      after.context.viewer,
    ),
  })
}
