/**
 * What every season and round route needs before it can decide anything, and how a
 * round reaches a client.
 *
 * As with `roster.ts`, no rule lives here. `canCancelRound`, `canExtendDeadline` and
 * the phase derivation are all in `@movie-league/core`; this resolves the facts they
 * take and turns rows into JSON.
 */

import {
  effectiveDeadlines,
  isDueForFinalisation,
  latest,
  lineupIsVisible,
  roundPhase,
  type RoundPhase,
  type RoundSchedule,
} from '@movie-league/core'
import {
  countActiveMembers,
  countBallotedVoters,
  finaliseRound,
  getLeagueForMember,
  getMySubmission,
  getRoundWithLeague,
  getSubmissionTimes,
  resolveCurrentRound,
  type CurrentRound,
  type Db,
  type LeagueDetail,
  type RoundRow,
  type SeasonRow,
  type SubmissionWithFilm,
} from '@movie-league/db'
import { serialiseFilm } from '@/lib/api/films'
import { buildLineup, type LineupFilm } from '@/lib/api/watching'
import { buildBallotFacts, type BallotFacts } from '@/lib/api/voting'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import { isUuid, notFound, unauthorized } from '@/lib/api/respond'
import { getSessionUserId } from '@/lib/auth'

/**
 * What one viewer may be told about a round beyond the round itself.
 *
 * `mySubmission` is the caller's own pick and nobody else's. The counts name nobody,
 * which is the whole test: anything that could identify a submitter stays out until the
 * round finalises.
 */
export interface RoundViewerFacts {
  readonly submissionCount: number
  readonly activeMembers: number
  readonly mySubmission: SubmissionWithFilm | null
  /**
   * The revealed lineup, `null` while there is nothing to reveal, and `undefined` when
   * this projection does not carry one at all.
   *
   * The three states are distinct on purpose. `null` is a redaction a client can
   * render around -- "the lineup is not out yet" -- and `undefined` drops the key from
   * the response entirely, which is how the league page's round summary says "ask the
   * round for this". Sending `null` for both would have a client reading
   * `GET /api/leagues/:id` believe a finalised round's lineup was being withheld.
   *
   * Built by `buildLineup`, which is the only thing that may build it: the phase gates
   * for SPEC.md § Visibility rules 2 and 3 live there, and a second construction of
   * this shape would be a second copy of them.
   */
  readonly lineup: readonly LineupFilm[] | null | undefined
  /**
   * The caller's own ballot and how far voting has got, on the same three-state
   * convention as `lineup`: `null` is "no ballot to speak of yet", and `undefined`
   * drops the key for a projection that does not carry one.
   *
   * It is absent from the league page's round summary for the same reason the lineup
   * is -- the panel links to the round, which is where voting happens -- rather than
   * because any of it is sensitive. Nothing in it names another member.
   */
  readonly ballot: BallotFacts | null | undefined
}

/**
 * The caller's own submission.
 *
 * `userId` is deliberately absent even here, where it would be the caller's own and
 * therefore harmless. A serialiser that carries it is one copy-paste away from being
 * reused for the lineup in M6, and SPEC.md § Visibility rule 2 is a security property.
 */
export const serialiseMySubmission = (submission: SubmissionWithFilm) => ({
  tmdbId: submission.tmdbId,
  film: serialiseFilm(submission.film),
  createdAt: submission.createdAt.toISOString(),
  updatedAt: submission.updatedAt.toISOString(),
})

/**
 * A round, as a member may see it at this phase.
 *
 * Note what is **not** here: anything about who submitted what, until the round has
 * finalised. SPEC.md § Visibility rule 2 makes submitter identity a security property
 * rather than a UX one, and `buildLineup` is where that gate lives -- `lineup` arrives
 * from it already redacted, and nothing in this function may add to it.
 */
export const serialiseRound = (
  round: RoundRow,
  phase: RoundPhase,
  schedule: RoundSchedule,
  timeZone: string,
  viewer: RoundViewerFacts,
) => ({
  id: round.id,
  index: round.index,
  prompt: round.prompt,
  phase,
  timeZone,
  opensAt: round.opensAt.toISOString(),
  // The EFFECTIVE deadlines, not the stored columns. A client rendering the columns
  // would show a date that has already passed on any round that extended -- exactly
  // the scheduler lag SPEC.md promises no member ever sees.
  submissionClosesAt: schedule.submissionCloses.toISOString(),
  votingOpensAt: schedule.votingOpens.toISOString(),
  votingClosesAt: schedule.votingCloses.toISOString(),
  extensionIndex: schedule.extensionIndex,
  /**
   * When an unfilled round gives up. The LATER of the backstop and the effective
   * close, not the raw backstop: a commissioner who deliberately extended past day 30
   * defers expiry, and showing the raw backstop would print a date already in the past
   * beside a round that is still happily open.
   */
  expiresAt: latest(schedule.backstop, schedule.submissionCloses).toISOString(),
  /**
   * When `submitting` actually ended, which is the deadline unless every active member
   * got there first. Null while the round is still taking films.
   */
  submissionsClosedAt:
    schedule.closedEarlyAt === null ? null : schedule.closedEarlyAt.toISOString(),
  submissionCount: viewer.submissionCount,
  activeMembers: viewer.activeMembers,
  mySubmission: viewer.mySubmission === null ? null : serialiseMySubmission(viewer.mySubmission),
  // Spread rather than assigned, so `undefined` omits the key instead of serialising
  // to the same `null` that means "redacted".
  ...(viewer.lineup === undefined ? {} : { lineup: viewer.lineup }),
  ...(viewer.ballot === undefined ? {} : { ballot: viewer.ballot }),
})

/**
 * The league's current round, for the league page's panel.
 *
 * No lineup at all -- the key is absent rather than null. The panel is a summary and
 * links to the round, which is where the films are, and not building one keeps the
 * league page off queries it would not render. `undefined` says "not in this
 * projection"; `null` would say "withheld", which is a different thing and is what a
 * finalised round's absent lineup would otherwise look like.
 */
export const serialiseCurrentRound = (
  current: CurrentRound,
  mySubmission: SubmissionWithFilm | null,
) =>
  serialiseRound(current.round, current.phase, current.schedule, current.timeZone, {
    submissionCount: current.submissionCount,
    activeMembers: current.activeMembers,
    mySubmission,
    lineup: undefined,
    ballot: undefined,
  })

export const serialiseSeason = (season: SeasonRow) => ({
  id: season.id,
  number: season.number,
  plannedRounds: season.plannedRounds,
  dropLowest: season.dropLowest,
  status: season.status,
  startedAt: season.startedAt.toISOString(),
  /**
   * The prompts for rounds that have not been written yet.
   *
   * Visible to every member, not just the commissioner, and that is deliberate: a
   * prompt is the question for a round nobody has submitted to, so knowing January's
   * in December reveals nothing about anybody's film. SPEC.md § Visibility hides
   * *submissions* and *who submitted them*; the questions were never the secret, and
   * round 1's prompt has been on the league page since M4. Members seeing what is
   * coming is most of the point -- it is how somebody plans what to watch.
   */
  plannedPrompts: season.plannedPrompts,
})

export interface SeasonContext {
  readonly userId: string
  readonly league: LeagueDetail
  readonly actorIsCommissioner: boolean
  readonly current: CurrentRound | null
  /** The caller's own pick in the current round, if there is one and they made one. */
  readonly mySubmission: SubmissionWithFilm | null
}

export type ResolvedSeason =
  | { readonly ok: true; readonly context: SeasonContext }
  | { readonly ok: false; readonly response: Response }

/**
 * The caller, the league they are asking about, and the round it is on.
 *
 * Membership first, and a non-member gets `notFound` -- SPEC.md § Visibility rule 1,
 * the same single answer every route in the app gives.
 */
export async function resolveSeason(leagueId: string): Promise<ResolvedSeason> {
  // One instant for the whole resolution. Two calls to `now()` can straddle a deadline,
  // and then the phase and the schedule in the same response disagree.
  const instant = now()
  const userId = await getSessionUserId()
  if (!userId) return { ok: false, response: unauthorized() }
  if (!isUuid(leagueId)) return { ok: false, response: notFound() }

  const league = await getLeagueForMember(getDb(), leagueId, userId)
  if (!league) return { ok: false, response: notFound() }

  const current = await resolveCurrentRound(getDb(), league.id, instant)

  return {
    ok: true,
    context: {
      userId,
      league,
      actorIsCommissioner: league.myRole === 'commissioner',
      current,
      mySubmission: current ? await getMySubmission(getDb(), current.round.id, userId) : null,
    },
  }
}

export interface RoundContext {
  readonly userId: string
  readonly league: LeagueDetail
  readonly actorIsCommissioner: boolean
  readonly round: RoundRow
  readonly phase: RoundPhase
  readonly schedule: RoundSchedule
  readonly viewer: RoundViewerFacts
  /** One instant for the whole resolution, so a re-derivation cannot straddle a deadline. */
  readonly now: Date
}

export type ResolvedRound =
  | { readonly ok: true; readonly context: RoundContext }
  | { readonly ok: false; readonly response: Response }

/**
 * One round, derived, for a caller who is a member of its league. Null for everyone
 * else -- including when the round does not exist, which is the same answer.
 *
 * Separate from `resolveRound` below so the round PAGE and `GET /api/rounds/:id` read
 * through the same function rather than each deriving a phase for itself. DECISIONS.md
 * § "Pages read through the query layer" is why the page does not simply call the API;
 * this is what stops the two drifting apart anyway.
 */
export async function readRoundForMember(
  roundId: string,
  userId: string,
  instant: Date,
  /**
   * Internal. One retry after a finalisation, which has changed the round's status
   * under the derivation. A second is impossible: `isDueForFinalisation` is false for
   * `finalised`, and the write and the re-read are the same request.
   */
  attempt = 0,
): Promise<Omit<RoundContext, 'userId'> | null> {
  if (!isUuid(roundId)) return null

  const db: Db = getDb()
  const found = await getRoundWithLeague(db, roundId)
  if (!found) return null

  const league = await getLeagueForMember(db, found.leagueId, userId)
  if (!league) return null

  const submittedAt = await getSubmissionTimes(db, found.round.id)
  const activeMembers = await countActiveMembers(db, found.leagueId)
  // The other early close: `voting` ends the moment every eligible voter has balloted.
  // Read here rather than inside the phase function because the phase stays pure -- it
  // is handed the rows, it does not go looking for them.
  const ballotsCast = await countBallotedVoters(db, found.round.id)
  const state = {
    status: found.round.status,
    prompt: found.round.prompt,
    timeZone: league.timeZone,
    times: found.round,
    submittedAt,
    activeMembers,
    ballotsCast,
  }

  // Derived once and reused. The lineup's visibility is a function of the phase, so
  // deriving it a second time for `buildLineup` would be two answers to one question
  // with a deadline potentially in between them.
  const phase = roundPhase(state, instant)

  // SPEC.md § "Finalisation is lazy and idempotent": the scheduler tick or the first
  // request that needs results, whichever comes first. A request for the round whose
  // voting has closed is that request -- this is the page somebody opens to see who
  // won. `finaliseRound` re-derives the phase behind its own row lock, so a round that
  // stopped being due between these two lines is simply left alone, and the read below
  // sees whatever is actually true.
  if (isDueForFinalisation(phase) && attempt === 0) {
    await finaliseRound(db, found.round.id, instant)
    return readRoundForMember(roundId, userId, instant, 1)
  }

  // Read once: it is the caller's own pick, and whether they have one is also what
  // makes them an eligible voter.
  const mySubmission = await getMySubmission(db, found.round.id, userId)

  return {
    league,
    actorIsCommissioner: league.myRole === 'commissioner',
    round: found.round,
    phase,
    schedule: effectiveDeadlines(state, instant),
    viewer: {
      submissionCount: submittedAt.length,
      activeMembers,
      mySubmission,
      lineup: await buildLineup(db, found.round.id, phase, userId),
      // Keyed on the same predicate the lineup is, and deliberately not on
      // `canSubmitBallot`: a member looking at a finished round should still see what
      // they ranked, and one in `watching` should see how many films they will have to
      // place. Both are facts about themselves.
      ballot: await buildBallotFacts(
        db,
        found.round.id,
        userId,
        submittedAt.length,
        mySubmission !== null,
        lineupIsVisible(phase),
      ),
    },
    now: instant,
  }
}

/**
 * The same, from a round id rather than a league id.
 *
 * The league is reached *through* the round, so a non-member asking about a round gets
 * `notFound` before anything about it is read -- and a round id belonging to another
 * league cannot be used to act on this one.
 *
 * This derives the phase of **that** round rather than the league's current one. They
 * are usually the same round; they are not when a commissioner is looking back at a
 * finalised one, and a route that assumed otherwise would authorise an action against
 * the wrong phase.
 */
export async function resolveRound(roundId: string): Promise<ResolvedRound> {
  const instant = now()
  const userId = await getSessionUserId()
  if (!userId) return { ok: false, response: unauthorized() }

  const context = await readRoundForMember(roundId, userId, instant)
  if (!context) return { ok: false, response: notFound() }

  return { ok: true, context: { ...context, userId } }
}
