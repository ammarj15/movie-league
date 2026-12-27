'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { del, post } from '@/lib/client/api'
import type { RosterMember } from './roster'

/**
 * Handing the league over, and leaving it.
 *
 * Both need a successor, which is why they share a picker. SPEC.md used to transfer
 * the league automatically to the earliest-joined member when a commissioner left;
 * naming one is a deliberate act and this is where it is made. A commissioner alone in
 * their league has nobody to name, so leaving deletes the league instead -- and the
 * confirmation says so rather than burying it.
 */
export function CommissionerControls({
  leagueId,
  others,
}: {
  leagueId: string
  others: RosterMember[]
}) {
  const router = useRouter()
  const [successorId, setSuccessorId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'transfer' | 'leave' | null>(null)

  const alone = others.length === 0

  const run = async (kind: 'transfer' | 'leave', action: () => Promise<unknown>) => {
    setBusy(kind)
    setError(null)
    try {
      await action()
      return true
    } catch (caught) {
      // ApiError extends Error, so one check covers both and carries the route's own
      // wording through to the member.
      setError(caught instanceof Error ? caught.message : 'Something went wrong.')
      return false
    } finally {
      setBusy(null)
    }
  }

  const handOver = async () => {
    const successor = others.find((member) => member.userId === successorId)
    if (!successor) return
    if (
      !window.confirm(`Make ${successor.displayName} the commissioner? You stay in the league.`)
    ) {
      return
    }

    if (
      await run('transfer', () =>
        post(`/api/leagues/${leagueId}/transfer`, { userId: successorId }),
      )
    ) {
      router.refresh()
    }
  }

  const leave = async () => {
    if (alone) {
      if (
        !window.confirm(
          'You are the only member, so leaving deletes this league and its invite code. This cannot be undone.',
        )
      ) {
        return
      }

      if (await run('leave', () => del(`/api/leagues/${leagueId}/members/me`))) {
        router.push('/leagues')
      }
      return
    }

    const successor = others.find((member) => member.userId === successorId)
    if (!successor) {
      setError('Choose who takes the league on before you leave.')
      return
    }
    if (!window.confirm(`Leave the league and make ${successor.displayName} the commissioner?`)) {
      return
    }

    if (await run('leave', () => del(`/api/leagues/${leagueId}/members/me`, { successorId }))) {
      router.push('/leagues')
    }
  }

  return (
    <section className="border-ink/15 flex flex-col gap-3 border-t pt-6">
      <h2 className="text-base font-medium">Commissioner</h2>

      {!alone && (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="opacity-70">Hand the league to</span>
          <select
            value={successorId}
            onChange={(event) => setSuccessorId(event.target.value)}
            className="border-ink/20 bg-paper min-h-12 rounded-lg border px-3 text-base"
          >
            <option value="">Choose a member…</option>
            {others.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="flex flex-wrap gap-2">
        {!alone && (
          <button
            type="button"
            onClick={handOver}
            disabled={busy !== null || successorId === ''}
            className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
          >
            {busy === 'transfer' ? 'Working…' : 'Hand over'}
          </button>
        )}

        <button
          type="button"
          onClick={leave}
          disabled={busy !== null}
          className="min-h-12 flex-1 rounded-lg border border-red-600/40 px-4 text-base font-medium text-red-600 disabled:opacity-50 dark:border-red-400/40 dark:text-red-400"
        >
          {busy === 'leave' ? 'Working…' : alone ? 'Delete league' : 'Hand over and leave'}
        </button>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </section>
  )
}
