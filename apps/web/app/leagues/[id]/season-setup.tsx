'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { defaultSeasonRounds, maxSeasonRounds, minSeasonRounds } from '@movie-league/core'
import { post } from '@/lib/client/api'

/**
 * The commissioner starting a season: how many rounds, whether to drop each player's
 * lowest, and the prompt for round 1.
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
  const [prompt, setPrompt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const lengths = Array.from(
    { length: maxSeasonRounds - minSeasonRounds + 1 },
    (_, offset) => minSeasonRounds + offset,
  )

  const ready = membersNeeded === 0 && prompt.trim().length > 0

  const start = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!ready || busy) return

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
      await post(`/api/leagues/${leagueId}/seasons`, { plannedRounds, dropLowest, prompt })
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

      <label className="flex flex-col gap-1">
        <span className="text-sm opacity-70">Prompt for round 1</span>
        <input
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="best heist movie"
          className="border-ink/20 min-h-12 rounded-lg border px-3 text-base"
        />
      </label>

      <button
        type="submit"
        disabled={!ready || busy}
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
