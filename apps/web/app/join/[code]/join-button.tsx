'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { post } from '@/lib/client/api'

interface JoinResponse {
  league: { id: string }
}

/**
 * Posts to the same `/api/leagues/join` a mobile client would. The page decided what
 * to show; the API decides whether the join actually happens -- the last seat can go
 * to someone else between the page rendering and this button being pressed, and the
 * capacity trigger is what catches that.
 */
export function JoinButton({ inviteCode }: { inviteCode: string }) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const join = async () => {
    setBusy(true)
    setError(null)

    try {
      const { league } = await post<JoinResponse>('/api/leagues/join', { inviteCode })
      router.push(`/leagues/${league.id}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not join the league.')
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={join}
        disabled={busy}
        className="bg-ink text-paper min-h-12 rounded-lg px-4 text-base font-medium disabled:opacity-50"
      >
        {busy ? 'Joining…' : 'Join this league'}
      </button>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  )
}
