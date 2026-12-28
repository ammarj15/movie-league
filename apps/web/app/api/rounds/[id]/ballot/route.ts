import {
  canSubmitBallot,
  validateBallot,
  type BallotRefusal,
  type RoundPhase,
} from '@movie-league/core'
import { castBallot, VoteError } from '@movie-league/db'
import { getDb } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, ok, readJsonBody } from '@/lib/api/respond'
import { resolveRound, serialiseRound } from '@/lib/api/seasons'
import { ballotTargets, parseRanking } from '@/lib/api/voting'

interface Context {
  params: Promise<{ id: string }>
}

/**
 * Why a round will not take a ballot, for each phase that will not.
 *
 * Every phase is named, as the watch route's version is and for the same reason: an
 * `else` there once told somebody looking at a cancelled round that "voting has
 * closed", which is true of no cancelled round.
 */
const notVotable = (phase: RoundPhase): string => {
  switch (phase) {
    case 'scheduled':
    case 'submitting':
      return 'The lineup for this round is not out yet.'
    case 'watching':
      return 'Voting has not opened yet. There is still time to watch.'
    case 'awaiting_finalisation':
      return 'Voting has closed. The results are being counted.'
    case 'finalised':
      return 'This round is done, and its results are published.'
    case 'cancelled':
      return 'This round was cancelled, so there is nothing to vote on.'
    case 'expired':
      return 'This round never found three films, so there is nothing to vote on.'
    case 'voting':
      // Unreachable: `canSubmitBallot` is true here, and this is only called when it
      // is false. Named anyway, so adding a phase fails the typecheck here.
      return 'This round is taking ballots.'
  }
}

/**
 * Submit my ranking. **Final** -- a second call is rejected, not an update.
 *
 * SPEC.md § API outline says so in those words, and DECISIONS.md says why it has to
 * be: while ballots stay editable, "everyone has voted" has no answer, and a
 * half-finished ranking saved by an autosave is indistinguishable from a considered
 * one. Ending a round on that would publish results somebody was still working on.
 *
 * PUT rather than POST because the ballot is a named thing a member has at most one of.
 * It is the one PUT in this app that is not idempotent-by-overwrite, which is exactly
 * the property being bought.
 *
 * The body is `{ ranking: [{ submissionId, rank }] }` -- explicit places rather than
 * array order. SPEC.md § Edge cases requires a ballot of {1, 3} to be *rejected at the
 * API*, and a bare list of ids cannot express one, so the rule would be unreachable and
 * untestable. The ranks are what the ballot means; the array order is not read.
 */
export async function PUT(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, league, userId, viewer } = resolved.context

  // Asked before the body is read: a round that is not voting has nothing to say about
  // the shape of a ballot, and the phase is the answer whatever was sent.
  if (!canSubmitBallot(phase)) {
    return conflict('round_not_voting', notVotable(phase))
  }

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const ranked = parseRanking(body.ranking)
  if (ranked === null) {
    return badRequest('Send your ranking as a list of {submissionId, rank}.')
  }

  const decision = validateBallot({
    voterId: userId,
    ranked,
    // `user_id` per submission, read server-side and never serialised. This is the
    // mapping SPEC.md § Visibility rule 2 hides; what leaves this function is a
    // refusal code.
    submissions: await ballotTargets(getDb(), round.id),
    // The round the caller was just handed says whether their ballot is in. The write
    // below re-checks it behind a row lock, which is what actually guarantees it --
    // this is for the message.
    alreadyVoted: viewer.ballot?.ranking != null,
    phase,
  })

  if (!decision.allowed) return refuse(decision.refusal)

  try {
    await castBallot(getDb(), { roundId: round.id, voterId: userId, ranking: decision.ranking })
  } catch (error) {
    // The lock lost a race with the caller's own second request. Same answer as the
    // check above, because from the member's side it is the same fact.
    if (error instanceof VoteError) return conflict('ballot_already_cast', error.message)
    throw error
  }

  // Re-read rather than patched locally, exactly as the watch and submission routes
  // do. It matters more here: if that was the last ballot the round has just left
  // `voting`, and the response a member sees should be the round as it now derives
  // rather than the one they were voting in a moment ago.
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

/**
 * The status each refusal answers with.
 *
 * Three different kinds of thing, and they get three different codes. A malformed
 * ballot is 400 -- the client can fix it and send again. "You already voted" and
 * "voting is closed" are 409: the request was fine and the league's state refuses it.
 * "That is not your film to rank" is 403, and a film that is not in this round is
 * **404**, the same answer the watch route gives, because a submission id is what the
 * hidden lineup is keyed by and a 400 would confirm the id was at least real.
 */
function refuse(refusal: BallotRefusal): Response {
  switch (refusal) {
    case 'not_voting':
      // Unreachable: `canSubmitBallot` is asked above against the same phase value,
      // and nothing between them re-derives it. Named because the refusal exists and
      // a core that grew a new reason to return it should fail the typecheck here
      // rather than fall through to a 500.
      return conflict('round_not_voting', 'Voting is not open on this round.')
    case 'already_voted':
      return conflict(
        'ballot_already_cast',
        'Your ballot is already in, and a ballot is final once submitted.',
      )
    case 'no_submission':
      return forbidden('You did not submit a film this round, so you cannot vote in it.')
    case 'own_film':
      return forbidden('You cannot rank your own film.')
    case 'not_in_round':
      return notFound()
    case 'ranked_nothing':
      return badRequest(
        'A ballot has to rank at least one film. Leaving every film unranked is the same as not voting, and costs you the same.',
        'ranked_nothing',
      )
    case 'duplicate_film':
      return badRequest('One film cannot be in two places.', 'duplicate_film')
    case 'duplicate_rank':
      return badRequest('Two films cannot share a place.', 'duplicate_rank')
    case 'ranks_not_contiguous':
      return badRequest('Places have to run 1, 2, 3 with no gaps.', 'ranks_not_contiguous')
  }
}
