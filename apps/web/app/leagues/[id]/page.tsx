import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { getLeagueForMember } from '@movie-league/db'
import { membersNeededToStartSeason } from '@movie-league/core'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'

export default async function LeaguePage({ params }: { params: Promise<{ id: string }> }) {
  const userId = await getSessionUserId()
  if (!userId) redirect('/sign-in')

  const { id } = await params
  const league = await getLeagueForMember(getDb(), id, userId)

  // Same answer as the API gives a non-member, for the same reason: a page that
  // rendered "you are not a member of Thursday Film Club" would confirm it exists.
  if (!league) notFound()

  const needed = membersNeededToStartSeason(league.memberCount)

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col gap-8 px-5 py-10">
      <div>
        <Link href="/leagues" className="text-sm underline underline-offset-4 opacity-70">
          All leagues
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">{league.name}</h1>
        <p className="mt-1 text-sm opacity-70">
          {league.timeZone} · you are the {league.myRole}
        </p>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-medium">
          Members{' '}
          <span className="text-sm font-normal opacity-60 tabular-nums">
            {league.memberCount} of {league.maxMembers}
          </span>
        </h2>

        <ul className="flex flex-col gap-2">
          {league.members.map((member) => (
            <li
              key={member.userId}
              className="border-ink/15 flex min-h-12 items-center justify-between gap-3 rounded-lg border px-4 py-3"
            >
              <span>{member.displayName}</span>
              {member.role === 'commissioner' && (
                <span className="text-xs tracking-wide uppercase opacity-60">Commissioner</span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">Invite code</h2>
        <p className="font-mono text-2xl tracking-[0.3em] tabular-nums">{league.inviteCode}</p>
        <p className="text-sm opacity-70">
          {needed > 0
            ? `${needed} more ${needed === 1 ? 'member' : 'members'} before a season can start.`
            : 'Enough members to start a season.'}
        </p>
      </section>
    </main>
  )
}
