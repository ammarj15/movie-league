'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { inviteCodeLength, normaliseInviteCode } from '@movie-league/core'

/**
 * Navigates to the invite link the code names, rather than posting. The landing page
 * already knows how to tell someone a code is wrong, a league is full, or a season has
 * locked the roster -- duplicating that here would be a second set of wordings to keep
 * in step.
 */
export function JoinCodeForm() {
  const router = useRouter()
  const [code, setCode] = useState('')

  const normalised = normaliseInviteCode(code)

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        router.push(`/join/${encodeURIComponent(normalised)}`)
      }}
    >
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="opacity-70">Invite code</span>
        <input
          value={code}
          onChange={(event) => setCode(event.target.value)}
          required
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          placeholder="ABC234"
          // Not maxLength={6}: a pasted code can carry spaces or a hyphen, and
          // truncating it to six characters would cut a valid code in half before
          // normalisation ever saw it.
          maxLength={inviteCodeLength * 3}
          className="border-ink/20 bg-paper min-h-12 rounded-lg border px-3 font-mono text-base tracking-[0.3em] uppercase"
        />
      </label>

      <button
        type="submit"
        disabled={normalised.length !== inviteCodeLength}
        className="bg-ink text-paper min-h-12 rounded-lg px-4 text-base font-medium disabled:opacity-50"
      >
        Continue
      </button>
    </form>
  )
}
