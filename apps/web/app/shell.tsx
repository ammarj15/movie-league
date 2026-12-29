import Link from 'next/link'
import type { ReactNode } from 'react'
import { AccountMenu } from './account-menu'
import { TmdbAttribution } from './tmdb-attribution'

/**
 * The frame every page renders into.
 *
 * Until M11 each page wrote its own `<main className="mx-auto ... max-w-md ...">`, seven
 * times over -- six at `max-w-md` and the sign-in form at `max-w-sm`, which is the shape
 * of the problem: there was no single place a breakpoint could be added, and no single
 * place to notice that one of the seven already disagreed. There is now.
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
  footerAttribution = true,
  children,
}: {
  width?: keyof typeof widths
  /** Vertically centre the content, for the short pages that are one form. */
  centred?: boolean
  /**
   * Whether the footer carries the TMDB notice.
   *
   * True everywhere but `/about`, which renders the same component inside its Credits
   * section -- the place TMDB's terms actually name. Two copies of one sentence within
   * a phone's height is the duplication M10 found with the member count and M11 found
   * with the round-chat placeholder; this is the third, caught before it shipped.
   */
  footerAttribution?: boolean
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

      <SiteFooter width={width} attribution={footerAttribution} />
    </div>
  )
}

/**
 * Only above the signed-in pages.
 *
 * A wordmark linking to `/leagues` is a way home from a round, which at 1280 is
 * otherwise a text link buried at the top of a column. On the signed-out pages it would
 * be a link to a redirect back to the page you are already on.
 *
 * The right-hand side is `AccountMenu`, added in beta: it is where signing out, joining
 * a league and the display-name form went, three capabilities the API had and the UI
 * had no home for.
 */
function SiteHeader() {
  return (
    <header className="border-ink/10 border-b">
      <div className="mx-auto flex w-full max-w-md items-center justify-between gap-3 px-5 py-3 sm:max-w-2xl lg:max-w-5xl">
        <Link href="/leagues" className="text-sm font-semibold tracking-tight">
          Movie League
        </Link>

        {/*
          **The menu reads its own name, and this comment is why `PageShell` may not
          read it here.** This file looks like a Server Component and is not always one:
          `app/error.tsx` and the sign-in form are both `'use client'` and both render
          `PageShell`, which makes it a module the browser downloads. The first version
          of this header awaited `getProfile` right here -- and `client-boundary.test.ts`
          failed with four offences, among them "shell.tsx imports @/lib/db". It would
          have put the database connection in the client bundle to render a subtitle.
        */}
        <AccountMenu />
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
function SiteFooter({ width, attribution }: { width: keyof typeof widths; attribution: boolean }) {
  return (
    <footer className="border-ink/10 mt-8 border-t">
      <div
        className={`mx-auto flex w-full flex-col gap-3 px-5 py-6 ${widths[width]} sm:flex-row sm:items-end sm:justify-between`}
      >
        {attribution ? <TmdbAttribution /> : <span />}
        <Link href="/about" className="text-xs underline underline-offset-4 opacity-70">
          About and credits
        </Link>
      </div>
    </footer>
  )
}
