import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import './globals.css'

/**
 * `metadataBase` is what turns a relative OG path into the absolute URL every scraper
 * requires. The same build runs on localhost, on a Vercel preview and in production, so
 * it is read from the environment -- `NEXT_PUBLIC_SITE_URL`, which is already what the
 * invite emails point at (SETUP.md § 7).
 *
 * Read directly rather than through `lib/env.ts`'s `siteUrl()`, which is `required()`
 * and throws. That is right for an email, where a link to the wrong host is a broken
 * invite; it is wrong here, where the cost of a missing variable would be that every
 * page in the app fails to render over a social card nobody is looking at.
 */
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000'

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: 'Movie League',
    // Every page that sets its own title gets the app's name after it, so a browser
    // tab among twenty says which app it belongs to.
    template: '%s — Movie League',
  },
  description: 'Music League, but for films.',
  applicationName: 'Movie League',
  openGraph: {
    type: 'website',
    siteName: 'Movie League',
    title: 'Movie League',
    description: 'Music League, but for films. A prompt, a film each, and a ranked vote.',
  },
  // An invite link is pasted into a group chat, which is the one place a card is read.
  twitter: { card: 'summary' },
  /**
   * Every page is canonical to itself, on the one host `metadataBase` names.
   *
   * The domain answers on both `movieleague.club` and `www.movieleague.club` -- Vercel
   * serves the app at each rather than redirecting one into the other -- so `/about`,
   * the single page in here that opts into being indexed, exists at two URLs. A
   * relative canonical resolves against `metadataBase`, which is read from
   * `NEXT_PUBLIC_SITE_URL`, so whichever host that variable names is the one a search
   * engine is told to keep. Nothing else needs to agree with it.
   */
  alternates: { canonical: './' },
  /**
   * Nothing is indexable by default, and pages opt in.
   *
   * SPEC.md § Out of scope rules out public or discoverable leagues, and the risk is
   * worse than a league page in a search result: `/join/<code>` *is* the invite. A
   * default of "no" means a route added next milestone is private without anybody
   * remembering to make it so.
   *
   * `/about` overrides this, and it is the only page that does -- it says what the app
   * is, holds no league data, and is the page a link would point at. Lighthouse scores
   * the SEO category largely on indexability, so expect it to sit near 60 on every page
   * but that one. That is the setting working, not a defect.
   */
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // The two `--color-paper` values from globals.css, so the browser chrome on a phone
  // matches the page instead of framing it in white.
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f7f8fc' },
    { media: '(prefers-color-scheme: dark)', color: '#0b0f18' },
  ],
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-paper text-ink min-h-dvh antialiased">{children}</body>
    </html>
  )
}
