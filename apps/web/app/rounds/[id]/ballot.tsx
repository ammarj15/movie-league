'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { reactionMaxLength, skipPenalty } from '@movie-league/core'
import { ApiError, send } from '@/lib/client/api'
import { ReactionField, reactionLength } from './reaction-field'
import type { LineupFilmView } from './lineup'

export interface BallotView {
  /** Submission ids, best first. Null until this member votes; never an empty array. */
  ranking: readonly string[] | null
  votersIn: number
  eligibleVoters: number
  /** Whether this member has a film in the round, which is what makes them a voter. */
  eligible: boolean
  cost: { eligibleFilms: number; ranked: number; skipped: number; penalty: number }
}

/**
 * The ballot: drag your films into order, see what the skips cost, submit once.
 *
 * SPEC.md § Vote. Three things about this component are rules rather than taste:
 *
 * - **the cost is on screen before the button**, not in a help page. A ballot cannot
 *   be revised, so it is the last thing a member sees before a decision they cannot
 *   take back -- DECISIONS.md calls that load-bearing, and it is why the submit is
 *   behind a confirmation that repeats the number.
 * - **ranking works by touch as well as by mouse.** The drag is on pointer events, not
 *   HTML5 drag-and-drop, which does not fire on touch at all; and every row also
 *   carries up/down buttons, which are what a keyboard and a screen reader use. The
 *   buttons are not a fallback for a broken drag -- they are the accessible control,
 *   and the drag is the quick one.
 * - **a film ranked but never watched prompts for the reaction inline**, SPEC.md
 *   § Vote step 2. It prompts; it does not block. The reaction is a separate write to
 *   the watch route and a member may submit a ballot without writing one.
 */
export function Ballot({
  roundId,
  films,
  ballot,
  open,
}: {
  roundId: string
  /** The revealed lineup, redacted. The member's own film is in it and is skipped here. */
  films: readonly LineupFilmView[]
  ballot: BallotView
  /** Whether a ballot may still be cast: the round is in `voting`. */
  open: boolean
}) {
  const router = useRouter()

  const rankable = films.filter((entry) => !entry.mine)
  const byId = new Map(rankable.map((entry) => [entry.submissionId, entry]))

  const [ranking, setRanking] = useState<string[]>([])
  /**
   * Films whose reaction prompt this member has waved away.
   *
   * The hint under that field is SPEC.md's own sentence and ends "if you haven't seen
   * it, leave this blank" -- but the only control was a button disabled while the box
   * was blank, so a member who followed the advice was left with the form sitting over
   * their skip cost for good. Session-only, deliberately: there is nothing to store,
   * because not writing a reaction is already the absence of a row.
   */
  const [waved, setWaved] = useState<readonly string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const unranked = rankable.filter((entry) => !ranking.includes(entry.submissionId))
  const skipped = unranked.length
  const penalty = skipped * skipPenalty

  // The first ranked film this member has not marked watched, if there is one. One at
  // a time, because a column of identical inputs is not a prompt, it is a form.
  const needsReaction = ranking
    .map((id) => byId.get(id))
    .find(
      (entry) =>
        entry !== undefined && entry.myReaction === null && !waved.includes(entry.submissionId),
    )

  const move = (from: number, to: number) => {
    if (to < 0 || to >= ranking.length || from === to) return
    setRanking((current) => {
      const next = [...current]
      const [moved] = next.splice(from, 1)
      if (moved !== undefined) next.splice(to, 0, moved)
      return next
    })
  }

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await send(`/api/rounds/${roundId}/ballot`, 'PUT', {
        ranking: ranking.map((submissionId, index) => ({ submissionId, rank: index + 1 })),
      })
      setConfirming(false)
      router.refresh()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not submit your ballot.')
      setConfirming(false)
    } finally {
      setBusy(false)
    }
  }

  // Already voted. There is no edit -- see DECISIONS.md -- so this is a record of
  // what was sent rather than a form showing it.
  if (ballot.ranking !== null) {
    return (
      <section className="border-ink/15 flex flex-col gap-3 rounded-xl border p-4">
        <Heading ballot={ballot} open={open} />
        <p className="text-sm opacity-70">
          Your ballot is in. A ballot is final once submitted, so this is how it stays.
        </p>
        <ol className="flex flex-col gap-1">
          {ballot.ranking.map((submissionId, index) => (
            <li key={submissionId} className="text-sm">
              <span className="opacity-60">{index + 1}. </span>
              {byId.get(submissionId)?.film.title ?? 'A film from this round'}
            </li>
          ))}
        </ol>
        <CostLine skipped={ballot.cost.skipped} penalty={ballot.cost.penalty} past />
      </section>
    )
  }

  // No film in the round, so no ballot. SPEC.md § Scoring: "No submission -- cannot
  // vote. Scores 0." The route answers 403, and rendering a ranking form that cannot
  // be submitted would be inviting somebody to do work for that refusal.
  if (!ballot.eligible) {
    return (
      <section className="border-ink/15 flex flex-col gap-2 rounded-xl border p-4">
        <Heading ballot={ballot} open={open} />
        <p className="text-sm opacity-70">
          You did not submit a film this round, so you cannot vote in it. The round scores you 0 and
          finishes without waiting for you.
        </p>
      </section>
    )
  }

  if (!open) {
    return (
      <section className="border-ink/15 flex flex-col gap-2 rounded-xl border p-4">
        <Heading ballot={ballot} open={open} />
        <p className="text-sm opacity-70">
          You did not vote in this round, so it scores you 0 — and your skips still gave every other
          film a point.
        </p>
      </section>
    )
  }

  return (
    <section className="border-ink/15 flex flex-col gap-4 rounded-xl border p-4">
      <Heading ballot={ballot} open={open} />

      <RankedList
        ranking={ranking}
        byId={byId}
        onMove={move}
        onRemove={(submissionId) =>
          setRanking((current) => current.filter((id) => id !== submissionId))
        }
      />

      {unranked.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            {ranking.length === 0 ? 'The films' : `Not ranked — ${skipped} skipped`}
          </h3>
          <ul className="flex flex-col gap-2">
            {unranked.map((entry) => (
              <li
                key={entry.submissionId}
                className="border-ink/15 flex items-center gap-2 rounded-lg border p-2"
              >
                {/* Wraps rather than truncating: see the ranked rows below. */}
                <span className="min-w-0 flex-1 text-sm">{entry.film.title}</span>
                <button
                  type="button"
                  onClick={() => setRanking((current) => [...current, entry.submissionId])}
                  className="border-ink/20 min-h-12 rounded-lg border px-4 text-sm font-medium"
                >
                  Rank it
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* SPEC.md § Vote step 2: a film ranked but never watched prompts inline. */}
      {needsReaction !== undefined && (
        <InlineReaction
          key={needsReaction.submissionId}
          roundId={roundId}
          entry={needsReaction}
          onWave={() => setWaved((current) => [...current, needsReaction.submissionId])}
        />
      )}

      <CostLine skipped={skipped} penalty={penalty} past={false} />

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {confirming ? (
        <div className="border-ink/20 flex flex-col gap-2 rounded-lg border p-3">
          <p className="text-sm">
            {ranking.length === rankable.length
              ? `Submit your ranking of all ${ranking.length} films?`
              : `Submit with ${skipped} film${skipped === 1 ? '' : 's'} skipped, costing you ${penalty} point${penalty === 1 ? '' : 's'}?`}
          </p>
          <p className="text-sm opacity-70">
            This is final. You cannot change a ballot once it is in.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void submit()}
              disabled={busy}
              className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
            >
              {busy ? 'Sending…' : 'Yes, submit it'}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={busy}
              className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
            >
              Keep working on it
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={ranking.length === 0}
          className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
        >
          {ranking.length === 0 ? 'Rank at least one film' : 'Submit ballot'}
        </button>
      )}
    </section>
  )
}

/**
 * The count, and -- only while it can still be true -- what it is counting towards.
 *
 * "The round finishes as soon as everyone has voted" is a promise about a round that
 * has not finished. Rendered unconditionally it told a member of a round that ran its
 * deadline out "1 of 3 ballots in, the round finishes as soon as everyone has voted"
 * about a round that had already finished without them.
 */
const Heading = ({ ballot, open }: { ballot: BallotView; open: boolean }) => (
  <div>
    <h2 className="text-base font-medium">Your ballot</h2>
    <p className="mt-1 text-sm opacity-70">
      {ballot.votersIn} of {ballot.eligibleVoters} ballots in
      {open ? '. The round finishes as soon as everyone has voted.' : ' when the round closed.'}
    </p>
  </div>
)

/**
 * What the skips cost, in the same arithmetic the round will actually apply.
 *
 * `skipPenalty` comes from config rather than a literal, so the sentence cannot say 2
 * while scoring charges something else.
 */
function CostLine({ skipped, penalty, past }: { skipped: number; penalty: number; past: boolean }) {
  if (skipped === 0) {
    return (
      <p className="text-sm">
        {past ? 'You ranked every film' : 'You are ranking every film'} — no skip penalty.
      </p>
    )
  }

  return (
    <p className="text-sm">
      {past ? 'You skipped' : 'Skipping'}{' '}
      <span className="font-medium">
        {skipped} film{skipped === 1 ? '' : 's'}
      </span>
      {past ? ', which took ' : ' takes '}
      <span className="font-medium">
        {penalty} point{penalty === 1 ? '' : 's'}
      </span>{' '}
      off your own film&rsquo;s score. Each skipped film still gets one point from you.
    </p>
  )
}

/**
 * The ranking itself, reorderable by dragging a row or by pressing its arrows.
 *
 * The drag is **pointer events**, which fire for touch, pen and mouse alike -- HTML5
 * drag-and-drop fires for none of them on a phone, which is where this app is used.
 * `touch-action: none` on the handle is what stops the browser treating the first
 * vertical pixel as a scroll and stealing the gesture.
 */
function RankedList({
  ranking,
  byId,
  onMove,
  onRemove,
}: {
  ranking: readonly string[]
  byId: Map<string, LineupFilmView>
  onMove: (from: number, to: number) => void
  onRemove: (submissionId: string) => void
}) {
  const rows = useRef<(HTMLLIElement | null)[]>([])
  /**
   * Which row is being dragged, in a ref as well as in state.
   *
   * The ref is what the move handler reads; the state only draws the highlight. A
   * handler that read the state would miss a gesture whose down, move and up all land
   * in one frame -- React has not re-rendered yet, so the closure still sees `null`
   * and the drag does nothing. That is not a hypothetical: it is a flick on a phone,
   * and it is how this was found.
   */
  const draggingRef = useRef<number | null>(null)
  const [dragging, setDragging] = useState<number | null>(null)

  const stopDragging = () => {
    draggingRef.current = null
    setDragging(null)
  }

  if (ranking.length === 0) {
    return (
      <p className="border-ink/15 rounded-lg border border-dashed p-4 text-sm opacity-70">
        Nothing ranked yet. Add films below, best first — anything you leave out is a skip.
      </p>
    )
  }

  /** The row the pointer is currently over, by its midpoint. */
  const rowUnder = (clientY: number): number | null => {
    for (let index = 0; index < ranking.length; index += 1) {
      const box = rows.current[index]?.getBoundingClientRect()
      if (box && clientY >= box.top && clientY <= box.bottom) return index
    }
    return null
  }

  return (
    <ol className="flex flex-col gap-2">
      {ranking.map((submissionId, index) => (
        <li
          key={submissionId}
          ref={(node) => {
            rows.current[index] = node
          }}
          className={`border-ink/15 flex flex-col gap-2 rounded-lg border p-2 ${
            dragging === index ? 'bg-ink/5' : ''
          }`}
        >
          {/*
            Two lines, not one, and this is what the 375px run cost. A single row has
            a handle, a number and three 40px controls in it, which leaves about 115px
            for the title on a 375px screen -- "Dr. Strangelove or: How I Learned to
            Stop Worrying and Love the Bomb" renders as "Dr. Stran...", and a ballot
            whose rows cannot be told apart is not a ballot. The controls get their own
            line and the title gets the width. Third bug of this shape in three
            milestones: copy that is in the DOM is not copy that is on the screen.
          */}
          <div className="flex items-center gap-2">
            <span
              // The drag handle. `aria-hidden` because the arrows beside it do the same
              // job for anybody not using a pointer, and announcing an undraggable
              // gripper to a screen reader is noise.
              aria-hidden
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId)
                draggingRef.current = index
                setDragging(index)
              }}
              onPointerMove={(event) => {
                const from = draggingRef.current
                if (from === null) return
                const over = rowUnder(event.clientY)
                if (over !== null && over !== from) {
                  onMove(from, over)
                  draggingRef.current = over
                  setDragging(over)
                }
              }}
              onPointerUp={stopDragging}
              onPointerCancel={stopDragging}
              className="flex min-h-12 w-8 shrink-0 cursor-grab touch-none items-center justify-center text-lg opacity-40"
            >
              ⠿
            </span>
            <span className="w-5 shrink-0 text-sm opacity-60">{index + 1}.</span>
            <span className="min-w-0 flex-1 text-sm">
              {byId.get(submissionId)?.film.title ?? 'A film from this round'}
            </span>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => onMove(index, index - 1)}
              disabled={index === 0}
              aria-label={`Move ${byId.get(submissionId)?.film.title ?? 'this film'} up`}
              className="border-ink/20 min-h-12 w-10 rounded-lg border text-base disabled:opacity-30"
            >
              ↑
            </button>
            <button
              type="button"
              onClick={() => onMove(index, index + 1)}
              disabled={index === ranking.length - 1}
              aria-label={`Move ${byId.get(submissionId)?.film.title ?? 'this film'} down`}
              className="border-ink/20 min-h-12 w-10 rounded-lg border text-base disabled:opacity-30"
            >
              ↓
            </button>
            <button
              type="button"
              onClick={() => onRemove(submissionId)}
              aria-label={`Skip ${byId.get(submissionId)?.film.title ?? 'this film'}`}
              className="border-ink/20 min-h-12 w-10 rounded-lg border text-base"
            >
              ×
            </button>
          </div>
        </li>
      ))}
    </ol>
  )
}

/**
 * "You have ranked this one but never said you watched it."
 *
 * A prompt, not a gate. SPEC.md § Edge cases: "Member ranks a film they never marked
 * watched | Allowed; prompts for the reaction inline." It writes through the same
 * watch route the lineup does, so there is one way to record a watch.
 */
function InlineReaction({
  roundId,
  entry,
  onWave,
}: {
  roundId: string
  entry: LineupFilmView
  /** "I have not seen it", which is what the hint tells them leaving it blank means. */
  onWave: () => void
}) {
  const router = useRouter()
  const [reaction, setReaction] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const written = reactionLength(reaction)

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await send(`/api/rounds/${roundId}/watches/${entry.submissionId}`, 'PUT', { reaction })
      router.refresh()
    } catch (caught) {
      setError(
        caught instanceof ApiError ? caught.message : 'Could not save what you said about this.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} className="border-ink/15 flex flex-col gap-2 rounded-lg border p-3">
      <p className="text-sm">
        You have ranked <span className="font-medium">{entry.film.title}</span> without marking it
        watched.
      </p>
      <ReactionField
        submissionId={entry.submissionId}
        value={reaction}
        onChange={setReaction}
        label="What did you make of it?"
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={busy || written === 0 || written > reactionMaxLength}
          className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
        >
          {busy ? 'Saving…' : 'Mark watched'}
        </button>
        <button
          type="button"
          onClick={onWave}
          disabled={busy}
          className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
        >
          Not seen it
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </form>
  )
}
