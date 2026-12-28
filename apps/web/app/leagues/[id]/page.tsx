import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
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
import { SeasonSetup } from './season-setup'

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

  // The same call the API makes, so the page and `GET /api/leagues/:id` cannot
  // disagree about what round the league is on -- and so a page load is one of the
  // two things that materialises a replacement for an expired round.
  const instant = now()
  // Also the request that finalises a round whose voting has closed -- SPEC.md
  // § "Finalisation is lazy and idempotent", whichever comes first. So the standings
  // read below include it rather than lagging a page load behind.
  const current = await resolveCurrentRound(getDb(), league.id, instant)
  const mySubmission = current ? await getMySubmission(getDb(), current.round.id, userId) : null

  // The newest season that HAS a table, not the running one and not simply the newest.
  // Finalising the last round ends a season and leaves no current round, so reading the
  // running season would blank the table at the moment somebody came to look at it --
  // and a season whose first round has not finalised yet would hide the one before it
  // for weeks.
  const standings = await latestStandings(getDb(), league.id)
  const hasSeasons = (await listSeasons(getDb(), league.id)).length > 0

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
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-8 px-5 py-10">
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

      <Roster
        leagueId={league.id}
        members={members}
        viewerId={userId}
        viewerIsCommissioner={isCommissioner}
        rosterLocked={rosterLocked}
        maxMembers={league.maxMembers}
      />

      {standings ? (
        <Leaderboard standings={standings} leagueId={league.id} />
      ) : (
        // The archive link lives inside the leaderboard, so a league with seasons but
        // no table yet would have no way to reach it at all.
        hasSeasons && (
          <Link
            href={`/leagues/${league.id}/seasons`}
            className="text-sm underline underline-offset-4 opacity-70"
          >
            Past seasons
          </Link>
        )
      )}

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
            // Whether, not which: the league page lists every member beside this, and
            // a film title here next to a roster is one step from an attribution.
            hasMySubmission: mySubmission !== null,
          }}
          seasonId={current.season.id}
          plannedRounds={current.season.plannedRounds}
          viewerIsCommissioner={isCommissioner}
          suggestedPrompt={current.suggestedPrompt}
        />
      ) : (
        isCommissioner && <SeasonSetup leagueId={league.id} membersNeeded={needed} />
      )}

      <div className="flex flex-col gap-2">
        <InvitePanel
          leagueId={league.id}
          inviteCode={league.inviteCode}
          canRotate={isCommissioner}
        />
        {/*
          Not for the commissioner, who is already being told. `SeasonSetup` renders
          below for them and carries the same sentence word for word, so both appeared
          on one screen -- twice within a phone's height, which is where M10's
          end-to-end suite walked into it and refused to pick between two identical
          matches. A member sees no setup form, so for them this is the only place the
          count appears at all.
        */}
        {!current && !isCommissioner && (
          <p className="text-sm opacity-70">
            {needed > 0
              ? `${needed} more ${needed === 1 ? 'member' : 'members'} before a season can start.`
              : 'Enough members to start a season.'}
          </p>
        )}
      </div>

      {/* Kicking, handing over and leaving are all refused once the roster locks. */}
      {isCommissioner && !rosterLocked && (
        <CommissionerControls
          leagueId={league.id}
          others={members.filter((member) => member.userId !== userId)}
        />
      )}
    </main>
  )
}
