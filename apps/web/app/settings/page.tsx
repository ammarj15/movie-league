import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getProfile } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { PageShell } from '@/app/shell'
import { DisplayNameForm } from '@/app/leagues/display-name-form'

/**
 * Everything about you rather than about a league, which so far is one field.
 *
 * It had been at the bottom of `/leagues`, under the create-a-league form, which is
 * where beta found it: a member looking for "where do I change my name" went to the
 * gear in the corner, and before beta there was no gear and nothing in the corner. A
 * page of its own rather than a panel inside the menu, because a text input in a 224px
 * dropdown is worse on a phone than a tap to a page that has the width for it.
 *
 * Signing out lives in the header menu and is deliberately NOT repeated here. Two
 * buttons that end your session, a scroll apart, is the duplication M10 found with the
 * member count and M11 found with the round-chat placeholder.
 */
export default async function SettingsPage() {
  const userId = await getSessionUserId()
  if (!userId) redirect('/sign-in?next=/settings')

  const profile = await getProfile(getDb(), userId)
  // A session with no profile row cannot happen -- verifying a code ensures one -- and
  // if it somehow did, this page has nothing to render and `/leagues` is the way back.
  if (!profile) redirect('/leagues')

  return (
    <PageShell>
      <div>
        <Link href="/leagues" className="text-sm underline underline-offset-4 opacity-70">
          Your leagues
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">Settings</h1>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-medium">Your name</h2>
        <p className="text-sm opacity-70">
          What every roster, leaderboard and results table calls you — including rounds that have
          already finished.
        </p>
        <DisplayNameForm current={profile.displayName} />
      </section>
    </PageShell>
  )
}
