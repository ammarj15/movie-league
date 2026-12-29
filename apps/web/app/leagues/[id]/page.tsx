import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import {
  getLeagueForMember,
  getMySubmission,
  isSeasonInProgress,
  listSeasons,
  resolveCurrentRound,
} from '@movie-league/db'
import { membersNeededToStartSeason, rosterIsOpen } from '@movie-league/core'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import { latestStandings } from '@/lib/api/standings'
import { CommissionerControls } from './commissioner-controls'
import { Leaderboard } from './leaderboard'
import { InvitePanel } from './invite-panel'
import { Roster, type RosterMember } from './roster'
import { RoundPanel } from './round-panel'
import { RoundsAhead } from './rounds-ahead'
import { SeasonSetup } from './season-setup'
import { PageShell } from '@/app/shell'
import { Bar, ListSkeleton, Loading, Panel } from '@/app/skeleton'

export default async function LeaguePage({ params }: { params: Promise<{ id: string }> }) {
  const userId = await getSessionUserId()
  if (!userId) redirect('/sign-in')

  const { id } = await params
  const league = await getLeagueForMember(getDb(), id, userId)

  // Same answer as the API gives a non-member, for the same reason: a page that
  // rendered "you are not a member of Thursday Film Club" would confirm it exists.
  if (!league) notFound()

  const needed = membersNeededToStartSeason(league.memberCount)
  const isCommissioner = league.myRole === 'commissioner'
  const instant = now()

  // The roster locks when round 1 OPENS, not when a season is created -- a season
  // scheduled but not yet open still lets the commissioner change who is in it.
  //
  // Asked through `rosterIsOpen`, the same core predicate every roster route consults,
  // rather than by testing the flag here. The live run for M4 found this page showing
  // Remove buttons through a running season: the API refused them, so it was a button
  // that could not work -- the same class of lie as M1's "you are the member", and
  // reachable for the first time now that a season can actually start.
  const rosterLocked = !rosterIsOpen(await isSeasonInProgress(getDb(), league.id, instant))

  // Narrowed to what the client components actually render. The roster already holds
  // nothing sensitive, but passing the row wholesale is the habit that later ships a
  // column nobody meant to publish.
  const members: RosterMember[] = league.members.map((member) => ({
    userId: member.userId,
    displayName: member.displayName,
    role: member.role,
  }))

  return (
    <PageShell>
      <div>
        <Link href="/leagues" className="text-sm underline underline-offset-4 opacity-70">
          All leagues
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">{league.name}</h1>
        <p className="mt-1 text-sm opacity-70">
          {/* Not `the {myRole}` -- that reads "you are the member", which M1 could
              never produce because every league had exactly one member and they
              were the commissioner. */}
          {league.timeZone} · you are {isCommissioner ? 'the commissioner' : 'a member'}
        </p>
      </div>

      {/*
        One column below `lg`, two above it. The split is by *tempo*, not by importance:
        the left is the thing with a deadline on it -- the round, and the table the round
        feeds -- and the right is the league's furniture, which changes between seasons
        and not during one.

        It is also why the round panel now comes **first** at every width, where the
        roster used to. Splitting a page into columns forces a source order, and of the
        two available this is the better phone page: the round is what a member opened
        the app for, and the roster was three names and a scroll in front of it.
      */}
      <div className="flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-10">
        <Suspense
          fallback={
            <Loading>
              <Panel>
                <Bar className="h-5 w-32" />
                <Bar className="h-4 w-3/4" />
                <Bar className="h-12 w-full" />
              </Panel>
              <ListSkeleton />
            </Loading>
          }
        >
          <RoundAndTable
            leagueId={league.id}
            userId={userId}
            instant={instant}
            isCommissioner={isCommissioner}
            membersNeeded={needed}
          />
        </Suspense>

        <aside className="flex flex-col gap-8">
          <Roster
            leagueId={league.id}
            members={members}
            viewerId={userId}
            viewerIsCommissioner={isCommissioner}
            rosterLocked={rosterLocked}
            maxMembers={league.maxMembers}
          />

          <InvitePanel
            leagueId={league.id}
            inviteCode={league.inviteCode}
            canRotate={isCommissioner}
          />

          {/* Kicking, handing over and leaving are all refused once the roster locks. */}
          {isCommissioner && !rosterLocked && (
            <CommissionerControls
              leagueId={league.id}
              others={members.filter((member) => member.userId !== userId)}
            />
          )}
        </aside>
      </div>
    </PageShell>
  )
}

/**
 * Everything on this page that takes a query: the round, the table, and the archive
 * link under it.
 *
 * Suspended rather than awaited in the page, so the league's name, roster and invite
 * code -- all of which came back with the membership check -- are on screen while this
 * is still running. `resolveCurrentRound` is the slowest call in the app: it derives the
 * phase, and on the way past it may finalise a round whose voting has closed or
 * materialise a replacement for one that expired.
 *
 * **A `<Suspense>` here, and never a `loading.tsx`.** A loading file would wrap this
 * route *and every route below it* in a boundary, which makes the response stream -- and
 * a streamed response has already sent `200` by the time the `notFound()` above runs.
 * That is exactly what happened: a single `app/leagues/loading.tsx` turned every "a
 * league you are not in" into a 200 with a 404 page inside it, and `non-member.spec.ts`
 * is what caught it. See DECISIONS.md.
 */
async function RoundAndTable({
  leagueId,
  userId,
  instant,
  isCommissioner,
  membersNeeded,
}: {
  leagueId: string
  userId: string
  instant: Date
  isCommissioner: boolean
  membersNeeded: number
}) {
  // The same call the API makes, so the page and `GET /api/leagues/:id` cannot disagree
  // about what round the league is on.
  const current = await resolveCurrentRound(getDb(), leagueId, instant)
  const mySubmission = current ? await getMySubmission(getDb(), current.round.id, userId) : null

  // The newest season that HAS a table, not the running one and not simply the newest.
  // Finalising the last round ends a season and leaves no current round, so reading the
  // running season would blank the table at the moment somebody came to look at it --
  // and a season whose first round has not finalised yet would hide the one before it
  // for weeks.
  const standings = await latestStandings(getDb(), leagueId)
  const hasSeasons = (await listSeasons(getDb(), leagueId)).length > 0

  return (
    <div className="flex flex-col gap-8">
      {current ? (
        <RoundPanel
          round={{
            id: current.round.id,
            index: current.round.index,
            prompt: current.round.prompt,
            phase: current.phase,
            timeZone: current.timeZone,
            submissionClosesAt: current.schedule.submissionCloses.toISOString(),
            votingOpensAt: current.schedule.votingOpens.toISOString(),
            votingClosesAt: current.schedule.votingCloses.toISOString(),
            expiresAt: current.schedule.backstop.toISOString(),
            extensionIndex: current.schedule.extensionIndex,
            submissionCount: current.submissionCount,
            activeMembers: current.activeMembers,
            // Whether, not which: the league page lists every member beside this, and a
            // film title here next to a roster is one step from an attribution.
            hasMySubmission: mySubmission !== null,
          }}
          seasonId={current.season.id}
          plannedRounds={current.season.plannedRounds}
          viewerIsCommissioner={isCommissioner}
          suggestedPrompt={current.suggestedPrompt}
        />
      ) : isCommissioner ? (
        <SeasonSetup leagueId={leagueId} membersNeeded={membersNeeded} />
      ) : (
        /*
          The member's half of the same sentence, and the only place they are told it.
          `SeasonSetup` carries the identical wording for the commissioner, so rendering
          both would put the same line on one screen twice -- which is what M10's suite
          walked into, refusing to pick between two matches. It lives here rather than
          under the invite panel so the left column is never empty: a two-column page
          with nothing in the column that matters reads as a page that failed to load.
        */
        <p className="text-sm opacity-70">
          {membersNeeded > 0
            ? `${membersNeeded} more ${membersNeeded === 1 ? 'member' : 'members'} before a season can start.`
            : 'Enough members to start a season.'}
        </p>
      )}

      {/*
        Only while a season is running: between seasons there are no rounds ahead, and
        `SeasonSetup` above is where the next season's are written. Placed under the
        round rather than in the aside, because it belongs to the same column as the
        thing it is the future of -- the aside is the league's furniture, which changes
        between seasons and not during one.
      */}
      {current && (
        <RoundsAhead
          /**
           * **Keyed on the queue's contents, which is what makes the compare-and-swap
           * in `PATCH /api/seasons/:id` actually hold.**
           *
           * `RoundsAhead` seeds its draft from this prop with `useState`, and a
           * `useState` initialiser runs once. Five components on this page call
           * `router.refresh()`, and a refresh re-renders with a new `prompts` prop
           * while the draft survives -- so a finalisation that pops the head (which a
           * refresh's own server render can perform, since finalisation is lazy) left
           * the form holding a list containing a prompt the league had just played,
           * while sending a *fresh* `expectedPrompts`. The swap compared new against
           * new, matched, and wrote the stale draft back. The guard defeated by the
           * component it was guarding.
           *
           * A changed key remounts, which reseeds the draft from what the server
           * actually holds. Unchanged queue, unchanged key, so typing survives every
           * refresh that did not move it. It also settles the Save button after a
           * save: `validatePrompt` collapses whitespace, so a draft of "a  b" and a
           * stored "a b" would otherwise never compare equal and the button would
           * never re-disable.
           *
           * NUL as the separator and not a space: a space would give `['a b']` and
           * `['a', 'b']` the same key, and `validatePrompt` refuses control characters
           * so a NUL cannot appear inside a prompt.
           */
          key={current.season.plannedPrompts.join('\u0000')}
          seasonId={current.season.id}
          // The round after the last one that exists. The queue feeds rounds that have
          // not been written yet, and the live round is `current.round.index`, so the
          // first entry is the one after it.
          nextRoundIndex={current.round.index + 1}
          prompts={current.season.plannedPrompts}
          viewerIsCommissioner={isCommissioner}
        />
      )}

      {standings ? (
        <Leaderboard standings={standings} leagueId={leagueId} />
      ) : (
        // The archive link lives inside the leaderboard, so a league with seasons but no
        // table yet would have no way to reach it at all.
        hasSeasons && (
          <Link
            href={`/leagues/${leagueId}/seasons`}
            className="text-sm underline underline-offset-4 opacity-70"
          >
            Past seasons
          </Link>
        )
      )}
    </div>
  )
}
