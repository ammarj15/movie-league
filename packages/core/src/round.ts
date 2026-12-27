/**
 * What phase a round is in, and when its deadlines actually fall.
 *
 * SPEC.md § "Phase is derived, not stored": a round's phase is a pure function of
 * `(prompt presence, stored deadlines, submissions ordered by created_at, now)`. There
 * is no scheduler in this file and there does not need to be one. That is the guarantee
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
   * extension rule needs to know *when* the third film landed, not merely that it has.
   */
  readonly submittedAt: readonly Date[]
}

export interface RoundSchedule {
  readonly submissionCloses: Date
  readonly votingOpens: Date
  readonly votingCloses: Date
  /** 30 local days past the original deadline. Caps the automatic extension only. */
  readonly backstop: Date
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

  // The index counts AUTOMATIC extensions, and only those that still matter. Once the
  // commissioner's own deadline is governing, the automatic ones have been overtaken
  // and reporting ten of them would have M9 mail the league about ten extensions that
  // never happened -- SPEC.md § Data model makes this the `occurrence` key for
  // `round_extended`, and a manual extension has its own kind, `deadline_extended`.
  const announced = derived.getTime() >= times.submissionClosesAt.getTime() ? extensionIndex : 0
  const votingOpens = latest(
    times.votingOpensAt,
    addLocalDays(submissionCloses, config.watchingDays, timeZone),
  )
  const votingCloses = latest(
    times.votingClosesAt,
    addLocalDays(votingOpens, config.votingDays, timeZone),
  )

  return { submissionCloses, votingOpens, votingCloses, backstop, extensionIndex: announced }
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

  if (now.getTime() < schedule.submissionCloses.getTime()) return 'submitting'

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
  if (now.getTime() < schedule.votingCloses.getTime()) return 'voting'
  return 'awaiting_finalisation'
}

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
