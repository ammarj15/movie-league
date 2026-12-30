'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { promptMaxLength } from '@movie-league/core'
import { patch } from '@/lib/client/api'

/**
 * The rest of the season, as questions.
 *
 * Everyone sees the list; only the commissioner can change it. A prompt is the question
 * for a round nobody has submitted to, so it is not one of the things SPEC.md
 * § Visibility hides -- those are the films and whose they are. Showing it is most of
 * the point: a member reading "best film about a long drive" three weeks early is a
 * member who has time to find one.
 *
 * **These are not rounds.** Rounds materialise one at a time, so there is no row to put
 * round 5's prompt on until round 4 finalises; what this edits is a queue on the season,
 * and each entry is taken as the round it belongs to is written. The round a league is
 * actually on has its own prompt and its own editor in `RoundPanel` -- which refuses
 * once the round has opened, because by then people have answered the question.
 */
export function RoundsAhead({
  seasonId,
  nextRoundIndex,
  prompts,
  viewerIsCommissioner,
}: {
  seasonId: string
  /** The index the next unwritten round will get, so the list can be numbered. */
  nextRoundIndex: number
  prompts: readonly string[]
  viewerIsCommissioner: boolean
}) {
  const router = useRouter()
  const [draft, setDraft] = useState<string[]>([...prompts])
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  // A trailing blank to type into, so adding a round needs no "add" button. It is
  // dropped on the way out -- both this component and the route trim trailing blanks.
  const fields = [...draft, '']

  const unchanged = draft.length === prompts.length && draft.every((one, at) => one === prompts[at])

  const lastWorded = draft.reduce((last, one, at) => (one.trim().length > 0 ? at : last), -1)
  const gap = draft.slice(0, lastWorded).some((one) => one.trim().length === 0)

  const change = (index: number, value: string) => {
    setSaved(false)
    // Built from the updater's argument, not from `fields` in the closure. `fields` is
    // this render's value, and two changes batched into one render would make the
    // second overwrite the first -- the classic lost update. `was` is always current.
    setDraft((was) => {
      const next = [...was, '']
      next[index] = value
      // Trailing blanks never live in state: they are the empty field at the bottom,
      // and keeping them would send "round 7 is blank" for every field never touched.
      let end = next.length
      while (end > 0 && (next[end - 1] ?? '').trim().length === 0) end -= 1
      return next.slice(0, end)
    })
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (gap || busy) return

    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      // `expectedPrompts` is the queue this component was RENDERED with, not the
      // draft. Finalisation is lazy and fires on any member's page load, so the head
      // can be taken while this form sits open -- and the route refuses the write
      // rather than letting a stale page put a played prompt back at the front.
      await patch(`/api/seasons/${seasonId}`, {
        plannedPrompts: draft,
        expectedPrompts: prompts,
      })
      setSaved(true)
      router.refresh()
    } catch (caught) {
      // The 409 from a lost compare-and-swap carries its own wording -- "The rounds
      // ahead changed. Reload and try again." -- which is the one message here that
      // tells the member to do something rather than just that it failed.
      setError(caught instanceof Error ? caught.message : 'Could not save the rounds ahead.')
    } finally {
      setBusy(false)
    }
  }

  if (!viewerIsCommissioner) {
    if (prompts.length === 0) return null

    return (
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-medium">Rounds ahead</h2>
        <ol className="flex flex-col gap-2">
          {prompts.map((one, index) => (
            <li
              key={index}
              className="border-ink/15 flex items-baseline gap-3 rounded-lg border px-4 py-3"
            >
              <span className="text-sm tabular-nums opacity-60">
                Round {nextRoundIndex + index}
              </span>
              <span className="text-base">{one}</span>
            </li>
          ))}
        </ol>
      </section>
    )
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <h2 className="text-base font-medium">Rounds ahead</h2>
      <p className="text-sm opacity-70">
        Questions for rounds that have not started yet. Leave one blank and you will be asked for it
        when the round comes round.
      </p>

      {fields.map((one, index) => (
        <label key={index} className="flex flex-col gap-1">
          <span className="text-sm opacity-70">Round {nextRoundIndex + index}</span>
          <input
            value={one}
            onChange={(event) => change(index, event.target.value)}
            placeholder={index === fields.length - 1 ? 'add another' : ''}
            maxLength={promptMaxLength}
            className="border-ink/20 bg-paper min-h-12 rounded-lg border px-3 text-base"
          />
        </label>
      ))}

      {gap && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          Fill the rounds in order — there is a blank round before one you have worded.
        </p>
      )}

      <button
        type="submit"
        disabled={busy || gap || unchanged}
        className="border-ink/20 min-h-12 self-start rounded-lg border px-4 text-base font-medium disabled:opacity-50"
      >
        {busy ? 'Saving…' : 'Save rounds ahead'}
      </button>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {saved && !error && (
        <p role="status" className="text-sm opacity-70">
          Saved. The league can see what is coming.
        </p>
      )}
    </form>
  )
}
