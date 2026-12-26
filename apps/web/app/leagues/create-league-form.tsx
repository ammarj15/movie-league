'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { leagueNameMaxLength } from '@movie-league/core'

/**
 * Posts to the same `/api/leagues` a mobile client would. The pages read through the
 * query layer directly, but a write goes over the API, which is where validation,
 * membership and the invite code all live.
 */
export function CreateLeagueForm() {
  const router = useRouter()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const create = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)

    try {
      const response = await fetch('/api/leagues', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          // Defaults to the browser's zone, which SPEC.md § Create a league asks for.
          // The commissioner can change it later; M1 does not offer a picker.
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      })

      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(
          (payload as { message?: string } | null)?.message ?? 'Could not create the league.',
        )
      }

      setName('')
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the league.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={create} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="opacity-70">League name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={leagueNameMaxLength}
          required
          placeholder="Thursday Film Club"
          className="border-ink/20 bg-paper min-h-12 rounded-lg border px-3 text-base"
        />
      </label>

      <button
        type="submit"
        disabled={busy}
        className="bg-ink text-paper min-h-12 rounded-lg px-4 text-base font-medium disabled:opacity-50"
      >
        {busy ? 'Creating…' : 'Create league'}
      </button>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </form>
  )
}
