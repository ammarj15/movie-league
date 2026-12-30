'use client'

/* eslint-disable @next/next/no-img-element */

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { ApiError, del, send } from '@/lib/client/api'

/**
 * How long the member has to stop typing before we ask TMDB.
 *
 * Beta asked for results while typing, and the naive version of that is one request per
 * keystroke: "collateral" is eleven, of which ten are thrown away. 300ms is the pause
 * between words rather than between letters, so a whole title costs one or two requests
 * -- which matters because this proxy sits on our TMDB rate limit, shared by everyone
 * in every league, and because `max: 1` means our own requests queue behind each other.
 */
const searchDebounceMs = 300

/**
 * Below this, searching is not useful enough to be worth a round trip: "h" matches
 * several thousand films and ranks them by TMDB's popularity, which is a list of
 * blockbusters rather than an answer. The member is still typing a title.
 */
const minQueryLength = 2

/** TMDB's image CDN. Public, and useless without a film path -- no key is involved. */
const posterUrl = (path: string | null): string | null =>
  path === null ? null : `https://image.tmdb.org/t/p/w154${path}`

interface FilmView {
  tmdbId: number
  title: string
  releaseYear: number | null
  overview: string
  posterPath: string | null
  director: string | null
  leadActor: string | null
}

interface SearchResult {
  tmdbId: number
  title: string
  releaseYear: number | null
  overview: string
  posterPath: string | null
  alreadyPlayed: boolean
}

interface Overlap {
  kind: 'director' | 'lead_actor' | 'collection'
  value: string
}

export interface RoundSubmissionView {
  id: string
  submissionCount: number
  activeMembers: number
  mySubmission: { tmdbId: number; film: FilmView } | null
}

/**
 * Searching for a film and picking one, which is the whole of a member's job while a
 * round is `submitting`.
 *
 * The overlap warning is a **click-through**, as SPEC.md requires: the API refuses the
 * first attempt and sends back what the overlap is, and pressing the confirm button
 * sends the same pick again with `acknowledgeOverlap`. Nothing is written until then,
 * so backing out really does leave the round untouched.
 *
 * Note what the warning says and does not say. It names the shared director, actor or
 * collection and never the film or the member -- the lineup is hidden until submissions
 * close, and SPEC.md § Visibility rule 2 makes that a security property rather than a
 * surprise worth preserving.
 */
export function SubmissionPanel({ round }: { round: RoundSubmissionView }) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<{ film: SearchResult; overlaps: Overlap[] } | null>(null)

  /**
   * The last answer, and the query it was an answer TO.
   *
   * Carrying the query is what lets everything below be derived rather than cleared,
   * and that is not a style preference: the lint rule this file is under -- React's own
   * `set-state-in-effect` -- refuses a `setResults(null)` inside the debounce effect,
   * and it is right to. State that has to be reset whenever another piece of state
   * changes was never independent state. Tag the answer with its question instead and
   * the stale case answers itself.
   */
  const [answer, setAnswer] = useState<{
    query: string
    results: SearchResult[] | null
    error: string | null
  } | null>(null)

  // Only the newest search may write to the list. Without this, a slow "he" landing
  // after a fast "heat" replaces the right answers with stale ones. It mattered when
  // searching was a button; now that every pause in typing starts one, it is the
  // difference between a working list and a flickering one.
  const searchId = useRef(0)

  const waiting = round.activeMembers - round.submissionCount

  const typed = query.trim()
  const tooShort = typed.length < minQueryLength
  // Derived, all three. `answer.query !== typed` means the member has typed on since
  // this answer was asked for, so it describes a different question and must not be
  // shown -- which is also exactly the state the UI should call "searching".
  const current = answer?.query === typed ? answer : null
  const results = tooShort ? null : (current?.results ?? null)
  const searchError = tooShort ? null : (current?.error ?? null)
  const searching = !tooShort && current === null

  const runSearch = async (forQuery: string, mine: number, signal: AbortSignal) => {
    try {
      const body = await send<{ results: SearchResult[] }>(
        `/api/rounds/${round.id}/search?q=${encodeURIComponent(forQuery)}`,
        'GET',
        undefined,
        signal,
      )
      if (mine === searchId.current) {
        setAnswer({ query: forQuery, results: body.results, error: null })
      }
    } catch (caught) {
      // An abort is this component cancelling itself, not a failure the member has any
      // use for hearing about. Without this check every keystroke would paint an error
      // under the box for the 300ms before the next one replaces it.
      if (signal.aborted || mine !== searchId.current) return
      setAnswer({
        query: forQuery,
        results: null,
        error: caught instanceof Error ? caught.message : 'Could not search for films.',
      })
    }
  }

  /**
   * Search as the member types, which is the whole of beta's fifth finding: pressing a
   * button to see films is a step nobody expects from a search box in 2026.
   *
   * The debounce lives here rather than around the input's `onChange` so the timer is
   * keyed to the *query* and not to the event: a query the member types, deletes and
   * retypes inside 300ms costs one request, and the cleanup below cancels the rest.
   * The effect sets no state of its own -- see `answer` above for why that matters.
   */
  useEffect(() => {
    if (tooShort) return

    const controller = new AbortController()
    const mine = ++searchId.current
    const timer = setTimeout(() => {
      void runSearch(typed, mine, controller.signal)
    }, searchDebounceMs)

    // Both, and in this order. Clearing the timer covers a keystroke inside the
    // debounce window; aborting covers one after the request has already left, which
    // is most of them on a slow connection.
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
    // `runSearch` is deliberately absent: it closes over nothing that changes but
    // `round.id`, which is listed, and including it would re-run the effect on every
    // render -- a new request per keystroke, which is the thing the debounce is for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, tooShort, round.id])

  const pick = async (film: SearchResult, acknowledgeOverlap = false) => {
    setBusy(true)
    setError(null)
    try {
      await send(`/api/rounds/${round.id}/submission`, 'PUT', {
        tmdbId: film.tmdbId,
        ...(acknowledgeOverlap ? { acknowledgeOverlap: true } : {}),
      })
      setPending(null)
      // Clearing the query is now all it takes: the list is derived from whether the
      // last answer still matches what is in the box, so an empty box has no results
      // by construction. `setAnswer(null)` as well would be belt and braces over a
      // thing that cannot happen.
      setQuery('')
      router.refresh()
    } catch (caught) {
      // The one refusal that is a question rather than an answer. Everything else is
      // a sentence the member needs to read and act on themselves.
      if (caught instanceof ApiError && caught.reason === 'overlap_warning') {
        setPending({ film, overlaps: overlapsFrom(caught) })
      } else {
        setError(caught instanceof Error ? caught.message : 'Could not submit that film.')
      }
    } finally {
      setBusy(false)
    }
  }

  const withdraw = async () => {
    if (!window.confirm('Take your film back out of this round?')) return
    setBusy(true)
    setError(null)
    try {
      await del(`/api/rounds/${round.id}/submission`)
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not withdraw your film.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="border-ink/15 flex flex-col gap-3 rounded-xl border p-4">
        <h2 className="text-base font-medium">Your film</h2>

        {round.mySubmission ? (
          <>
            <FilmSummary film={round.mySubmission.film} />
            <p className="text-sm opacity-70">
              You can change this until submissions close
              {waiting > 0
                ? `, and ${waiting} ${waiting === 1 ? 'member has' : 'members have'} still to pick.`
                : '.'}
            </p>
            <button
              type="button"
              onClick={withdraw}
              disabled={busy}
              className="border-ink/20 min-h-12 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
            >
              Withdraw my film
            </button>
          </>
        ) : (
          <p className="text-sm opacity-70">
            You have not picked a film yet. {round.submissionCount} of {round.activeMembers}{' '}
            {round.submissionCount === 1 ? 'film is' : 'films are'} in.
          </p>
        )}
      </div>

      {/*
        Still a form, with nothing to submit. The effect above does the searching, so
        the only job left here is to swallow Enter: a lone input inside no form at all
        is fine, but a phone's "go" key on a bare input in a page that has other forms
        is a reload waiting to happen. `onSubmit` preventing default is what stops it.
      */}
      <form onSubmit={(event) => event.preventDefault()} className="flex flex-col gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-sm opacity-70">Search for a film</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="heat"
            // `search` so phone keyboards offer a search key rather than a return key.
            type="search"
            autoComplete="off"
            className="border-ink/20 min-h-12 rounded-lg border px-3 text-base"
          />
        </label>

        {/*
          `aria-live="polite"` because the results now arrive without anybody pressing
          anything. A sighted member sees the list appear; a screen reader otherwise
          gets no announcement at all, since nothing took focus and nothing was
          submitted. Polite rather than assertive: it should wait its turn behind
          whatever the member is reading, and it will be superseded in 300ms anyway.
        */}
        <p aria-live="polite" className="min-h-5 text-xs opacity-60">
          {tooShort
            ? `Type at least ${minQueryLength} letters of a title.`
            : searching
              ? 'Searching TMDB…'
              : searchError
                ? ''
                : `${results?.length ?? 0} ${results?.length === 1 ? 'film' : 'films'} found.`}
        </p>
      </form>

      {/*
        The answer to pressing a result goes HERE, directly under the search box, and
        not after the list. TMDB returns twenty results: with the warning below them, a
        member who picked the first one saw the page sit there doing nothing, and the
        thing it was waiting for was a screen and a half further down. Found by driving
        the real UI; no test could have seen it, which is the third bug of this shape
        after M1's "you are the member" and M4's dead commissioner buttons.
      */}
      {pending && (
        <div
          role="alertdialog"
          aria-label="Overlap warning"
          className="border-ink/30 flex flex-col gap-3 rounded-xl border p-4"
        >
          <p className="text-base">
            Heads up — {describe(pending.overlaps)}. You can still pick {pending.film.title}.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void pick(pending.film, true)}
              disabled={busy}
              className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
            >
              Pick it anyway
            </button>
            <button
              type="button"
              onClick={() => setPending(null)}
              disabled={busy}
              className="border-ink/20 min-h-12 flex-1 rounded-lg border px-4 text-base font-medium disabled:opacity-50"
            >
              Choose another
            </button>
          </div>
        </div>
      )}

      {/*
        Two alerts, not one. `error` is something the member DID -- picking a film,
        withdrawing one -- and `searchError` is something that happened while they
        typed. Folding them into one state meant a failed search wiped the message
        explaining why the pick before it was refused, which is the message they were
        in the middle of acting on.
      */}
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {searchError && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {searchError}
        </p>
      )}

      {results !== null && results.length === 0 && (
        <p className="text-sm opacity-70">Nothing matched that. Try another spelling.</p>
      )}

      {results !== null && results.length > 0 && (
        <ul className="flex flex-col gap-2">
          {results.map((film) => (
            <li key={film.tmdbId}>
              <button
                type="button"
                onClick={() => void pick(film)}
                disabled={busy || film.alreadyPlayed}
                className="border-ink/15 flex min-h-12 w-full items-start gap-3 rounded-xl border p-3 text-left disabled:opacity-50"
              >
                <Poster path={film.posterPath} title={film.title} />
                <span className="flex flex-col gap-1">
                  <span className="text-base font-medium">
                    {film.title}
                    {film.releaseYear !== null && (
                      <span className="opacity-60"> ({film.releaseYear})</span>
                    )}
                  </span>
                  {film.alreadyPlayed ? (
                    <span className="text-sm opacity-70">
                      This league has played this one before.
                    </span>
                  ) : (
                    <span className="line-clamp-3 text-sm opacity-70">{film.overview}</span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function FilmSummary({ film }: { film: FilmView }) {
  return (
    <div className="flex items-start gap-3">
      <Poster path={film.posterPath} title={film.title} />
      <div className="flex flex-col gap-1">
        <p className="text-base font-medium">
          {film.title}
          {film.releaseYear !== null && <span className="opacity-60"> ({film.releaseYear})</span>}
        </p>
        {film.director && <p className="text-sm opacity-70">Directed by {film.director}</p>}
      </div>
    </div>
  )
}

function Poster({ path, title }: { path: string | null; title: string }) {
  const url = posterUrl(path)
  if (!url) {
    return <span aria-hidden className="bg-ink/10 h-[69px] w-[46px] shrink-0 rounded" />
  }

  return (
    <img
      src={url}
      alt={`Poster for ${title}`}
      width={46}
      height={69}
      loading="lazy"
      className="h-[69px] w-[46px] shrink-0 rounded object-cover"
    />
  )
}

/** The same sentence the API sends, rebuilt here so the dialog reads as one phrase. */
const describe = (overlaps: readonly Overlap[]): string =>
  overlaps
    .map((overlap) => {
      if (overlap.kind === 'director')
        return `another film in this round is also by ${overlap.value}`
      if (overlap.kind === 'lead_actor')
        return `another film in this round also stars ${overlap.value}`
      return `another film in this round is from ${overlap.value}`
    })
    .join(', and ')

/** The overlaps the API attached to its refusal, or none if it sent something else. */
function overlapsFrom(error: ApiError): Overlap[] {
  return Array.isArray(error.details?.overlaps) ? (error.details.overlaps as Overlap[]) : []
}
