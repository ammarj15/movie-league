/* eslint-disable @next/next/no-img-element */

/**
 * The notice TMDB's terms require wherever their data is shown.
 *
 * Three things their terms ask for, and all three are deliberate here: the approved
 * logo, the exact sentence, and the logo rendered *less prominently* than our own
 * branding -- which is why it is small, below the content, and at reduced opacity
 * rather than beside the page heading. The service is referred to only as "TMDB",
 * never as an abbreviation of our own invention. See SETUP.md § 4.
 *
 * A plain `<img>` rather than `next/image`: the file is a 2 KB SVG served from
 * `public/`, so there is nothing for the optimiser to do, and the lint rule that
 * prefers `next/image` is for photographs.
 */
export function TmdbAttribution({ className = '' }: { className?: string }) {
  return (
    <div className={`flex flex-col gap-2 text-xs opacity-50 ${className}`}>
      <img src="/tmdb.svg" alt="TMDB" width={92} height={12} className="h-3 w-auto" />
      <p>This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
    </div>
  )
}
