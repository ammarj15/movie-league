/**
 * What the league is owed in its inbox right now.
 *
 * SPEC.md § Notifications is a table of triggers; this file is that table as a pure
 * function. There is no scheduler here and there does not need to be one, which is the
 * same property `roundPhase` has and buys the same guarantee from the other end: a tick
 * that runs late sends the mail late, and never sends *different* mail.
 *
 * **Nothing here is a decision about the league.** It reads the phase and the schedule
 * the rest of this package already derives and reports which of SPEC's rows are true at
 * this instant, for whom. The tick then performs: claim the row, send the message.
 * CLAUDE.md's line -- "the scheduler only persists what is already derivable" -- is why
 * the deciding has to live somewhere a test can reach without a database or a clock.
 *
 * Note what is **not** here: the subject lines and the bodies. Those are product copy,
 * they carry a site URL, and they belong to `apps/web`. What this file returns is who
 * is owed what, keyed so that a retry cannot send it twice.
 */

import {
  backstopDays,
  deadlineWarningHours,
  extensionIncrementDays,
  minSubmissionsPerRound,
  votingDays,
  watchingDays,
} from './config'
import { effectiveDeadlines, roundPhase, type RoundState, type RoundTimingConfig } from './round'
import { toWallTime } from './time'

/**
 * Every kind SPEC.md § Notifications lists.
 *
 * `round_cancelled` covers the expired round as well as the cancelled one: SPEC's table
 * gives them a single row, and a round can only ever be one of the two, so a single
 * kind keeps the dedup key honest -- a round that expired and was then swept up by a
 * season ending early must not produce two notices of the same fact.
 */
export const notificationKinds = [
  'round_cancelled',
  'round_opened',
  'submission_48h',
  'round_extended',
  'deadline_extended',
  'lineup_revealed',
  'voting_opened',
  'voting_48h',
  'prompt_needed',
  'results_published',
  'season_ended',
] as const

export type NotificationKind = (typeof notificationKinds)[number]

/**
 * Polymorphic, because `season_ended` is season-level and has no round to key on.
 * SPEC.md § Data model.
 */
export type NotificationSubjectType = 'round' | 'season'

export interface DueNotification {
  readonly kind: NotificationKind
  readonly subjectType: NotificationSubjectType
  readonly subjectId: string
  /**
   * What makes a legitimate repeat a distinct row rather than a duplicate.
   *
   * Empty for the once-only kinds. The repeating ones derive it from the thing that
   * changed -- the extension index, the new deadline, the league-local date -- so that
   * a second extension produces a second email while a re-run of the same one does not.
   */
  readonly occurrence: string
  /** Never empty: a notification nobody receives is a row claimed against no send. */
  readonly recipients: readonly string[]
}

/** The three deadlines a commissioner can push out by hand, as the occurrence names them. */
export type ExtendedDeadline = 'submissionCloses' | 'votingOpens' | 'votingCloses'

export interface RoundNotificationFacts {
  readonly roundId: string
  /** The same inputs `roundPhase` takes, so the phase cannot be passed in out of step. */
  readonly state: RoundState
  /** Members with a submission in this round. The eligible voters, and nobody else. */
  readonly submitterIds: readonly string[]
  /** Eligible voters who have a ballot in. */
  readonly voterIds: readonly string[]
}

export interface LeagueNotificationFacts {
  readonly commissionerId: string
  /** Everyone the league emails. A departed member is not on it. */
  readonly activeMemberIds: readonly string[]
  /** The round the league is on, after the tick's materialisations. */
  readonly current: RoundNotificationFacts | null
  /**
   * The season's latest finalised round, if it has one.
   *
   * Keyed on the finalised round rather than on a finalisation the tick performed,
   * because M8 made finalisation lazy: the common case is that a page load finalises
   * the round and the tick never sees it happen. A kind that fired on "the tick
   * finalised something" would never fire at all for a league that is keeping up.
   */
  readonly latestFinalisedRoundId: string | null
  /** The league's latest ended season, if it has one. Same reasoning. */
  readonly endedSeasonId: string | null
  /**
   * The league's latest round that something was materialised to **replace**:
   * cancelled by the commissioner, or expired.
   *
   * Keyed on the replacement rather than on a transition anybody witnessed, because
   * expiry is pure clock and stores nothing -- the replacement is the only durable
   * record that the round ended. And read at the **league** level rather than off the
   * current round, which is where M9's pre-review found it: `endSeasonEarly` leaves no
   * running season, so a commissioner who cancels a round and ends the season two
   * minutes later used to take the notice with them. The same loss mode, in the same
   * week, as the one that cost `results_published` -- see DECISIONS.md.
   *
   * A round cancelled **as a consequence of** the season ending has no replacement and
   * is deliberately not announced: `season_ended` is that league's notice, and a round
   * nobody was playing does not need its own. See DECISIONS.md.
   */
  readonly latestReplacedRoundId: string | null
}

/** The round timings, plus the one value only this file reads. */
export interface NotificationConfig extends RoundTimingConfig {
  readonly deadlineWarningHours: number
}

const settings: NotificationConfig = {
  minSubmissionsPerRound,
  watchingDays,
  votingDays,
  extensionIncrementDays,
  backstopDays,
  deadlineWarningHours,
}

/**
 * Whether `now` has reached the warning window in front of `deadline`.
 *
 * Inclusive at the near end, exclusive at the deadline itself: at the exact instant the
 * window opens the warning is due, and once the deadline has passed there is nothing
 * left to warn about. In fixed hours rather than local days -- see `deadlineWarningHours`.
 */
const withinWarning = (now: Date, deadline: Date, hours: number): boolean => {
  const opens = deadline.getTime() - hours * 3_600_000
  return now.getTime() >= opens && now.getTime() < deadline.getTime()
}

/** `2027-03-04`, in the league's own calendar. The daily nag's occurrence key. */
const localDate = (instant: Date, timeZone: string): string => {
  const wall = toWallTime(instant, timeZone)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${wall.year}-${pad(wall.month)}-${pad(wall.day)}`
}

/**
 * Everything the league is owed at this instant.
 *
 * The order is fixed -- it is `notificationKinds`' order, which is the order a league
 * experiences them in -- so that a tick's output, its logs and its tests read the same
 * way every run.
 *
 * The phase and the schedule are derived **here**, from the state, rather than taken as
 * arguments the caller already computed. They are cheap and pure, and deriving them
 * once is one fewer way for a caller to hand this function a phase that disagrees with
 * the timestamps underneath it.
 */
export function dueNotifications(
  facts: LeagueNotificationFacts,
  now: Date,
  config: NotificationConfig = settings,
): DueNotification[] {
  const everyone = facts.activeMemberIds
  const due: DueNotification[] = []

  /** Drops anything nobody would receive, which keeps claim and send in step. */
  const add = (
    kind: NotificationKind,
    subjectType: NotificationSubjectType,
    subjectId: string,
    occurrence: string,
    recipients: readonly string[],
  ): void => {
    if (recipients.length > 0) due.push({ kind, subjectType, subjectId, occurrence, recipients })
  }

  const round = (kind: NotificationKind, id: string, occurrence: string, to: readonly string[]) =>
    add(kind, 'round', id, occurrence, to)

  // Keyed on durable state rather than on the current round, so that a season ending
  // cannot carry the notice off with it.
  if (facts.latestReplacedRoundId !== null) {
    round('round_cancelled', facts.latestReplacedRoundId, '', everyone)
  }

  if (facts.current) {
    const { roundId, state, submitterIds, voterIds } = facts.current
    const phase = roundPhase(state, now, config)
    const schedule = effectiveDeadlines(state, now, config)
    const { times, timeZone } = state

    if (phase === 'submitting') {
      round('round_opened', roundId, '', everyone)

      const missing = everyone.filter((member) => !submitterIds.includes(member))
      if (withinWarning(now, schedule.submissionCloses, config.deadlineWarningHours)) {
        round('submission_48h', roundId, schedule.submissionCloses.toISOString(), missing)
      }

      // The DERIVED index, never `rounds.extension_count`: that column records what has
      // been announced and under-counts every tick that did not run, so keying on it
      // would re-announce extension 1 for ever.
      if (schedule.extensionIndex > 0) {
        round('round_extended', roundId, String(schedule.extensionIndex), everyone)
      }
    }

    // A deadline strictly above its automatic value was put there by a human -- see
    // `RoundSchedule.autoSubmissionCloses`. League-wide visibility is the only check on
    // that power, and the derived extension index never moves for a manual extension,
    // so without this kind the commissioner's own extensions would be silent.
    //
    // Only while a deadline is live. A `scheduled` round has all five timestamps
    // rebased the moment its prompt is written, so a deadline on one is a placeholder
    // rather than a decision; a terminal round's deadlines are over. Announcing either
    // would be announcing a date nobody is waiting for.
    if (phase === 'submitting' || phase === 'watching' || phase === 'voting') {
      for (const [name, stored, auto] of [
        ['submissionCloses', times.submissionClosesAt, schedule.autoSubmissionCloses],
        ['votingOpens', times.votingOpensAt, schedule.autoVotingOpens],
        ['votingCloses', times.votingClosesAt, schedule.autoVotingCloses],
      ] as const satisfies readonly (readonly [ExtendedDeadline, Date, Date])[]) {
        if (stored.getTime() > auto.getTime()) {
          round('deadline_extended', roundId, `${name}:${stored.toISOString()}`, everyone)
        }
      }
    }

    if (phase === 'watching') round('lineup_revealed', roundId, '', everyone)

    if (phase === 'voting') {
      round('voting_opened', roundId, '', everyone)

      // Eligible voters only: a member with no submission in this round cannot vote,
      // and must not be nagged to.
      const silent = submitterIds.filter((voter) => !voterIds.includes(voter))
      if (withinWarning(now, schedule.votingCloses, config.deadlineWarningHours)) {
        round('voting_48h', roundId, schedule.votingCloses.toISOString(), silent)
      }
    }

    // SPEC.md § Edge cases: "Season stalls in `scheduled`; commissioner emailed daily
    // until a prompt is set." Daily, in the LEAGUE's calendar -- a tick every five
    // minutes must produce one row a day, not 288 of them.
    if (phase === 'scheduled' && state.prompt === null) {
      round('prompt_needed', roundId, localDate(now, timeZone), [facts.commissionerId])
    }
  }

  if (facts.latestFinalisedRoundId !== null) {
    round('results_published', facts.latestFinalisedRoundId, '', everyone)
  }

  if (facts.endedSeasonId !== null) {
    add('season_ended', 'season', facts.endedSeasonId, '', everyone)
  }

  return due
}
