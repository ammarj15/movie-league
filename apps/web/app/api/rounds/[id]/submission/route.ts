import { canWithdrawSubmission, decideSubmission } from '@movie-league/core'
import {
  cacheFilm,
  getFilm,
  isConstraintViolation,
  listPlayedTmdbIds,
  listRoundSubmissions,
  putSubmission,
  withdrawSubmission,
} from '@movie-league/db'
import { getDb } from '@/lib/db'
import { badRequest, conflict, ok, readJsonBody, serviceUnavailable } from '@/lib/api/respond'
import { resolveRound, serialiseMySubmission, serialiseRound } from '@/lib/api/seasons'
import { factsOf, refusalResponse } from '@/lib/api/submissions'
import { getFilmDetail, TmdbError } from '@/lib/tmdb'

interface Context {
  params: Promise<{ id: string }>
}

/** The unique that catches two members picking the same film in the same instant. */
const duplicateFilmConstraint = 'submissions_one_film_per_round'

/**
 * Create or change my pick.
 *
 * PUT rather than POST because a member has exactly one submission per round and
 * changing it is the same request again -- SPEC.md § API outline: "create or change my
 * pick (returns overlap warnings)".
 *
 * The overlap is a **click-through**: the first call is refused with the warning and
 * writes nothing, and the same call with `acknowledgeOverlap` goes through. SPEC.md
 * calls it "click-through, not blocking", and refusing first is what makes the member
 * see it -- a 200 with warnings attached is a warning nobody reads.
 */
export async function PUT(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, league, userId, now } = resolved.context

  // Picks are editable until submissions CLOSE, which is the earlier of "everyone
  // submitted" and the deadline. Past that the lineup is out -- SPEC.md § Edge cases:
  // "A member wants to change their pick, but everyone else has submitted | Not
  // possible -- the lineup is already revealed."
  if (phase !== 'submitting') {
    return conflict('round_not_open', 'This round is not taking films.')
  }

  const body = await readJsonBody(request)
  if (!body) return badRequest('expected a JSON object')

  const tmdbId = body.tmdbId
  if (typeof tmdbId !== 'number' || !Number.isInteger(tmdbId) || tmdbId <= 0) {
    return badRequest('Send the TMDB id of the film you are picking.')
  }

  // The cache first: a film two members pick in the same round is fetched once, and a
  // film picked in an earlier season is never fetched again.
  let film = await getFilm(getDb(), tmdbId)
  if (!film) {
    let detail
    try {
      detail = await getFilmDetail(tmdbId)
    } catch (error) {
      // The same status the search route gives for the same failure. A client
      // branching on it should not have to know which route it called.
      if (error instanceof TmdbError) {
        return serviceUnavailable('TMDB is unavailable right now. Try again in a minute.')
      }
      throw error
    }
    if (!detail) return badRequest('TMDB has no film with that id.', 'unknown_film')
    film = await cacheFilm(getDb(), detail, now)
  }

  const lineup = await listRoundSubmissions(getDb(), round.id)
  const decision = decideSubmission({
    pick: factsOf(film),
    // My own pick is not something to warn me about, and it is not a duplicate of
    // itself -- changing from Heat to Heat has to be allowed to do nothing.
    others: lineup.filter((entry) => entry.userId !== userId).map((entry) => factsOf(entry.film)),
    playedTmdbIds: await listPlayedTmdbIds(getDb(), league.id, round.id),
    acknowledgedOverlap: body.acknowledgeOverlap === true,
  })

  if (!decision.allowed) {
    return refusalResponse(decision.refusal, factsOf(film), decision.overlaps)
  }

  let submission
  try {
    // `film.tmdbId`, not the id that was asked for. TMDB redirects a merged id to its
    // canonical record, which comes back under a DIFFERENT `id` -- so the row that was
    // just cached, and the row the rules were run against, is this one. Writing the
    // requested id instead would violate the foreign key and 500, on a film whose only
    // crime was having been merged.
    submission = await putSubmission(getDb(), {
      roundId: round.id,
      userId,
      tmdbId: film.tmdbId,
      now,
    })
  } catch (error) {
    // Two members picking the same film in the same instant. The rule above already
    // refuses it politely; this is the database winning the race, and the answer the
    // loser gets has to be the same sentence.
    if (isConstraintViolation(error, duplicateFilmConstraint)) {
      return refusalResponse('duplicate_in_round', factsOf(film), decision.overlaps)
    }
    throw error
  }

  // Re-derived, not assumed. If this was the last member's film the round is in
  // `watching` by the time we answer, and the client needs to hear that from the same
  // response rather than from a refresh.
  const after = await resolveRound(id)
  if (!after.ok) return after.response

  return ok({
    submission: serialiseMySubmission({ ...submission, film }),
    overlaps: decision.overlaps,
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
 * Take my pick back out.
 *
 * SPEC.md § Edge cases: "Member submits, then withdraws | Allowed only while the round
 * has fewer than 3 submissions. Then treated as no submission: cannot vote, scores 0."
 * The count includes the withdrawer's own film, because a round of exactly three is the
 * smallest one that can run and dropping it to two would strand everybody else.
 */
export async function DELETE(_request: Request, context: Context): Promise<Response> {
  const { id } = await context.params

  const resolved = await resolveRound(id)
  if (!resolved.ok) return resolved.response

  const { round, phase, league, userId, viewer } = resolved.context

  if (phase !== 'submitting') {
    return conflict('round_not_open', 'This round is not taking films.')
  }

  if (viewer.mySubmission === null) {
    return conflict('no_submission', 'You have not picked a film for this round.')
  }

  if (!canWithdrawSubmission(viewer.submissionCount)) {
    return conflict(
      'round_full',
      'This round already has three films, so picks can no longer be withdrawn.',
    )
  }

  // Checked again inside a row lock. The check above exists for the message; this is
  // what stops a third film landing between the two and a withdrawal dropping a round
  // that has already revealed its lineup back below three.
  const outcome = await withdrawSubmission(getDb(), round.id, userId)
  if (outcome === 'round_full') {
    return conflict(
      'round_full',
      'This round already has three films, so picks can no longer be withdrawn.',
    )
  }
  if (outcome === 'no_submission') {
    return conflict('no_submission', 'You have not picked a film for this round.')
  }

  const after = await resolveRound(id)
  if (!after.ok) return after.response

  return ok({
    withdrawn: true,
    round: serialiseRound(
      after.context.round,
      after.context.phase,
      after.context.schedule,
      league.timeZone,
      after.context.viewer,
    ),
  })
}
