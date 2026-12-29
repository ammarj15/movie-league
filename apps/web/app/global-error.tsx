'use client'

import { useEffect } from 'react'
import './globals.css'

/**
 * The root layout itself threw, so there is no layout left to render into.
 *
 * This is the one component in the app that ships its own `<html>` and `<body>`: Next
 * replaces the whole tree with it, which also means none of the shell, the footer or the
 * fonts are available. The styles are imported directly here for the same reason.
 *
 * Deliberately plainer than `error.tsx`, and deliberately not a `<Link>` -- a router
 * whose layout failed to render is not something to lean on, so the way out is a real
 * navigation. If this page is ever seen in production, the app is broken in a way no
 * amount of copy improves.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    console.error('Root layout failed to render', error.digest ?? error)
  }, [error])

  return (
    <html lang="en">
      <body className="bg-paper text-ink min-h-dvh antialiased">
        <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-5 py-12">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Movie League is down</h1>
            <p className="mt-2 text-sm opacity-70">
              The app failed to start. This is ours to fix, not yours — nothing you have done is
              lost. Try again in a minute.
            </p>
          </div>
          <a
            href="/leagues"
            className="border-ink/20 flex min-h-12 items-center justify-center rounded-lg border px-4 text-base font-medium"
          >
            Reload
          </a>
        </main>
      </body>
    </html>
  )
}
