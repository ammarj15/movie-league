'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { post } from '@/lib/client/api'

/**
 * The code, a link to copy, and -- for the commissioner -- a way to retire both.
 *
 * The link is composed here from `window.location.origin` rather than from an env var.
 * A NEXT_PUBLIC_SITE_URL would be one more thing to set correctly on Vercel and one
 * more way for preview deployments to hand out links pointing at production.
 */
export function InvitePanel({
  leagueId,
  inviteCode,
  canRotate,
}: {
  leagueId: string
  inviteCode: string
  canRotate: boolean
}) {
  const router = useRouter()
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const copyLink = async () => {
    setError(null)
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/join/${inviteCode}`)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard access needs a secure context and can be refused outright. The code
      // is on screen either way, so this is a downgrade rather than a failure.
      setError('Could not copy. The code above works typed in by hand.')
    }
  }

  const rotate = async () => {
    if (!window.confirm('Issue a new code? Any link you have already shared will stop working.')) {
      return
    }

    setBusy(true)
    setError(null)
    try {
      await post(`/api/leagues/${leagueId}/invite`, {})
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not issue a new code.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-medium">Invite</h2>

      <p className="font-mono text-2xl tracking-[0.3em] tabular-nums">{inviteCode}</p>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={copyLink}
          className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium"
        >
          {copied ? 'Link copied' : 'Copy invite link'}
        </button>

        {canRotate && (
          <button
            type="button"
            onClick={rotate}
            disabled={busy}
            className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
          >
            {busy ? 'Working…' : 'New code'}
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </section>
  )
}
