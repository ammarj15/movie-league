'use client'

/* eslint-disable @next/next/no-img-element */

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { reactionMaxLength } from '@movie-league/core'
import { ApiError, send } from '@/lib/client/api'
import { ReactionField, reactionLength } from './reaction-field'

/**
 * TMDB's image CDN. Public, and useless without a film path -- no key is involved.
 *
 * w154 because the card renders the poster at 92px wide: w342 is the next size up and
 * four of them is most of a megabyte on a phone, for pixels nobody can see.
 */
const posterUrl = (path: string | null): string | null =>
  path === null ? null : `https://image.tmdb.org/t/p/w154${path}`

export interface LineupFilmView {
  submissionId: string
  film: {
    tmdbId: number
    title: string
    releaseYear: number | null
    runtime: number | null
    overview: string
    posterPath: string | null
    director: string | null
    topCast: readonly string[]
    collectionName: string | null
    trailerKey: string | null
  }
  mine: boolean
  myReaction: string | null
  submittedBy: { userId: string; displayName: string } | null
  reactions: readonly { userId: string; displayName: string; reaction: string }[] | null
}

interface Providers {
  region: string
  link: string | null
  stream: string[]
  rent: string[]
  buy: string[]
}

/**
 * The revealed lineup: every film in the round, and nothing about who picked them.
 *
 * SPEC.md § Watch. The page is handed a lineup the API has already redacted -- see
 * `lib/api/watching.ts` -- so there is no rule in this file beyond rendering what
 * arrived. `submittedBy` and `reactions` are null until the round finalises, and the
 * card shows them only when they are not.
 *
 * Mobile first: one column of cards, every control at least 48px tall, and the poster
 * at w154 so a 375px screen is not downloading a 780px image per film.
 */
export function Lineup({
  roundId,
  films,
  canReact,
  revealed,
  columns,
}: {
  roundId: string
  films: readonly LineupFilmView[]
  /** Whether reactions can still be written -- `watching` and `voting`, and no later. */
  canReact: boolean
  /**
   * Whether the round has finalised, so the names are out.
   *
   * Passed rather than inferred from the first entry's `submittedBy`. The inference
   * is correct today only because a visible lineup always holds at least three films,
   * which is a fact about the submission minimum and not about this component.
   */
  revealed: boolean
  /**
   * Whether the lineup has the page's width to itself.
   *
   * `beside` is the round page's two-column layout, where this sits in half of it; the
   * column there is narrower than the whole shell is on a tablet, so the two-up that
   * fits 768 would not fit it.
   */
  columns: 'alone' | 'beside'
}) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-medium">The lineup</h2>
        <p className="mt-1 text-sm opacity-70">
          {films.length} {films.length === 1 ? 'film' : 'films'}
          {revealed ? '.' : ' — who picked what stays hidden until the round finishes.'}
        </p>
      </div>

      {/*
        One card per row on a phone and two across the middle band, whatever else is on
        the page. At `lg` it depends on whether anything else is: three across when the
        films have the width, one when they are in half of it.

        A grid rather than a flex column because the cards are different heights, and a
        grid row is as tall as its tallest cell -- which is what keeps the rows level
        instead of letting a long synopsis stagger the one beside it.
      */}
      <ul
        className={`grid gap-4 sm:grid-cols-2 ${
          columns === 'alone' ? 'lg:grid-cols-3' : 'lg:grid-cols-1'
        }`}
      >
        {films.map((entry) => (
          <li key={entry.submissionId}>
            <FilmCard roundId={roundId} entry={entry} canReact={canReact} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function FilmCard({
  roundId,
  entry,
  canReact,
}: {
  roundId: string
  entry: LineupFilmView
  canReact: boolean
}) {
  const router = useRouter()
  const { film } = entry

  const [editing, setEditing] = useState(false)
  const [reaction, setReaction] = useState(entry.myReaction ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [providers, setProviders] = useState<Providers | null | 'none'>(null)
  const [loadingProviders, setLoadingProviders] = useState(false)

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await send(`/api/rounds/${roundId}/watches/${entry.submissionId}`, 'PUT', { reaction })
      setEditing(false)
      router.refresh()
    } catch (caught) {
      setError(
        caught instanceof ApiError ? caught.message : 'Could not save what you said about this.',
      )
    } finally {
      setBusy(false)
    }
  }

  const loadProviders = async () => {
    setLoadingProviders(true)
    setError(null)
    try {
      const body = await send<{ providers: Providers | null }>(
        `/api/rounds/${roundId}/films/${film.tmdbId}/providers?region=${regionOfThisBrowser()}`,
        'GET',
      )
      setProviders(body.providers ?? 'none')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not look up where to watch it.')
    } finally {
      setLoadingProviders(false)
    }
  }

  return (
    <article className="border-ink/15 flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex items-start gap-3">
        <Poster path={film.posterPath} title={film.title} />
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="text-base font-medium">
            {film.title}
            {film.releaseYear !== null && <span className="opacity-60"> ({film.releaseYear})</span>}
          </h3>
          <p className="text-sm opacity-70">
            {[
              film.director === null ? null : `Directed by ${film.director}`,
              runtimeLabel(film.runtime),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {film.topCast.length > 0 && (
            <p className="text-sm opacity-70">With {film.topCast.join(', ')}</p>
          )}
          {film.collectionName !== null && (
            <p className="text-xs opacity-50">{film.collectionName}</p>
          )}
        </div>
      </div>

      {film.overview.length > 0 && <p className="text-sm opacity-80">{film.overview}</p>}

      <div className="flex flex-wrap gap-2">
        {film.trailerKey !== null && (
          <a
            href={`https://www.youtube.com/watch?v=${film.trailerKey}`}
            target="_blank"
            // noreferrer as well as noopener: the trailer is a link off our own site
            // and YouTube has no business being told which round page it came from.
            rel="noopener noreferrer"
            className="border-ink/20 flex min-h-12 flex-1 items-center justify-center rounded-lg border px-4 text-base font-medium"
          >
            Watch the trailer
          </a>
        )}
        {providers === null && (
          <button
            type="button"
            onClick={() => void loadProviders()}
            disabled={loadingProviders}
            className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
          >
            {loadingProviders ? 'Looking…' : 'Where to watch'}
          </button>
        )}
      </div>

      {providers !== null && <WhereToWatch providers={providers} />}

      {entry.mine ? (
        // Your own film needs no watch control: you picked it, and SPEC's reason for
        // a reaction -- saying you have seen it -- cannot apply.
        <p className="text-sm opacity-70">This one is yours.</p>
      ) : (
        // Only while the reactions are still private. Once they are revealed the list
        // below includes the caller's own, and the live run printed it twice: "You
        // watched this -- ..." and then "ammar -- ..." two lines later.
        entry.reactions === null && (
          <WatchControl
            entry={entry}
            canReact={canReact}
            editing={editing}
            reaction={reaction}
            busy={busy}
            onEdit={() => {
              setReaction(entry.myReaction ?? '')
              setEditing(true)
            }}
            onCancel={() => setEditing(false)}
            onChange={setReaction}
            onSubmit={save}
          />
        )
      )}

      {entry.submittedBy !== null && (
        <p className="text-sm">
          Picked by <span className="font-medium">{entry.submittedBy.displayName}</span>.
        </p>
      )}

      {entry.reactions !== null && entry.reactions.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {entry.reactions.map((said) => (
            <li key={said.userId}>
              <span className="font-medium">{said.displayName}</span>
              <span className="opacity-80"> — {said.reaction}</span>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </article>
  )
}

/**
 * Marking a film watched, which SPEC.md § Watch step 3 makes inseparable from saying
 * something about it: "Marking a film watched requires a one-line reaction."
 *
 * So there is no bare tick. The button opens the line, and saving the line is what
 * records the watch -- which is also why the placeholder is SPEC's own sentence rather
 * than wording invented here.
 */
function WatchControl({
  entry,
  canReact,
  editing,
  reaction,
  busy,
  onEdit,
  onCancel,
  onChange,
  onSubmit,
}: {
  entry: LineupFilmView
  canReact: boolean
  editing: boolean
  reaction: string
  busy: boolean
  onEdit: () => void
  onCancel: () => void
  onChange: (value: string) => void
  onSubmit: (event: React.FormEvent) => void
}) {
  // Code points, the same unit `validateReaction` counts in, so a two-unit emoji is
  // one character on both sides of the request.
  const written = reactionLength(reaction)
  const tooLong = written > reactionMaxLength

  if (editing) {
    return (
      <form onSubmit={onSubmit} className="flex flex-col gap-2">
        <ReactionField
          submissionId={entry.submissionId}
          value={reaction}
          onChange={onChange}
          label="What did you make of it?"
          autoFocus
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={busy || written === 0 || tooLong}
            className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Mark watched'}
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </form>
    )
  }

  if (entry.myReaction !== null) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm">
          <span className="opacity-70">You watched this — </span>
          {entry.myReaction}
        </p>
        {canReact && (
          <button
            type="button"
            onClick={onEdit}
            className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium"
          >
            Change what you said
          </button>
        )}
      </div>
    )
  }

  if (!canReact) {
    return <p className="text-sm opacity-70">You did not mark this one watched.</p>
  }

  return (
    <button
      type="button"
      onClick={onEdit}
      className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium"
    >
      Mark watched
    </button>
  )
}

/**
 * Where a film is streaming, renting or selling in the viewer's country.
 *
 * **The JustWatch line is not optional.** TMDB's terms for the watch-providers
 * endpoint say so in as many words: "In order to use this data you must attribute the
 * source of the data as JustWatch." The TMDB link beside it is the deep link their
 * docs ask us to send people to.
 */
function WhereToWatch({ providers }: { providers: Providers | 'none' }) {
  if (providers === 'none') {
    return (
      <p className="text-sm opacity-70">
        Nothing listed where you are. It may still be on disc or for sale elsewhere.
      </p>
    )
  }

  const rows: [string, readonly string[]][] = [
    ['Streaming', providers.stream],
    ['Rent', providers.rent],
    ['Buy', providers.buy],
  ]

  return (
    <div className="border-ink/10 flex flex-col gap-1 rounded-lg border p-3">
      {rows
        .filter(([, names]) => names.length > 0)
        .map(([label, names]) => (
          <p key={label} className="text-sm">
            <span className="opacity-60">{label}: </span>
            {names.join(', ')}
          </p>
        ))}
      <p className="text-xs opacity-50">
        In {providers.region}. Streaming data from JustWatch
        {providers.link !== null && (
          <>
            {' · '}
            <a
              href={providers.link}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4"
            >
              see all options
            </a>
          </>
        )}
      </p>
    </div>
  )
}

function Poster({ path, title }: { path: string | null; title: string }) {
  const url = posterUrl(path)
  if (!url) {
    return <span aria-hidden className="bg-ink/10 h-[138px] w-[92px] shrink-0 rounded" />
  }

  return (
    <img
      src={url}
      alt={`Poster for ${title}`}
      width={92}
      height={138}
      loading="lazy"
      className="h-[138px] w-[92px] shrink-0 rounded object-cover"
    />
  )
}

/** "2h 50m", the way a runtime is read aloud. Null when TMDB has no runtime. */
const runtimeLabel = (minutes: number | null): string | null => {
  if (minutes === null || minutes <= 0) return null
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest}m`
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

/**
 * The viewer's country, for the where-to-watch lookup.
 *
 * Read from the browser rather than stored: SPEC.md has no column for a member's
 * region, and a league of five can be in five countries. `en-GB` gives `GB`; a bare
 * `en` gives nothing and the API falls back to its own default.
 */
function regionOfThisBrowser(): string {
  const tag = typeof navigator === 'undefined' ? '' : navigator.language
  return /-([A-Za-z]{2})\b/u.exec(tag)?.[1]?.toUpperCase() ?? 'US'
}
