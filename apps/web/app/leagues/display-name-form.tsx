'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { displayNameMaxLength } from '@movie-league/core'
import { patch } from '@/lib/client/api'

/**
 * Changing the name the rest of the league knows you by.
 *
 * `PATCH /api/me` has existed since M1, and SPEC.md § API outline has always described
 * it as "set **or change** my display name" -- but its only caller was the third step of
 * the sign-in form, so only the "set" half was reachable. A name typed once, in a hurry,
 * on a phone, was permanent, and it is the label on every roster row, leaderboard line
 * and results table in the app.
 *
 * **The rename is retroactive**, because nothing anywhere snapshots it:
 * `profiles.display_name` is the single copy and `round_results` stores user ids. That
 * does not touch the immutability rule -- what is frozen in a finalised round is the
 * scoring, and a person's name was never part of it.
 */
export function DisplayNameForm({ current }: { current: string }) {
  const router = useRouter()
  const [name, setName] = useState(current)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  const unchanged = name.trim() === current

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setSaved(false)

    try {
      const profile = await patch<{ displayName: string }>('/api/me', { displayName: name })
      // The stored name, not the typed one. `validateDisplayName` trims and collapses
      // whitespace, so showing back what was sent would show a name nobody else sees.
      setName(profile.displayName)
      setSaved(true)
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change your name.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="opacity-70">Display name</span>
        <input
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            setSaved(false)
          }}
          autoComplete="nickname"
          maxLength={displayNameMaxLength}
          required
          className="border-ink/20 bg-paper min-h-12 rounded-lg border px-3 text-base"
        />
      </label>

      <button
        type="submit"
        disabled={busy || unchanged}
        className="border-ink/20 min-h-12 self-start rounded-lg border px-4 text-base font-medium disabled:opacity-50"
      >
        {busy ? 'Saving…' : 'Save name'}
      </button>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {saved && !error && (
        <p role="status" className="text-sm opacity-70">
          Saved. Everyone sees you as {name} now.
        </p>
      )}
    </form>
  )
}
