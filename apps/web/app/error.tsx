'use client'

import Link from 'next/link'
import { useEffect } from 'react'
import { PageShell } from '@/app/shell'

/**
 * A page whose server work threw -- a query that could not reach Postgres, most likely.
 *
 * `'use client'` is not a choice: an error boundary has to be one, because `reset()` is
 * a callback and the boundary has to survive the render that failed.
 *
 * **The member is told nothing about the failure.** Not the message, not the stack, not
 * the digest. React has already reduced a server-side error to an opaque `digest` by the
 * time it arrives here, which is the framework making the same judgement; printing it
 * would only give someone probing the app a way to tell one internal failure from
 * another. It goes to the console, where a developer with the server logs open can line
 * the digest up with the real stack.
 *
 * Retrying is offered because, unlike a 404, this one genuinely can come back different:
 * a connection that was refused a second ago may not be now.
 */
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error('Page failed to render', error.digest ?? error)
  }, [error])

  return (
    <PageShell width="narrow" centred>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">That did not load</h1>
        <p className="mt-2 text-sm opacity-70">
          Something went wrong on our side. Nothing you have submitted, ranked or said has been lost
          — this page just could not be built. Try it again.
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <button
          type="button"
          onClick={reset}
          className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium"
        >
          Try again
        </button>
        <Link href="/leagues" className="text-sm underline underline-offset-4 opacity-70">
          Your leagues
        </Link>
      </div>
    </PageShell>
  )
}
