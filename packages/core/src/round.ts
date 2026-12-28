/**
 * What phase a round is in, and when its deadlines actually fall.
 *
 * SPEC.md § "Phase is derived, not stored": a round's phase is a pure function of
 * `(prompt presence, stored deadlines, submissions ordered by created_at, ballots,
 * active roster size, now)`. There is no scheduler in this file and there does not need
 * to be one. That is the guarantee
 * the whole design exists to buy -- *a missed or delayed scheduler run never changes any
 * member's score, deadline or phase; it delays email, nothing else.*
 *
 * `rounds.status` holds only the two states that are **not** derivable, because they
 * record a human decision or a completed write rather than the passage of time.
 */

import {
  backstopDays,
  extensionIncrementDays,
  minSubmissionsPerRound,
  votingDays,
  watchingDays,
} from './config'
import { addLocalDays, earliest, latest } from './time'

/** The two non-derivable states, plus the normal one. Mirrors the `rounds.status` column. */
export type RoundStatus = 'active' | 'cancelled' | 'finalised'

export type RoundPhase =
  | 'scheduled'
  | 'submitting'
  | 'watching'
  | 'voting'
  | 'awaiting_finalisation'
  | 'finalised'
  | 'cancelled'
  | 'expired'

/**
 * The five stored timestamps.
 *
 * `opensAt` is an **input**: the phase function reads it as given. The other three are a
 * **floor** -- every effective deadline is `max(stored, derived)`, so a stored value can
 * only ever push a deadline later. That is how a commissioner's manual extension
 * survives the cascade, and why a lagging tick can never shorten anyone's window.
 *
 * A floor has to be a real floor, which is what `planRound` writes: the two voting
 * timestamps are created at the earliest instant they could ever fall, not at the
 * instant the duration template predicts. Written as the prediction instead, they would
 * sit above the chain of any round that closed early and silently cancel SPEC.md
 * § "A phase ends when its work is done" -- the template is not a decision anybody
 * made, and only a decision should be able to hold a deadline open.
 */
export interface RoundTimes {
  readonly opensAt: Date
  readonly submissionClosesAt: Date
  readonly votingOpensAt: Date
  readonly votingClosesAt: Date
  /** Anchors the backstop. Rebased, with the rest, whenever a prompt is set. */
  readonly originalSubmissionDeadline: Date
}

export interface RoundState {
  readonly status: RoundStatus
  /** Null until the commissioner writes one. A round with no prompt cannot open. */
  readonly prompt: string | null
  /** The league's IANA zone: durations are added in its calendar, not in fixed hours. */
  readonly timeZone: string
  readonly times: RoundTimes
  /**
   * When each submission arrived, ascending. **Timestamps, not a count** -- the
   * extension rule needs to know *when* the third film landed, not merely that it has,
   * and the early close needs to know when the *last* one did.
   */
  readonly submittedAt: readonly Date[]
  /**
   * How many members the round is waiting for: `league_members` with status 'active'.
   *
   * An input to the phase because a phase can end early -- SPEC.md § "A phase ends when
   * its work is done". It is a row the database already holds, so the function stays
   * pure and nothing here is a scheduler's decision. The roster is locked for the
   * duration of a season, so this cannot move under a live round.
   */
  readonly activeMembers: number
  /**
   * How many eligible voters have a ballot in: distinct `votes.voter_id` for this
   * round.
   *
   * The other half of the early close, and a **count** rather than timestamps on
   * purpose. The submission close needs to know *when* the last film arrived, because
   * the whole 21-day watching chain is measured from it; nothing downstream of voting
   * is measured from the last ballot, and `votes` carries no timestamp for one. What
   * finalisation records is `round_results.finalised_at`, which is the moment of the
   * write rather than of the ballot.
   *
   * An eligible voter is a member with a submission in this round, so the target is
   * `submittedAt.length` and not `activeMembers` -- a member who never submitted
   * cannot vote and the round must not wait for them.
   */
  readonly ballotsCast: number
}

export interface RoundSchedule {
  /**
   * The submission **deadline**: `max(stored, auto-extended)`. Only ever moves later.
   * This is the backstop, not the moment submissions actually stopped being taken.
   */
  readonly submissionCloses: Date
  /**
   * When every active member had submitted, if they all have and they did it before
   * the deadline. Null otherwise. SPEC.md § "A phase ends when its work is done".
   */
  readonly closedEarlyAt: Date | null
  /**
   * When `submitting` actually ended: `min(submissionCloses, closedEarlyAt)`.
   *
   * **The one min() in a document full of max().** A *deadline* still only ever moves
   * later; what ends early is the *phase*, because its condition is met. The whole
   * downstream chain is measured from here, so watching keeps its full window and the
   * round simply finishes sooner.
   */
  readonly submissionsClosedAt: Date
  readonly votingOpens: Date
  readonly votingCloses: Date
  /** 30 local days past the original deadline. Caps the automatic extension only. */
  readonly backstop: Date
  /**
   * The same three deadlines **before** `max()` with the stored column: where the rules
   * alone put them, with no human's hand in it.
   *
   * They exist so that a manual extension can be *detected* rather than recorded.
   * SPEC.md § Data model forbids anything from persisting into `voting_opens_at` or
   * `voting_closes_at` except a commissioner's extension, and the tick persists into
   * `submission_closes_at` only the value the automatic rule already derived -- so a
   * stored deadline strictly above its automatic value can only have been put there by
   * a human. M9's `deadline_extended` is that comparison and nothing else: no flag, no
   * log, no column.
   *
   * Note the two voting values are derived from the **effective** submission close, not
   * the automatic one. An extension to submissions cascades, and the cascaded voting
   * deadline is not itself a decision anybody made about voting.
   */
  readonly autoSubmissionCloses: Date
  readonly autoVotingOpens: Date
  readonly autoVotingCloses: Date
  /**
   * How many increments the automatic extension has applied, 0 if none.
   *
   * Derived, so it is the same whether or not a tick ran -- which is why M9 keys the
   * `round_extended` notification on it rather than on `rounds.extension_count`, a
   * column that records what has been *announced* and under-counts a missed tick.
   */
  readonly extensionIndex: number
}

export interface RoundTimingConfig {
  readonly minSubmissionsPerRound: number
  readonly watchingDays: number
  readonly votingDays: number
  readonly extensionIncrementDays: number
  readonly backstopDays: number
}

const timing: RoundTimingConfig = {
  minSubmissionsPerRound,
  watchingDays,
  votingDays,
  extensionIncrementDays,
  backstopDays,
}

/**
 * When the round's deadlines really fall, given who has submitted and what time it is.
 *
 * The automatic extension, from SPEC.md § "Auto-extension is derived, and must be
 * monotone". Let `t` be the moment the round became viable -- when the third film
 * arrived, or now if it still has fewer than three:
 *
 *     derived = t <= original ? original
 *               : min(backstop, the first original + k increments that exceeds t)
 *
 * Keying on **the moment the round became viable** rather than on "are there fewer than
 * three films right now" is what makes it monotone. The naive version snaps the deadline
 * back into the past the instant the third film arrives, jumping the round straight to
 * `watching` and robbing members 4 and 5 of a window they would have had if the tick had
 * run. Deriving from the third submission's timestamp gives the same answer either way.
 *
 * **The increments are stepped, not divided.** SPEC.md writes the same rule as
 * `floor((t − original) / increment) + 1`, which is arithmetic on absolute milliseconds;
 * these increments are league-local calendar days, and the two disagree by an hour
 * either side of a DST boundary. Stepping `k = 1, 2, …` asks the calendar each time and
 * cannot drift. The loop is bounded by the backstop, so it runs at most
 * `backstopDays / increment` times -- ten, at the shipped values.
 */
export function effectiveDeadlines(
  state: RoundState,
  now: Date,
  config: RoundTimingConfig = timing,
): RoundSchedule {
  const { timeZone, times } = state
  const original = times.originalSubmissionDeadline
  const backstop = addLocalDays(original, config.backstopDays, timeZone)

  const viableAt = state.submittedAt[config.minSubmissionsPerRound - 1] ?? now

  const maxExtensions = Math.ceil(config.backstopDays / config.extensionIncrementDays)
  let extensionIndex = 0
  let derived = original

  // `t <= original` means the round filled before its deadline: no extension at all.
  // Otherwise step increments until one clears `t`. An increment landing exactly on
  // `t` is not enough -- the round was not yet viable at the instant it closed -- which
  // is also what SPEC.md's `floor((t - original) / increment) + 1` gives.
  if (viableAt.getTime() > original.getTime()) {
    while (
      derived.getTime() <= viableAt.getTime() &&
      derived.getTime() < backstop.getTime() &&
      extensionIndex < maxExtensions
    ) {
      extensionIndex += 1
      derived = earliest(
        addLocalDays(original, extensionIndex * config.extensionIncrementDays, timeZone),
        backstop,
      )
    }
  }

  // max() at every link. The cascade guarantees an extension can never *shrink* a
  // downstream window; the stored column still lets the commissioner push a deadline
  // later by hand. A round in `watching` or `voting` can never be cancelled, so that is
  // the only tool available for a stuck one -- recomputing the chain purely from the
  // template would silently discard it.
  const submissionCloses = latest(times.submissionClosesAt, derived)

  // Everyone in, and in before the deadline. `submittedAt` holds one entry per member
  // -- a submission is unique per (round, member) -- so the Nth is the moment the last
  // of N active members picked.
  //
  // The three-film minimum is checked as well as the roster, deliberately. A league
  // cannot start a season with two members and cannot lose one mid-season, so the two
  // conditions agree; if they ever stopped agreeing, "everybody has submitted" must
  // not become a way to run the two-film round the minimum exists to prevent.
  const everyoneIn =
    state.activeMembers >= config.minSubmissionsPerRound &&
    state.submittedAt.length >= state.activeMembers
      ? state.submittedAt[state.activeMembers - 1]
      : undefined
  const closedEarlyAt =
    everyoneIn !== undefined && everyoneIn.getTime() < submissionCloses.getTime()
      ? everyoneIn
      : null
  const submissionsClosedAt = closedEarlyAt ?? submissionCloses

  // The index counts AUTOMATIC extensions, and only those that still matter. Once the
  // commissioner's own deadline is governing, the automatic ones have been overtaken
  // and reporting ten of them would have M9 mail the league about ten extensions that
  // never happened -- SPEC.md § Data model makes this the `occurrence` key for
  // `round_extended`, and a manual extension has its own kind, `deadline_extended`.
  const announced = derived.getTime() >= times.submissionClosesAt.getTime() ? extensionIndex : 0
  // Measured from when submissions ACTUALLY closed, not from the deadline. That is
  // what "the whole chain moves in with it" means: a league of five who all submit on
  // the first evening starts watching that evening and finishes the round sooner,
  // with nobody's 21 days shortened to pay for it.
  //
  // The stored columns are still a floor, and they still hold: `planRound` writes them
  // at the earliest instant they could ever fall -- 21 and 25 local days past
  // `opens_at`, which is what they would be if every member submitted the moment the
  // round opened -- so the only thing that can put one ABOVE the cascade is a
  // commissioner extending it by hand. A floor that was the *template* instead would
  // sit above every early close and silently cancel this entire rule.
  const autoVotingOpens = addLocalDays(submissionsClosedAt, config.watchingDays, timeZone)
  const votingOpens = latest(times.votingOpensAt, autoVotingOpens)
  const autoVotingCloses = addLocalDays(votingOpens, config.votingDays, timeZone)
  const votingCloses = latest(times.votingClosesAt, autoVotingCloses)

  return {
    submissionCloses,
    closedEarlyAt,
    submissionsClosedAt,
    votingOpens,
    votingCloses,
    backstop,
    extensionIndex: announced,
    autoSubmissionCloses: derived,
    autoVotingOpens,
    autoVotingCloses,
  }
}

/**
 * The phase, in the order the checks have to happen.
 *
 * The stored statuses come first because they are terminal and outrank the clock. The
 * prompt comes next: SPEC.md § Data model is explicit that a round with a null prompt
 * cannot open, and the season stalls in `scheduled` until the commissioner sets one, so
 * its timestamps -- which will be rebased the moment the prompt arrives -- must not be
 * allowed to speak.
 */
export function roundPhase(
  state: RoundState,
  now: Date,
  config: RoundTimingConfig = timing,
): RoundPhase {
  if (state.status === 'finalised') return 'finalised'
  if (state.status === 'cancelled') return 'cancelled'
  if (state.prompt === null) return 'scheduled'
  if (now.getTime() < state.times.opensAt.getTime()) return 'scheduled'

  const schedule = effectiveDeadlines(state, now, config)

  // "**Never reached** 3 films", not "has fewer than 3 right now". The distinction only
  // bites after the backstop: three films arriving late would otherwise un-expire a
  // round that is terminal, walking it forward into `watching` and reviving a round a
  // replacement has already been materialised against.
  //
  // The test is whether the third film landed by the effective close. The derived close
  // is always strictly after the third submission EXCEPT when the backstop capped it --
  // which is exactly the case this has to catch.
  const third = state.submittedAt[config.minSubmissionsPerRound - 1]
  const viable = third !== undefined && third.getTime() <= schedule.submissionCloses.getTime()

  // The ACTUAL close, which is the deadline unless every active member got there
  // first. A round only ever leaves `submitting` earlier for this reason, never later.
  if (now.getTime() < schedule.submissionsClosedAt.getTime()) return 'submitting'

  // Past the effective close with fewer than three films, the round is over: the
  // extension has run out of road at the backstop, or the commissioner's own later
  // deadline has passed. Either way nobody is watching anything.
  //
  // SPEC.md phrases this as `now > max(backstop, submission_closes_at)`. The comparison
  // has to be `>=`, as it is here: at exactly that instant the strict version falls
  // through to `watching`, which is a round of two films -- the degenerate case the
  // three-submission minimum exists to prevent. SPEC.md is amended to match.
  if (!viable) return 'expired'

  if (now.getTime() < schedule.votingOpens.getTime()) return 'watching'
  if (now.getTime() >= schedule.votingCloses.getTime()) return 'awaiting_finalisation'

  // The other early close, and the reason it is asked HERE rather than above the
  // `votingOpens` comparison: a ballot cannot be cast before voting opens -- the route
  // refuses it and `canSubmitBallot` is the predicate -- but a derivation that asked
  // first would let one bad row skip the entire watching window, and nothing
  // downstream would notice. The phase may only ever end `voting` early.
  return everyBallotIsIn(state, config) ? 'awaiting_finalisation' : 'voting'
}

/**
 * Whether every eligible voter has balloted, which is what `voting` is waiting for.
 *
 * SPEC.md § "A phase ends when its work is done". Eligible voters are the members with
 * a submission in this round, so the comparison is against `submittedAt.length`.
 *
 * The three-film minimum is checked as well, for the same reason the submission close
 * checks it: `ballotsCast >= submittedAt.length` is trivially true at zero of zero, and
 * "everybody has voted" must never become the thing that walks an unfilled round
 * forward. A round below the minimum extends to the backstop and then expires.
 *
 * It is monotone, like the rest of the file: a ballot is final when submitted, so the
 * count only ever rises, and the roster is locked for the season.
 */
export const everyBallotIsIn = (state: RoundState, config: RoundTimingConfig = timing): boolean =>
  state.submittedAt.length >= config.minSubmissionsPerRound &&
  state.ballotsCast >= state.submittedAt.length

/**
 * Whether the commissioner may cancel this round outright.
 *
 * Only while it is still `submitting`. SPEC.md § Short rounds: "A round that has reached
 * `watching` can never be cancelled or expire" -- films have been submitted and people
 * are watching them, and destroying the round would throw away work members have already
 * done. A stuck `watching` or `voting` round is handled by extending its deadline.
 *
 * A `scheduled` or `expired` round can also end up `cancelled`, but only as a
 * consequence of ending the season early, never from this button.
 */
export const canCancelRound = (phase: RoundPhase): boolean => phase === 'submitting'

export type EndSeasonVerdict = 'allowed' | 'finalise_first' | 'rejected'

/**
 * Whether the commissioner may end the season now, given the current round's phase.
 * SPEC.md § Season lifecycle states this as a table; this is that table.
 */
export function canEndSeasonEarly(phase: RoundPhase): EndSeasonVerdict {
  switch (phase) {
    // The round can be neither cancelled nor finalised, so there is no coherent
    // standing to publish. Wait, or extend and let it finish.
    case 'watching':
    case 'voting':
      return 'rejected'
    // Voting has closed; there is a real result to include, so it counts normally.
    case 'awaiting_finalisation':
      return 'finalise_first'
    // The round is discarded, or there is nothing live to discard.
    case 'scheduled':
    case 'submitting':
    case 'expired':
    case 'finalised':
    case 'cancelled':
      return 'allowed'
  }
}

/**
 * Whether a commissioner's proposed deadline is one the league will accept.
 *
 * Strictly later, always. The derivation takes `max(stored, derived)`, so an earlier
 * value would be silently ignored -- which looks to the commissioner like it worked.
 * SPEC.md: "The API rejects it rather than appearing to accept it." An unchanged
 * deadline is rejected for the same reason: nothing would happen, and saying so is
 * better than a confirmation that means nothing.
 */
export const canExtendDeadline = (stored: Date, proposed: Date): boolean =>
  proposed.getTime() > stored.getTime()
