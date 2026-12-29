/**
 * The grey bars a `loading.tsx` is made of.
 *
 * Every page in this app awaits Postgres before it can render a byte, and until M11
 * there was no `loading.tsx` anywhere -- so a navigation showed the *previous* page,
 * motionless, until the new one was ready. A skeleton at the shape of the page coming
 * is the honest version of that wait: it says what is arriving, and it reserves the
 * space, so nothing jumps when the real content lands.
 *
 * `motion-safe:` on the pulse, because a reader who has asked their system for less
 * motion has asked for it here too, and a stationary grey bar still communicates
 * everything this needs to.
 *
 * The whole skeleton is hidden from assistive technology by the `aria-hidden` on
 * `SkeletonPage` below. A screen reader announcing "loading, loading, loading" down a
 * column of placeholder bars is worse than silence; Next's own route announcer already
 * says that a navigation is in progress.
 */

const bar = 'bg-ink/10 motion-safe:animate-pulse rounded'

export function Bar({ className = '' }: { className?: string }) {
  return <div className={`${bar} ${className}`} />
}

/** A bordered block at the size of one of the app's panels. */
export function Panel({
  children,
  className = '',
}: {
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div className={`border-ink/15 flex flex-col gap-3 rounded-xl border p-4 ${className}`}>
      {children}
    </div>
  )
}

/** The heading block every page opens with: a small link, a title, a line under it. */
export function HeadingSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <Bar className="h-3 w-24" />
      <Bar className="h-7 w-2/3" />
      <Bar className="h-3 w-40" />
    </div>
  )
}

export function SkeletonPage({ children }: { children: React.ReactNode }) {
  return (
    <div aria-hidden className="flex flex-col gap-8">
      {children}
    </div>
  )
}
