import { canRecordWatch, validateReaction, type RoundPhase } from '@movie-league/core'
import { putWatch } from '@movie-league/db'
import { getDb } from '@/lib/db'
import {
  badRequest,
  badRequestFrom,
  conflict,
  forbidden,
  notFound,
  ok,
  readJsonBody,
  stringField,
} from '@/lib/api/respond'
import { resolveRound, serialiseRound } from '@/lib/api/seasons'
import { filmInLineup } from '@/lib/api/watching'

interface Context {
  params: Promise<{ id: string; sid: string }>
}

/**
 * Why a round will not take a reaction, for each phase that will not.
 *
 * Every phase is named. An `else` here told somebody looking at a cancelled round that
 * "voting has closed", which is true of no cancelled round -- none of them ever
 * reached voting. A round that never got there has a different thing to say than one
 * that has been and gone.
 */
const notWatchable = (phase: RoundPhase): string => {
  switch (phase) {
    case 'scheduled':
    case 'submitting':
      return 'The lineup for this round is not out yet.'
    case 'awaiting_finalisation':
    case 'finalised':
      return 'Voting has closed, so reactions can no longer be changed.'
    case 'cancelled':
      return 'This round was cancelled, so there is nothing to watch.'
    case 'expired':
      return 'This round never found three films, so there is nothing to watch.'
    case 'watching':
    case 'voting':
      // Unreachable: `canRecordWatch` is true for both, and this is only called when
      // it is false. Named anyway, so adding a phase fails the typecheck here.
      return 'This round is taking reactions.'
  }
}

/**
 * Mark a film watched, with the one line SPEC.md § Watch step 3 requires.
 *
 * PUT rather than POST, and the same PUT edits it: a member has at most one reaction
 * per film, and changing it is this request again. "Editable until voting closes" is
 * `canRecordWatch`, which is true in `watching` and `voting` and false the moment the
 * voting deadline passes -- a reaction edited after the last ballot is in would rewrite
 * what results night says about a vote that can never be changed.
 *
 * There is deliberately no DELETE. SPEC.md § API outline lists this route alone, and a
 * blank reaction is a 400 rather than a quiet un-watch: clearing the box would
 * otherwise undo a watch without ever saying so. "Leave this blank" in the placeholder
 * means never create the row, which is what not pressing the button already does.
 */
export async function PUT(request: Request, context: Context): Promise<Response> {
  const { id, sid } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, league, userId, viewer, now } = resolved.context

  if (!canRecordWatch(phase)) {
    return conflict('round_not_watchable', notWatchable(phase))
  }

  // `viewer.lineup` is a real array for every phase `canRecordWatch` admits, and it is
  // the redacted one -- so this check is against the films a member may actually see.
  // `?? []` covers the two states that cannot occur here rather than asserting they
  // cannot: a round that reached `watching` always has a lineup to find `sid` in, and
  // if that ever stopped being true the answer should be "no such film", not a throw.
  const entry = filmInLineup(viewer.lineup ?? [], sid)

  // The same answer as a round that does not exist. A member who guesses a submission
  // id from another round learns nothing about whether it is real, which matters more
  // here than elsewhere: submission ids are what the hidden lineup is keyed by.
  if (!entry) return notFound()

  // Nobody reacts to their own pick. SPEC.md does not say so in as many words, but
  // `votes` already carries `CHECK voter_id <> submission.user_id` for the same
  // reason -- a member cannot rank their own film either -- and a reaction to your own
  // film would appear on results night as you talking to yourself. It is also the one
  // watch that could never mean "I have seen this": you chose it.
  if (entry.mine) {
    return forbidden('You picked this film, so there is nothing to mark watched.')
  }

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const written = stringField(body, 'reaction')
  if (written === null) {
    return badRequest('Send the one line you want to leave about this film.')
  }

  let reaction
  try {
    reaction = validateReaction(written)
  } catch (error) {
    // A blank one lands here, with the sentence core writes: leaving it blank means
    // no watch at all, which is how a member says they have not seen the film.
    return badRequestFrom(error)
  }

  await putWatch(getDb(), { roundId: round.id, userId, submissionId: sid, reaction, now })

  // Re-read rather than patched locally, exactly as the submission route does: the
  // lineup the client renders next has to come from the same builder that redacts it.
  const after = await resolveRound(id)
  if (!after.ok) return after.response

  return ok({
    round: serialiseRound(
      after.context.round,
      after.context.phase,
      after.context.schedule,
      league.timeZone,
      after.context.viewer,
    ),
  })
}
