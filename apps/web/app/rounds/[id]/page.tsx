import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { getSessionUserId } from '@/lib/auth'
import { now } from '@/lib/clock'
import { readRoundForMember, serialiseRound } from '@/lib/api/seasons'
import { PageShell } from '@/app/shell'
import { canRecordWatch, canSubmitBallot, submittersAreVisible } from '@movie-league/core'
import { buildResults } from '@/lib/api/results'
import { getDb } from '@/lib/db'
import { Ballot } from './ballot'
import { Lineup } from './lineup'
import { Results } from './results'
import { SubmissionPanel } from './submission-panel'

/**
 * One round, and the one thing a member can do to it right now.
 *
 * `GET /api/rounds/:id` and this page go through the same `readRoundForMember`, so the
 * phase a member reads here and the phase the API will enforce against their next
 * request cannot disagree -- including the redaction, since the lineup rendered below
 * is the one the API built and not a second reading of the same rows.
 */
export default async function RoundPage({ params }: { params: Promise<{ id: string }> }) {
  const userId = await getSessionUserId()
  if (!userId) redirect('/sign-in')

  const { id } = await params
  const context = await readRoundForMember(id, userId, now())

  // The same answer a non-member gets from the API, for the same reason: a page that
  // said "you are not in this league" would confirm the league exists.
  if (!context) notFound()

  const { round, phase, schedule, league, viewer } = context
  const view = serialiseRound(round, phase, schedule, league.timeZone, viewer)

  // Every phase the lineup is visible in EXCEPT `watching`, where there is a lineup
  // but no ballot to cast and nothing yet to report. A member looking back at a round
  // that has closed still sees what they ranked, or that they did not vote.
  const votingHasStarted = phase !== 'watching'

  // Both the second column and the condition for having one. Hoisted so the layout and
  // the thing it lays out cannot disagree -- and as a value rather than a boolean, so
  // the check that decides the grid is the same one that narrows the type below.
  const lineup = view.lineup ?? null

  // Built here rather than fetched from `/api/rounds/:id/results`, for the reason
  // DECISIONS.md § "Pages read through the query layer" gives: the page and the route
  // go through the same builder, so neither can redact differently from the other.
  // Null until the round finalises -- the gate is inside `buildResults`.
  const results = await buildResults(getDb(), round.id, phase)

  return (
    <PageShell>
      <div>
        <Link
          href={`/leagues/${league.id}`}
          className="text-sm underline underline-offset-4 opacity-70"
        >
          {league.name}
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">Round {round.index}</h1>
        {round.prompt ? (
          <p className="mt-1 text-lg">{round.prompt}</p>
        ) : (
          <p className="mt-1 text-lg opacity-60">No prompt yet.</p>
        )}
      </div>

      {/*
        One column below `lg`, two above it: what this member does about the round on
        the left, the films themselves on the right. The division is the page's own --
        the left is a form or a ballot or a table of scores, all of which read better
        narrow, and the right is a stack of cards that does not.

        The source order is the phone's, top to bottom, so the single column is
        unchanged and the suite that drives it at 375px is still driving the real page.

        Two columns only while there is a lineup to put in the second one. A round still
        taking films has one panel on it, and half a page of nothing beside a search box
        reads as a page that failed to load rather than as a layout.
      */}
      <div
        className={
          lineup
            ? 'flex flex-col gap-8 lg:grid lg:grid-cols-2 lg:items-start lg:gap-10'
            : 'flex flex-col gap-8'
        }
      >
        <div className="flex flex-col gap-8">
          {phase === 'submitting' ? (
            <SubmissionPanel round={view} />
          ) : (
            <section className="border-ink/15 flex flex-col gap-2 rounded-xl border p-4">
              <p className="text-sm opacity-70">{whatIsHappening(phase)}</p>
              {view.mySubmission && (
                <p className="text-sm">
                  You picked <span className="font-medium">{view.mySubmission.film.title}</span>
                  {view.mySubmission.film.releaseYear
                    ? ` (${view.mySubmission.film.releaseYear})`
                    : ''}
                  .
                </p>
              )}
            </section>
          )}

          {/*
            The ballot sits above the lineup from the moment voting opens: it is the
            thing a member came to the page to do, and SPEC.md § Vote step 3 wants the
            skip cost in front of them rather than below three film cards.
            `view.ballot` carries their own ranking and two counts, and nothing about
            anybody else.
          */}
          {votingHasStarted && lineup !== null && view.ballot != null && (
            <Ballot
              roundId={round.id}
              films={lineup}
              ballot={view.ballot}
              open={canSubmitBallot(phase)}
            />
          )}

          {/*
            Above the lineup once there is one: on results night the table IS the page,
            and the films beside it are what a member reads next. The ballot sat here
            for the same reason while voting was open, and by now there is none to cast.
          */}
          {results && <Results results={results} />}
        </div>

        {/*
          Null means there is no lineup to show yet, not an empty one -- the API's
          redaction, not a decision taken here. A page that rendered "no films" over a
          hidden lineup would be its own kind of lie. `!= null` rather than `!== null`
          because `serialiseRound` also omits the key entirely in the league page's
          projection, and this page should render nothing in both cases.
        */}
        {lineup && (
          <Lineup
            roundId={round.id}
            films={lineup}
            canReact={canRecordWatch(phase)}
            revealed={submittersAreVisible(phase)}
          />
        )}
      </div>

      {/* SPEC.md § Out of scope: round chat is v2, and the round view carries the note. */}
      <p className="text-xs opacity-40">Round chat is coming in v2.</p>
    </PageShell>
  )
}

/** One line about where the round is, for every phase that is not taking films. */
const whatIsHappening = (phase: string): string =>
  ({
    scheduled: 'This round has not opened yet.',
    watching:
      'The lineup is out. Watch what you can and leave a line on each one; voting opens when the window closes.',
    voting: 'Voting is open. Put the films in order below; anything you leave out is a skip.',
    awaiting_finalisation: 'Voting has closed. Results are being counted.',
    finalised: 'This round is done.',
    cancelled: 'This round was cancelled. A replacement was added to the end of the season.',
    expired: 'This round never found three films. A replacement was added to the season.',
  })[phase] ?? 'Nothing to do here right now.'
