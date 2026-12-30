import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import { listLeaguesForUser } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { PageShell } from '@/app/shell'
import { ListSkeleton, Loading } from '@/app/skeleton'
import { CreateLeagueForm } from './create-league-form'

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

      {/*
        The other half of "how do I get into a league", and missing until beta. `/join`
        and `/join/[code]` have worked since M3; nothing linked to them, so a member
        holding a code had nowhere to type it. It is also in the header menu, which is
        where somebody already in a league will look -- this is for the page a member
        with no leagues lands on, where it is the only thing they can do.
      */}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-medium">Been invited to one?</h2>
        <Link
          href="/join"
          className="border-ink/20 flex min-h-12 items-center justify-center rounded-lg border px-4 text-base font-medium"
        >
          Join a league with a code
        </Link>
      </section>
    </PageShell>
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
