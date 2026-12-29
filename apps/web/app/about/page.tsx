import Link from 'next/link'
import type { Metadata } from 'next'
import {
  maxLeagueSize,
  minLeagueSize,
  minSubmissionsPerRound,
  skipPenalty,
  skippedFilmPoints,
  submittingDays,
  votingDays,
  watchingDays,
} from '@movie-league/core'
import { PageShell } from '@/app/shell'
import { TmdbAttribution } from '@/app/tmdb-attribution'

/**
 * What this is, how it scores, and who the data belongs to.
 *
 * The credits half is not decoration. TMDB's terms ask for the approved logo, the exact
 * sentence, and the service named as "TMDB" rather than by an abbreviation of our own;
 * their watch-provider terms separately require the streaming data to be attributed to
 * **JustWatch**. Until M11 the first appeared on the round view alone and the second only
 * on a film card whose providers had been loaded -- so a member who never pressed "where
 * to watch" never saw it. Both are now on a page that is linked from every footer.
 *
 * **The numbers are imported, not typed out.** Every one below is the constant the league
 * actually runs on, so a page explaining the rules cannot drift away from them -- which
 * is the usual fate of a page like this.
 */
export const metadata: Metadata = {
  // The root layout appends ` — Movie League`. Saying it here as well shipped
  // "About and credits — Movie League — Movie League" into the title bar.
  title: 'About and credits',
  description: 'What Movie League is, how a round scores, and where the film data comes from.',
  // The one page that overrides the root layout's blanket `noindex`. It describes the
  // app and carries no league data; everything else in here is private by default.
  robots: { index: true, follow: true },
}

export default function AboutPage() {
  return (
    // The TMDB notice is in the Credits section below, which is where their terms ask
    // for it. The footer renders the same logo and the same sentence on every other
    // page; here it would be the second copy within one screen.
    <PageShell width="narrow" footerAttribution={false}>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">About Movie League</h1>
        <p className="mt-2 text-sm opacity-80">
          Music League, but for films. {minLeagueSize} to {maxLeagueSize} friends, a prompt a round,
          everyone submits a film, the group watches and ranks them, and the points go on a season
          leaderboard.
        </p>
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">How a round goes</h2>
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm opacity-80">
          <li>
            The commissioner sets a prompt. Everyone has {submittingDays} days to pick a film nobody
            in the league has used before. The round moves on as soon as the last person submits, so
            a league that keeps up is never waiting on the calendar.
          </li>
          <li>
            The lineup is revealed — films only, no names. You have {watchingDays} days to watch
            what you can, leaving a line about each one.
          </li>
          <li>
            Voting runs for {votingDays} days. You rank the films; anything you leave off is a skip,
            and you are shown what the skips cost before you submit. A ballot is final the moment it
            is sent.
          </li>
          <li>
            The round finalises. Only then are the submitters and everyone&rsquo;s reactions
            revealed — which is what stops the league down-ranking whoever is winning.
          </li>
        </ol>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">How it scores</h2>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm opacity-80">
          <li>
            Each voter gives their top film as many points as there were films they could rank, then
            one fewer for each place down. A film they skipped gets{' '}
            {skippedFilmPoints === 1 ? 'one point' : `${skippedFilmPoints} points`}.
          </li>
          <li>
            Your own round score is the points your film collected, minus {skipPenalty} for every
            film you skipped, and never below zero.
          </li>
          <li>
            Ranking a film can never cost you, and a ranked film never receives less from you than a
            skipped one.
          </li>
          <li>
            Not voting scores zero. A ballot has to rank at least one film — one that ranked nothing
            would be indistinguishable from never having voted, and it would score the same anyway.
          </li>
          <li>
            A round needs {minSubmissionsPerRound} films to run. If everyone scores zero, the round
            has no winner, and it still counts toward the season.
          </li>
        </ul>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">Not here yet</h2>
        <p className="text-sm opacity-80">
          Round chat is coming in v2. There are no public leagues, no profiles and no follower lists
          — a league is the people who have its invite code, and nothing else.
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-medium">Credits</h2>
        <p className="text-sm opacity-80">
          Film details, posters, cast and trailers come from{' '}
          <a
            href="https://www.themoviedb.org/"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
          >
            TMDB
          </a>
          .
        </p>

        {/*
          The approved logo and the exact sentence, in an About/Credits section, less
          prominent than our own branding -- which is all four things TMDB's terms ask
          for. See SETUP.md § 4. Rendered rather than retyped, so there is one copy of
          that sentence in the repo and it cannot drift from the one in the footer.
        */}
        <TmdbAttribution />
        <p className="text-sm opacity-80">
          Where a film is streaming comes from{' '}
          <a
            href="https://www.justwatch.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
          >
            JustWatch
          </a>
          , by way of TMDB, and is looked up live for your region each time you ask — it changes
          weekly and differs by country, so we never cache it.
        </p>
      </section>

      <Link href="/leagues" className="text-sm underline underline-offset-4 opacity-70">
        Your leagues
      </Link>
    </PageShell>
  )
}
