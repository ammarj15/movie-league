import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import { getProfile, listLeaguesForUser } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { PageShell } from '@/app/shell'
import { Bar, ListSkeleton, Loading } from '@/app/skeleton'
import { CreateLeagueForm } from './create-league-form'
import { DisplayNameForm } from './display-name-form'

/**
 * Reads through the same query layer the API route uses, rather than fetching our own
 * HTTP endpoint with the cookie forwarded. The architecture rule is that league logic
 * lives in packages/core and packages/db and never in a component or a handler -- which
 * this obeys: the page renders rows, it does not decide anything. The API exists so a
 * mobile client has the same capabilities, not so the web app has to make a round trip
 * to its own server to read a list.
 *
 * The heading and the create form are here, and the list is suspended behind them: a
 * member arriving with nothing to do but make a league should not wait on a query whose
 * answer is "none" to be offered the form.
 */
export default async function LeaguesPage() {
  const userId = await getSessionUserId()
  if (!userId) redirect('/sign-in')

  return (
    <PageShell>
      <h1 className="text-2xl font-semibold tracking-tight">Your leagues</h1>

      <Suspense
        fallback={
          <Loading>
            <ListSkeleton rows={2} />
          </Loading>
        }
      >
        <Leagues userId={userId} />
      </Suspense>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-medium">Start a new league</h2>
        <CreateLeagueForm />
      </section>

      <Suspense
        fallback={
          <Loading>
            <div className="flex flex-col gap-3">
              <Bar className="h-5 w-24" />
              <Bar className="h-12 w-full" />
            </div>
          </Loading>
        }
      >
        <YourName userId={userId} />
      </Suspense>
    </PageShell>
  )
}

/**
 * Last on the page, and last in the source order, which is the same thing here: it is a
 * setting, read once and changed rarely, and the two things above it are why anyone came.
 *
 * `null` when the profile is missing rather than an empty form. A session with no
 * profile row cannot happen -- verifying a code ensures one -- and if it somehow did,
 * every other page would already be broken in a louder way than this one.
 */
async function YourName({ userId }: { userId: string }) {
  const profile = await getProfile(getDb(), userId)
  if (!profile) return null

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-medium">Your name</h2>
      <p className="text-sm opacity-70">
        What every roster, leaderboard and results table calls you — including rounds that have
        already finished.
      </p>
      <DisplayNameForm current={profile.displayName} />
    </section>
  )
}

async function Leagues({ userId }: { userId: string }) {
  const leagues = await listLeaguesForUser(getDb(), userId)

  if (leagues.length === 0) {
    return (
      <p className="text-sm opacity-70">
        You are not in a league yet. Create one, then invite three to four friends.
      </p>
    )
  }

  return (
    <ul className="flex flex-col gap-2">
      {leagues.map((league) => (
        <li key={league.id}>
          <Link
            href={`/leagues/${league.id}`}
            className="border-ink/15 flex min-h-12 items-center justify-between gap-3 rounded-lg border px-4 py-3"
          >
            <span className="font-medium">{league.name}</span>
            <span className="text-sm whitespace-nowrap opacity-60 tabular-nums">
              {league.memberCount} of {league.maxMembers}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
