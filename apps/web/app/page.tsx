import { config } from '@movie-league/core'

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 px-5 py-12">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Movie League</h1>
        <p className="mt-2 text-base opacity-70">Music League, but for films.</p>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <dt className="opacity-60">League size</dt>
        <dd className="text-right tabular-nums">
          {config.minLeagueSize}&ndash;{config.maxLeagueSize}
        </dd>
        <dt className="opacity-60">Season length</dt>
        <dd className="text-right tabular-nums">
          {config.minSeasonRounds}&ndash;{config.maxSeasonRounds} rounds
        </dd>
        <dt className="opacity-60">Films per round</dt>
        <dd className="text-right tabular-nums">{config.minSubmissionsPerRound} minimum</dd>
      </dl>

      <p className="text-xs opacity-50">
        Milestone M0 &mdash; toolchain only. Sign-in arrives at M1.
      </p>
    </main>
  )
}
