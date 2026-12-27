import { canExtendDeadline, validateLeagueName } from '@movie-league/core'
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

  const { round, phase, schedule, league } = resolved.context
  return ok({ round: serialiseRound(round, phase, schedule, league.timeZone) })
}

const deadlines: Record<string, ExtendableDeadline> = {
  submissionClosesAt: 'submissionClosesAt',
  votingOpensAt: 'votingOpensAt',
  votingClosesAt: 'votingClosesAt',
}

/**
 * The commissioner writing a prompt, or pushing a deadline later.
 *
 * Two separate powers in one route because SPEC.md § API outline puts them there:
 * "commissioner: prompt (pre-open only) / deadlines".
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, actorIsCommissioner, league } = resolved.context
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
      validated = validateLeagueName(prompt)
    } catch (error) {
      return badRequestFrom(error)
    }

    // Setting the prompt rebases all five timestamps from this moment, so a round
    // stalled for a week does not open with a week burnt off its window.
    await setPrompt(getDb(), round.id, { prompt: validated, now: now() })
    return await reread(id, league.timeZone)
  }

  const deadlineName = stringField(body, 'deadline')
  const to = stringField(body, 'to')
  if (deadlineName === null || to === null) {
    return badRequest('Send either a prompt, or a deadline and the instant to move it to.')
  }

  const deadline = deadlines[deadlineName]
  if (!deadline) return badRequest('That is not a deadline this round has.')

  const instant = new Date(to)
  if (Number.isNaN(instant.getTime())) return badRequest('That is not a date.')

  // Checked here as well as in the query layer so the refusal is a 409 with a sentence
  // rather than a 500 from a thrown RoundError.
  if (!canExtendDeadline(round[deadline], instant)) {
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
    ),
  })
}
