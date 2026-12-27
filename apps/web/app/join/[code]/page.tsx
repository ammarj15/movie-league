import Link from 'next/link'
import { redirect } from 'next/navigation'
import { canJoinLeague, LeagueError, validateInviteCode } from '@movie-league/core'
import { getJoinTarget, isSeasonInProgress } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { JoinButton } from './join-button'

/**
 * Where an invite link lands.
 *
 * Signed out, it sends you to sign in and brings you back here afterwards, which is
 * the whole reason `next` exists. Signed in, it shows what you are about to join
 * before you join it -- the league's name is not a secret from someone holding its
 * code, and a confirmation step is what stops a forwarded link joining a group by
 * accident.
 */
export default async function JoinByCodePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params

  const userId = await getSessionUserId()
  if (!userId) redirect(`/sign-in?next=/join/${encodeURIComponent(code)}`)

  let inviteCode: string
  try {
    inviteCode = validateInviteCode(decodeURIComponent(code))
  } catch (error) {
    if (error instanceof LeagueError) return <NoSuchCode />
    throw error
  }

  const db = getDb()
  const target = await getJoinTarget(db, inviteCode, userId)
  if (!target) return <NoSuchCode />

  const decision = canJoinLeague({
    activeMembers: target.activeMembers,
    maxMembers: target.league.maxMembers,
    seasonInProgress: await isSeasonInProgress(db, target.league.id),
    alreadyActiveMember: target.alreadyActiveMember,
  })

  // Nothing to confirm -- they are already in. Straight to the league.
  if (decision.outcome === 'already_member') redirect(`/leagues/${target.league.id}`)

  return (
    <Shell>
      <div>
        <p className="text-sm opacity-70">You have been invited to</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{target.league.name}</h1>
        <p className="mt-1 text-sm opacity-70 tabular-nums">
          {target.activeMembers} of {target.league.maxMembers} members
        </p>
      </div>

      {decision.outcome === 'join' ? (
        <JoinButton inviteCode={inviteCode} />
      ) : (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {decision.reason === 'full'
            ? 'This league is full. Ask the commissioner to make room, or start your own.'
            : 'This league has a season under way, so nobody new can join until it ends.'}
        </p>
      )}

      <Link href="/leagues" className="text-sm underline underline-offset-4 opacity-70">
        Your leagues
      </Link>
    </Shell>
  )
}

/**
 * The same page for a code that is the wrong shape and for a code no league holds.
 * Telling them apart would say which guesses were well formed.
 */
function NoSuchCode() {
  return (
    <Shell>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">That invite did not work</h1>
        <p className="mt-2 text-sm opacity-70">
          The code may have been mistyped, or the commissioner may have issued a new one. Ask them
          for a fresh link.
        </p>
      </div>

      <Link href="/join" className="text-sm underline underline-offset-4 opacity-70">
        Enter a code by hand
      </Link>
    </Shell>
  )
}

const Shell = ({ children }: { children: React.ReactNode }) => (
  <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-5 py-12">
    {children}
  </main>
)
