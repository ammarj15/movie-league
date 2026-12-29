import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSessionUserId } from '@/lib/auth'
import { joinRefusalMessage, resolveJoin } from '@/lib/api/join'
import { PageShell } from '@/app/shell'
import { JoinButton } from './join-button'

/**
 * Where an invite link lands.
 *
 * Signed out, it sends you to sign in and brings you back here afterwards, which is
 * the whole reason `next` exists. Signed in, it shows what you are about to join
 * before you join it — the league's name is not a secret from someone holding its
 * code, and a confirmation step is what stops a forwarded link joining a group by
 * accident.
 *
 * What to show is decided by `resolveJoin`, shared with `POST /api/leagues/join` so
 * the two cannot disagree about whether a code works. Note `code` is **not** decoded
 * here: Next has already percent-decoded the segment, and decoding again turned
 * `/join/%25` into a 500.
 */
export default async function JoinByCodePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params

  const userId = await getSessionUserId()
  if (!userId) redirect(`/sign-in?next=/join/${encodeURIComponent(code)}`)

  const view = await resolveJoin(code, userId)

  if (view.state === 'unknown_code') return <NoSuchCode />
  // Nothing to confirm — they are already in. Straight to the league.
  if (view.state === 'already_member') redirect(`/leagues/${view.league.id}`)

  return (
    <PageShell width="narrow" centred>
      <div>
        <p className="text-sm opacity-70">You have been invited to</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{view.league.name}</h1>
        <p className="mt-1 text-sm opacity-70 tabular-nums">
          {view.league.activeMembers} of {view.league.maxMembers} members
        </p>
      </div>

      {view.state === 'can_join' ? (
        <JoinButton inviteCode={view.inviteCode} />
      ) : (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {joinRefusalMessage(view.reason)}
        </p>
      )}

      <Link href="/leagues" className="text-sm underline underline-offset-4 opacity-70">
        Your leagues
      </Link>
    </PageShell>
  )
}

/**
 * The same page for a code that is the wrong shape and for a code no league holds.
 * Telling them apart would say which guesses were well formed.
 */
function NoSuchCode() {
  return (
    <PageShell width="narrow" centred>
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
    </PageShell>
  )
}
