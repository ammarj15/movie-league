import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Suspense } from 'react'
import { getLeagueForMember, listSeasons, resolveCurrentRound } from '@movie-league/db'
import { getSessionUserId } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import { isUuid } from '@/lib/api/respond'
import { buildStandings } from '@/lib/api/standings'
import { PageShell } from '@/app/shell'
import { ListSkeleton, Loading } from '@/app/skeleton'
import { Leaderboard } from '../leaderboard'

/**
 * Every season this league has played, newest first.
 *
 * PLAN.md M8's "past-seasons archive". It reads through `buildStandings`, the same
 * function the league page and the API use, so a season's table cannot read one way
 * here and another there -- DECISIONS.md § "Pages read through the query layer".
 *
 * A season with no finalised round has no table, and says so rather than rendering an
 * empty one. That covers both the season that is only just under way and the one that
 * was abandoned before anybody scored.
 */
export default async function SeasonsPage({ params }: { params: Promise<{ id: string }> }) {
  const userId = await getSessionUserId()
  if (!userId) redirect('/sign-in')

  const { id } = await params
  // Checked before the query, not after it fails: Postgres rejects a malformed uuid at
  // parse time, and letting that become a 500 tells a caller their guess was at least
  // well formed.
  if (!isUuid(id)) notFound()

  const league = await getLeagueForMember(getDb(), id, userId)

  // The same answer the API gives a non-member, for the same reason: a page that
  // rendered "you are not a member of Thursday Film Club" would confirm it exists.
  if (!league) notFound()

  return (
    <PageShell>
      <div>
        <Link
          href={`/leagues/${league.id}`}
          className="text-sm underline underline-offset-4 opacity-70"
        >
          {league.name}
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">Seasons</h1>
      </div>

      {/*
        Suspended rather than awaited, so the league's name is on screen while a table
        per season is built behind it. A `loading.tsx` would do the same thing for the
        whole segment -- and would turn the `notFound()` above into a 200, because the
        response would already have been sent. See `app/skeleton.tsx`.
      */}
      <Suspense
        fallback={
          <Loading>
            <ListSkeleton />
            <ListSkeleton />
          </Loading>
        }
      >
        <Tables leagueId={league.id} />
      </Suspense>
    </PageShell>
  )
}

/** One table per season this league has played, newest first. */
async function Tables({ leagueId }: { leagueId: string }) {
  // For its side effect, as the league page's call is: a read that needs results
  // finalises a round whose voting has closed, so the archive cannot be staler than the
  // page that links to it.
  await resolveCurrentRound(getDb(), leagueId, now())

  const seasons = await listSeasons(getDb(), leagueId)
  const tables = await Promise.all(
    seasons.map(async (season) => ({
      season,
      standings: await buildStandings(getDb(), season),
    })),
  )

  if (tables.length === 0) {
    return <p className="text-sm opacity-70">This league has not played a season yet.</p>
  }

  return (
    <div className="flex flex-col gap-8">
      {tables.map(({ season, standings }) =>
        standings ? (
          <Leaderboard
            key={season.id}
            standings={standings}
            leagueId={leagueId}
            linkToArchive={false}
          />
        ) : (
          <section key={season.id} className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold">Season {season.number}</h2>
            <p className="text-sm opacity-70">
              {season.status === null
                ? 'Under way. Nothing has been scored yet.'
                : 'Ended before any round was scored.'}
            </p>
          </section>
        ),
      )}
    </div>
  )
}
