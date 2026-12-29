import Link from 'next/link'
import type { ReactNode } from 'react'
import { TmdbAttribution } from './tmdb-attribution'

/**
 * The frame every page renders into.
 *
 * Until M11 each page wrote its own `<main className="mx-auto ... max-w-md ...">`, eight
 * times over, which is how the app ended up with one 448px column at every width: there
 * was no single place a breakpoint could be added. There is now.
 *
 * **Source order is the mobile order**, in every page that uses this. The wide layouts
 * are a grid placed over the same children, not a second arrangement of them -- so the
 * 375px page CLAUDE.md makes the requirement is the one being read at every width, and
 * the end-to-end suite that drives it at 375 keeps testing the real thing.
 */

const widths = {
  /**
   * A single form, and nothing else: sign in, enter a code, accept an invite. These do
   * not get better by growing -- a text input 1024px wide is harder to use, not easier
   * -- so they stay at the one width and centre themselves in whatever is left.
   */
  narrow: 'max-w-md',
  /**
   * A league or a round. `sm` (640) and `lg` (1024) are Tailwind's own, which puts a
   * 768px tablet in the middle band and a 1280px laptop in the top one.
   */
  wide: 'max-w-md sm:max-w-2xl lg:max-w-5xl',
} as const

export function PageShell({
  width = 'wide',
  centred = false,
  children,
}: {
  width?: keyof typeof widths
  /** Vertically centre the content, for the short pages that are one form. */
  centred?: boolean
  children: ReactNode
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      {width === 'wide' && <SiteHeader />}

      <main
        className={`mx-auto flex w-full flex-1 flex-col gap-8 px-5 py-10 ${widths[width]} ${
          centred ? 'justify-center' : ''
        }`}
      >
        {children}
      </main>

      <SiteFooter width={width} />
    </div>
  )
}

/**
 * Only above the signed-in pages.
 *
 * A wordmark linking to `/leagues` is a way home from a round, which at 1280 is
 * otherwise a text link buried at the top of a column. On the signed-out pages it would
 * be a link to a redirect back to the page you are already on.
 */
function SiteHeader() {
  return (
    <header className="border-ink/10 border-b">
      <div className="mx-auto flex w-full max-w-md items-center px-5 py-3 sm:max-w-2xl lg:max-w-5xl">
        <Link href="/leagues" className="text-sm font-semibold tracking-tight">
          Movie League
        </Link>
      </div>
    </header>
  )
}

/**
 * Where the TMDB notice lives, on every page rather than on the round view alone.
 *
 * Their terms ask for it wherever their data appears, and the round page is not the only
 * place it does -- the submission search renders titles, years and posters too. A footer
 * is the one position that cannot be forgotten by a page added later, and it keeps the
 * logo below our own content, which is the other thing those terms ask for.
 */
function SiteFooter({ width }: { width: keyof typeof widths }) {
  return (
    <footer className="border-ink/10 mt-8 border-t">
      <div
        className={`mx-auto flex w-full flex-col gap-3 px-5 py-6 ${widths[width]} sm:flex-row sm:items-end sm:justify-between`}
      >
        <TmdbAttribution />
        <Link href="/about" className="text-xs underline underline-offset-4 opacity-70">
          About and credits
        </Link>
      </div>
    </footer>
  )
}
