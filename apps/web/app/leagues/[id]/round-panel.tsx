'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import {
  addLocalDays,
  canEndSeasonEarly,
  deadlineHourLocal,
  isAtDeadlineHour,
  type RoundPhase,
} from '@movie-league/core'
import { patch, post } from '@/lib/client/api'

export interface RoundView {
  readonly id: string
  readonly index: number
  readonly prompt: string | null
  readonly phase: string
  readonly timeZone: string
  readonly submissionClosesAt: string
  readonly votingOpensAt: string
  readonly votingClosesAt: string
  readonly expiresAt: string
  readonly extensionIndex: number
  readonly submissionCount: number
  readonly activeMembers: number
  readonly hasMySubmission: boolean
}

/**
 * What a member sees about the round their league is on.
 *
 * Every date is rendered in the **viewer's** zone, not the league's. SPEC.md § Durations:
 * deadlines are *generated* at 20:00 in the league's time zone and *displayed* to each
 * member in their own, so a member in Berlin reads 02:00 and is not misled into thinking
 * they have another evening. The league's zone is named alongside, so the difference is
 * legible rather than confusing.
 */
export function RoundPanel({
  round,
  seasonId,
  plannedRounds,
  viewerIsCommissioner,
  suggestedPrompt,
}: {
  round: RoundView
  seasonId: string
  plannedRounds: number
  viewerIsCommissioner: boolean
  /**
   * SPEC.md § Edge cases: "Replacement round after a cancellation | Needs its own
   * prompt. The cancelled round's prompt is offered as a prefilled default." Offered,
   * not copied -- `cancelRound` deliberately leaves the column null so the round
   * cannot open until a human has looked at it.
   */
  suggestedPrompt: string | null
}) {
  const router = useRouter()
  const [prompt, setPrompt] = useState(suggestedPrompt ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : fallback)
    } finally {
      setBusy(false)
    }
  }

  const cancel = () =>
    window.confirm('Cancel this round? A replacement is added to the end of the season.') &&
    run(() => post(`/api/rounds/${round.id}/cancel`), 'Could not cancel the round.')

  const extend = () => {
    const deadline = deadlineFor(round.phase)
    if (!deadline) return
    // Seven LEAGUE-LOCAL days, not 7 x 24 hours. SPEC.md § Durations applies to every
    // duration in the app, extensions included: fixed hours across a DST boundary land
    // the new deadline at 19:00 or 21:00 local, and because the cascade then derives
    // the rest of the chain from it, the whole round inherits the wrong hour.
    //
    // A week is the obvious unit for a stuck round, and fixing it here keeps the
    // commissioner off a date picker on a phone. The API accepts any later instant.
    const to = addLocalDays(new Date(round[deadline.field]), 7, round.timeZone)
    return run(
      () => patch(`/api/rounds/${round.id}`, { deadline: deadline.field, to: to.toISOString() }),
      'Could not extend the deadline.',
    )
  }

  const writePrompt = (event: React.FormEvent) => {
    event.preventDefault()
    if (prompt.trim().length === 0) return
    return run(() => patch(`/api/rounds/${round.id}`, { prompt }), 'Could not write the prompt.')
  }

  const addRound = () =>
    run(() => post(`/api/seasons/${seasonId}/rounds`, {}), 'Could not add a round.')

  /**
   * SPEC.md § Season lifecycle: ending a season early is allowed while the round is
   * `scheduled`, `submitting` or `expired` -- that round is discarded -- and refused
   * while it is `watching` or `voting`. The button is hidden rather than disabled in
   * the two cases the API refuses: a control that cannot work is the lie M1 and M4
   * both shipped, and the line below says what to do instead.
   */
  const endSeason = () =>
    window.confirm(
      'End the season now? Standings are published from the rounds that finished, and any round still open is discarded.',
    ) && run(() => post(`/api/seasons/${seasonId}/end`, {}), 'Could not end the season.')

  // Asked of core rather than restated here. CLAUDE.md: "no league logic in route
  // handlers or components" -- and `canEndSeasonEarly` is exhaustive over `RoundPhase`
  // while a hand-written pair of comparisons is one new phase away from being wrong.
  const canEndSeason = canEndSeasonEarly(round.phase as RoundPhase) !== 'rejected'

  const deadline = deadlineFor(round.phase)

  return (
    <section className="border-ink/15 flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base font-medium">
          Round {round.index}
          <span className="opacity-50"> of {plannedRounds}</span>
        </h2>
        <span className="text-xs tracking-wide uppercase opacity-60">
          {phaseLabel(round.phase)}
        </span>
      </div>

      {round.prompt ? (
        <p className="text-lg">{round.prompt}</p>
      ) : (
        <p className="text-lg opacity-60">No prompt yet.</p>
      )}

      {deadline && (
        <p className="text-sm opacity-70">
          {deadline.label} {formatLocal(round[deadline.field])}
          <span className="opacity-60"> · {zoneNote(round[deadline.field], round.timeZone)}</span>
        </p>
      )}

      {round.phase === 'submitting' && (
        <>
          <p className="text-sm opacity-70">
            {round.submissionCount} of {round.activeMembers} films in
            {round.hasMySubmission ? ', yours among them.' : ', and yours is not one of them.'}
          </p>
          <Link
            href={`/rounds/${round.id}`}
            className="border-ink/20 flex min-h-12 items-center justify-center rounded-lg border px-4 text-base font-medium"
          >
            {round.hasMySubmission ? 'Change your film' : 'Pick your film'}
          </Link>
        </>
      )}

      {round.phase !== 'submitting' && round.phase !== 'scheduled' && (
        <Link href={`/rounds/${round.id}`} className="text-sm underline underline-offset-4">
          Open the round
        </Link>
      )}

      {round.extensionIndex > 0 && round.phase === 'submitting' && (
        <p className="text-sm opacity-70">
          Extended {round.extensionIndex === 1 ? 'once' : `${round.extensionIndex} times`}, waiting
          for three films. Expires {formatLocal(round.expiresAt)} if it never fills.
        </p>
      )}

      {round.phase === 'expired' && (
        <p className="text-sm opacity-70">
          This round never found three films. A replacement has been added to the end of the season.
        </p>
      )}

      {/* The round view's chat thread is v2 -- SPEC.md § Out of scope. */}
      <p className="text-xs opacity-40">Round chat is coming in v2.</p>

      {viewerIsCommissioner && (
        <div className="flex flex-col gap-2">
          {round.prompt === null && (
            <form onSubmit={writePrompt} className="flex flex-col gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-sm opacity-70">Prompt for this round</span>
                <input
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder="best film set in one room"
                  className="border-ink/20 min-h-12 rounded-lg border px-3 text-base"
                />
              </label>
              <button
                type="submit"
                disabled={busy || prompt.trim().length === 0}
                className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
              >
                {busy ? 'Working…' : 'Open the round'}
              </button>
            </form>
          )}

          <div className="flex flex-wrap gap-2">
            {deadline && (
              <button
                type="button"
                onClick={extend}
                disabled={busy}
                className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
              >
                Give it another week
              </button>
            )}

            {round.phase === 'submitting' && (
              <button
                type="button"
                onClick={cancel}
                disabled={busy}
                className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
              >
                Cancel round
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={addRound}
            disabled={busy}
            className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
          >
            Add a round to the season
          </button>

          {canEndSeason ? (
            <button
              type="button"
              onClick={endSeason}
              disabled={busy}
              className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
            >
              End the season now
            </button>
          ) : (
            <p className="text-xs opacity-60">
              A season cannot be ended while a round is being watched or voted on. Wait for it to
              finish, or give it another week.
            </p>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </section>
  )
}

/**
 * The league's zone, and the deadline hour -- but only when the deadline is really at
 * it.
 *
 * Deadlines generated from the duration template all land at 20:00 league-local, and
 * saying so is what makes a time in the reader's own zone legible. A round that closed
 * EARLY measures its chain from the moment the last member submitted, so voting opens
 * at 19:36 or whenever that was, and the note becomes a lie. The live run for M5 found
 * "Voting opens Sun, Jan 17, 7:36 PM · set 20:00 America/New York" on screen.
 */
const zoneNote = (iso: string, timeZone: string): string => {
  const named = timeZone.replace(/_/gu, ' ')
  return isAtDeadlineHour(new Date(iso), timeZone, deadlineHourLocal)
    ? `set ${String(deadlineHourLocal).padStart(2, '0')}:00 ${named}`
    : named
}

/** Which deadline is the live one, and how to describe it, for each phase. */
function deadlineFor(
  phase: string,
): { field: 'submissionClosesAt' | 'votingOpensAt' | 'votingClosesAt'; label: string } | null {
  if (phase === 'submitting') return { field: 'submissionClosesAt', label: 'Films in by' }
  if (phase === 'watching') return { field: 'votingOpensAt', label: 'Voting opens' }
  if (phase === 'voting') return { field: 'votingClosesAt', label: 'Ballots in by' }
  return null
}

const phaseLabel = (phase: string): string =>
  ({
    scheduled: 'Not open yet',
    submitting: 'Submitting',
    watching: 'Watching',
    voting: 'Voting',
    awaiting_finalisation: 'Counting up',
    finalised: 'Done',
    cancelled: 'Cancelled',
    expired: 'Expired',
  })[phase] ?? phase

/**
 * In the viewer's own zone and locale. `undefined` as the locale is deliberate: it
 * means "whatever this browser is set to", which is the whole point.
 */
const formatLocal = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
