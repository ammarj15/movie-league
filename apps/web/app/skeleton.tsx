import type { ReactNode } from 'react'

/**
 * The grey bars a page's slow half is replaced by while it loads.
 *
 * Every page in this app awaits Postgres before it can render a byte, and until M11
 * there was no loading state anywhere -- so a navigation showed the *previous* page,
 * motionless, until the new one was ready.
 *
 * **These are rendered by a `<Suspense>` inside a page, never by a `loading.tsx`.** A
 * `loading.tsx` wraps its own segment *and every route beneath it* in a Suspense
 * boundary, which makes all of those responses stream -- and a streamed response has
 * already sent its `200` by the time `notFound()` runs. One file at `app/leagues/`
 * turned every "a league you are not in" from a 404 into a 200, which is SPEC.md
 * § Visibility rule 1 undone. A `<Suspense>` placed *after* the membership check does
 * not: nothing is sent until the page component returns. See DECISIONS.md.
 *
 * `motion-safe:` on the pulse, because a reader who has asked their system for less
 * motion has asked for it here too, and a stationary grey bar still says everything this
 * needs to say.
 */

const bar = 'bg-ink/10 motion-safe:animate-pulse rounded'

export function Bar({ className = '' }: { className?: string }) {
  return <div className={`${bar} ${className}`} />
}

/** A bordered block at the size of one of the app's panels. */
export function Panel({ children, className = '' }: { children?: ReactNode; className?: string }) {
  return (
    <div className={`border-ink/15 flex flex-col gap-3 rounded-xl border p-4 ${className}`}>
      {children}
    </div>
  )
}

/** A heading and a few rows: a roster, a leaderboard, a list of leagues. */
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3">
      <Bar className="h-5 w-36" />
      {Array.from({ length: rows }, (_, row) => (
        <Bar key={row} className="h-12 w-full" />
      ))}
    </div>
  )
}

/**
 * What a page shows where its slow half is going to be.
 *
 * **`aria-hidden`, deliberately.** A screen reader announcing its way down a column of
 * placeholder bars is worse than silence, and Next renders a live route announcer into
 * every page already, so the navigation itself is announced without this.
 */
export function Loading({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden className="flex flex-col gap-8">
      {children}
    </div>
  )
}
