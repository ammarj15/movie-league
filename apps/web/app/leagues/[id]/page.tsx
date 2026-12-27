import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { getLeagueForMember, resolveCurrentRound } from '@movie-league/db'
import { membersNeededToStartSeason } from '@movie-league/core'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import { CommissionerControls } from './commissioner-controls'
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
  const current = await resolveCurrentRound(getDb(), league.id, now())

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
        maxMembers={league.maxMembers}
      />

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
          }}
          seasonId={current.season.id}
          plannedRounds={current.season.plannedRounds}
          viewerIsCommissioner={isCommissioner}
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
        {!current && (
          <p className="text-sm opacity-70">
            {needed > 0
              ? `${needed} more ${needed === 1 ? 'member' : 'members'} before a season can start.`
              : 'Enough members to start a season.'}
          </p>
        )}
      </div>

      {/* The roster locks when round 1 opens, so these disappear for the season. */}
      {isCommissioner && !current && (
        <CommissionerControls
          leagueId={league.id}
          others={members.filter((member) => member.userId !== userId)}
        />
      )}
    </main>
  )
}
