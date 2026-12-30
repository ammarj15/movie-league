'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import {
  defaultSeasonRounds,
  maxSeasonRounds,
  minSeasonRounds,
  promptMaxLength,
} from '@movie-league/core'
import { post } from '@/lib/client/api'

/**
 * The commissioner starting a season: how many rounds, whether to drop each player's
 * lowest, and a prompt for as many of the rounds as they have in mind.
 *
 * SPEC.md's "Create a league" flow puts the first two at league creation. They live on
 * `seasons` in the data model, and a league survives many seasons that may each choose
 * differently, so they are collected here instead -- see DECISIONS.md.
 *
 * Pressing start opens round 1 immediately, which is the instant the roster and
 * drop-lowest lock. The button says so.
 */
export function SeasonSetup({
  leagueId,
  membersNeeded,
}: {
  leagueId: string
  membersNeeded: number
}) {
  const router = useRouter()
  const [plannedRounds, setPlannedRounds] = useState(defaultSeasonRounds)
  const [dropLowest, setDropLowest] = useState(true)
  /**
   * One entry per round, round 1 first. Held at the maximum length rather than at
   * `plannedRounds`, so shortening the season and changing your mind again does not
   * throw away what was typed into rounds 7 and 8 -- only the first `plannedRounds` of
   * these are ever sent.
   */
  const [prompts, setPrompts] = useState<string[]>(() => Array<string>(maxSeasonRounds).fill(''))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const lengths = Array.from(
    { length: maxSeasonRounds - minSeasonRounds + 1 },
    (_, offset) => minSeasonRounds + offset,
  )

  const forThisSeason = prompts.slice(0, plannedRounds)
  const setPromptAt = (index: number, value: string) =>
    setPrompts((was) => was.map((one, at) => (at === index ? value : one)))

  // Round 1 only. SPEC.md § Create a league step 4 is "the prompt for at least round
  // 1", and that "at least" is now something a commissioner can act on rather than a
  // limit: the rest can be written here, or later, or left for the monthly nudge.
  const ready = membersNeeded === 0 && (forThisSeason[0] ?? '').trim().length > 0

  // The gap rule, checked here so the button can say why rather than the API refusing
  // after a confirm dialog. Positional queue: a blank round 3 with a worded round 4
  // would silently move round 4's prompt onto round 3.
  const lastWorded = forThisSeason.reduce(
    (last, one, at) => (one.trim().length > 0 ? at : last),
    -1,
  )
  const gap = forThisSeason.slice(0, lastWorded).some((one) => one.trim().length === 0)

  const start = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!ready || gap || busy) return

    if (
      !window.confirm(
        `Start the season? Round 1 opens now, and the roster of this league is fixed until it ends.`,
      )
    ) {
      return
    }

    setBusy(true)
    setError(null)
    try {
      await post(`/api/leagues/${leagueId}/seasons`, {
        plannedRounds,
        dropLowest,
        // Round 1's prompt goes onto the round, which exists. The rest go into the
        // season's queue, because the rounds they belong to do not exist yet and will
        // not until the round before each one finalises.
        prompt: forThisSeason[0],
        laterPrompts: forThisSeason.slice(1),
      })
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not start the season.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={start} className="flex flex-col gap-4">
      <h2 className="text-base font-medium">Start a season</h2>

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Rounds</span>
        <select
          value={plannedRounds}
          onChange={(event) => setPlannedRounds(Number(event.target.value))}
          className="border-ink/20 min-h-12 rounded-lg border px-3 text-base"
        >
          {lengths.map((length) => (
            <option key={length} value={length}>
              {length}
            </option>
          ))}
        </select>
        <span className="text-xs opacity-60">
          You can add rounds later, up to {maxSeasonRounds}.
        </span>
      </label>

      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={dropLowest}
          onChange={(event) => setDropLowest(event.target.checked)}
          className="mt-1 size-5"
        />
        <span className="flex flex-col">
          <span className="text-base">Drop each player&rsquo;s lowest round (recommended)</span>
          <span className="text-xs opacity-60">
            One round is dropped from every season, whatever its length. A month nobody could watch
            anything then costs less.
          </span>
        </span>
      </label>

      {/*
        One field per round, which is beta's fourth finding. Before it there was one
        box, for round 1, and every later round arrived unworded a month at a time --
        SPEC.md § Edge cases has the season stalling in `scheduled` with a daily email
        at the commissioner until they wrote one. That is still what happens to a round
        left blank here; the difference is that it is now a choice.

        Only round 1 is required. A commissioner who wants to decide month to month
        fills in one box and reads the rest as the offer it is.
      */}
      <fieldset className="flex flex-col gap-3">
        <legend className="text-sm opacity-70">Prompts</legend>
        <p className="text-xs opacity-60">
          Round 1 is needed to start. Write as many of the rest as you have in mind — you can change
          any round that has not opened yet.
        </p>

        {forThisSeason.map((one, index) => (
          <label key={index} className="flex flex-col gap-1">
            <span className="text-sm opacity-70">
              Round {index + 1}
              {index === 0 ? '' : ' (optional)'}
            </span>
            <input
              value={one}
              onChange={(event) => setPromptAt(index, event.target.value)}
              placeholder={index === 0 ? 'best heist movie' : ''}
              maxLength={promptMaxLength}
              className="border-ink/20 min-h-12 rounded-lg border px-3 text-base"
            />
          </label>
        ))}
      </fieldset>

      {gap && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          Fill the rounds in order — there is a blank round before one you have worded.
        </p>
      )}

      <button
        type="submit"
        disabled={!ready || gap || busy}
        className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
      >
        {busy ? 'Starting…' : 'Start the season'}
      </button>

      {membersNeeded > 0 && (
        <p className="text-sm opacity-70">
          {membersNeeded} more {membersNeeded === 1 ? 'member' : 'members'} before a season can
          start.
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </form>
  )
}
