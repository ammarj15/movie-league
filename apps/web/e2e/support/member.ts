/**
 * A signed-in person, with a browser of their own.
 *
 * Every spec here is about more than one member -- a league needs three before a season
 * can start, and "submitters stay hidden" is a sentence about what *somebody else* can
 * see. Playwright gives a test one page; this gives it as many as the league has, each
 * in its own context, so the sessions cannot bleed into one another.
 *
 * **Both halves of a member are real.** `page` drives the browser; `page.request` is an
 * HTTP client sharing that browser's cookie jar, so a call made through it is the same
 * authenticated call the page's own `fetch` would make. The flows PLAN.md M10 names are
 * driven through the UI. Bulk work that is not what a spec is about -- eighteen
 * submissions across a season -- goes through the API, which is the client a mobile app
 * would use and is no less end-to-end for not being clicked.
 */

import {
  expect,
  type APIResponse,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test'
import { inviteCodeAlphabet, inviteCodeLength } from '@movie-league/core'
import { signInCode } from '../fixtures/gotrue'
import type { CatalogueFilm } from '../fixtures/catalogue'

export interface Member {
  readonly email: string
  readonly displayName: string
  readonly page: Page
  close(): Promise<void>
}

/**
 * Open a browser, sign in, and come back when the session is live.
 *
 * The sign-in is driven through the real form -- email, code, display name -- because
 * it is one of the flows M10 is asked to cover, and because every later request in the
 * test rides on the cookie it sets.
 */
export async function signIn(
  browser: Browser,
  baseUrl: string,
  email: string,
  displayName: string,
  options: { landOn?: string; context?: BrowserContextOptions } = {},
): Promise<Member> {
  // `browser.newContext()` here *does* pick up the project's `use` block -- checked, not
  // assumed -- so a member signed in with no override is at the 375px viewport every
  // other spec runs at. `options.context` is for `responsive.spec.ts`, which is the one
  // spec whose subject is the viewport and therefore the one that has to set its own.
  const context = await browser.newContext({ baseURL: baseUrl, ...options.context })
  const page = await context.newPage()
  await blockPosterRequests(page)

  await page.goto(options.landOn ?? '/sign-in')

  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send me a code' }).click()

  await page.getByLabel('Sign-in code').fill(signInCode)
  await page.getByRole('button', { name: 'Sign in' }).click()

  // Whichever lands first: the name step, for an address the server has never seen, or
  // the destination, for one that already has a profile. `needsDisplayName` is the
  // server's answer and not something a test may assume.
  //
  // Raced rather than asked. `isVisible()` resolves immediately against the DOM as it
  // is *now*, and straight after the click the verify request is still in flight -- so
  // it answered "no name step" every single time, and every sign-in then sat waiting
  // for a navigation that was never going to happen.
  //
  // **Raced on the step's prompt, not on its field.** `Display name` labels a field on
  // `/settings` as well -- the one that changes a name afterwards -- so racing the
  // field against the navigation lets a member who was never asked resolve this as
  // "asked", one render after landing. It would then type their name into a settings
  // form and wait for a Continue button that is not on that page. The prompt belongs
  // to the sign-in form alone.
  const nameStep = page.getByText('What should the league call you?')
  const nameField = page.getByLabel('Display name')
  let askedForAName = false

  await Promise.race([
    nameStep
      .waitFor({ state: 'visible' })
      .then(() => {
        askedForAName = true
      })
      .catch(() => {}),
    page.waitForURL(hasLeftSignIn).catch(() => {}),
  ])

  if (askedForAName) {
    await nameField.fill(displayName)
    await page.getByRole('button', { name: 'Continue' }).click()
  }

  await page.waitForURL(hasLeftSignIn)

  return { email, displayName, page, close: () => context.close() }
}

const hasLeftSignIn = (url: URL) => !url.pathname.startsWith('/sign-in')

/**
 * The message a page is showing its reader.
 *
 * Scoped to `<main>`, because Next renders a `role="alert"` route announcer of its own
 * into every page and `getByRole('alert')` alone is therefore always ambiguous.
 */
export const alert = (page: Page) => page.locator('main').getByRole('alert')

/**
 * The roster, as a locator to scope a name against.
 *
 * Needed because a display name is not unique on the league page: the commissioner's
 * hand-over control is a `<select>` listing every other member, so a bare
 * `getByText('Bruno')` matches the roster row **and** an `<option>`. Scoping says which
 * one the assertion is about, which is the roster every time.
 */
export const roster = (page: Page) =>
  page.locator('section').filter({ has: page.getByRole('heading', { name: 'Members' }) })

/**
 * Posters come from TMDB's image CDN, which is a real host and is not faked.
 *
 * Aborting them keeps the suite working with no network at all, and keeps a run from
 * waiting on a few dozen images nothing asserts against. The `src` is still rendered,
 * so a spec can check the right poster path was chosen; only the fetch is refused.
 */
export async function blockPosterRequests(page: Page): Promise<void> {
  await page.route('https://image.tmdb.org/**', (route) => route.abort())
}

/** Make a league through the form, and come back with its id and invite code. */
export async function createLeague(
  member: Member,
  name: string,
): Promise<{ id: string; inviteCode: string }> {
  const { page } = member

  await page.goto('/leagues')
  await page.getByLabel('League name').fill(name)
  await page.getByRole('button', { name: 'Create league' }).click()

  await page.getByRole('link', { name }).click()
  await page.waitForURL(/\/leagues\/[0-9a-f-]{36}$/u)

  const id = new URL(page.url()).pathname.split('/').pop() ?? ''

  // Found by its shape rather than by a class name: the code is six characters from
  // core's own unambiguous alphabet, and asking for that keeps the selector tied to the
  // rule instead of to a Tailwind utility a redesign would quietly rename.
  const code = new RegExp(`^[${inviteCodeAlphabet}]{${inviteCodeLength}}$`, 'u')
  const inviteCode = (await page.getByText(code).innerText()).trim()

  expect(inviteCode).toMatch(code)
  return { id, inviteCode }
}

/** Follow an invite link and accept it. */
export async function joinLeague(member: Member, inviteCode: string): Promise<void> {
  await member.page.goto(`/join/${inviteCode}`)
  await member.page.getByRole('button', { name: 'Join this league' }).click()
  await member.page.waitForURL(/\/leagues\/[0-9a-f-]{36}$/u)
}

/**
 * Start a season from the commissioner's own page.
 *
 * The confirm dialog is accepted rather than suppressed: Playwright dismisses dialogs
 * by default, which would make the button look broken. What the member sees before
 * agreeing -- "the roster of this league is fixed until it ends" -- is part of the flow.
 */
export async function startSeason(
  commissioner: Member,
  leagueId: string,
  options: { rounds: number; prompt: string; dropLowest?: boolean },
): Promise<void> {
  const { page } = commissioner

  await page.goto(`/leagues/${leagueId}`)
  await page.getByLabel('Rounds').selectOption(String(options.rounds))
  if (options.dropLowest === false) {
    await page.getByRole('checkbox', { name: /Drop each player/u }).uncheck()
  }
  // `Round 1`, not `Prompt for round 1`: the form takes a prompt per planned round now,
  // so the field is one of six and the fieldset above them carries the word "Prompts".
  // `exact` because `getByLabel` matches substrings, and "Round 1" is a prefix of
  // nothing here but would be of "Round 10" in a longer season than SPEC.md allows.
  await page.getByLabel('Round 1', { exact: true }).fill(options.prompt)

  page.once('dialog', (dialog) => void dialog.accept())
  await page.getByRole('button', { name: 'Start the season' }).click()

  await expect(page.getByRole('heading', { name: /^Round 1/u })).toBeVisible()
}

/**
 * Write a round's prompt, which is what opens it.
 *
 * Every round after the first starts `scheduled` rather than `submitting`, because
 * phase derives from *prompt presence* before it derives from anything about time --
 * SPEC.md § "Phase is derived, not stored". A season is therefore not a thing that runs
 * itself: the commissioner has to say what each round is about, and the scheduler's
 * `prompt_needed` mail exists to remind them.
 */
export async function setPrompt(commissioner: Member, roundId: string, prompt: string) {
  await json(commissioner.page.request.patch(`/api/rounds/${roundId}`, { data: { prompt } }))
}

/** The round the league is on, as the API reports it to this member. */
export async function currentRound(
  member: Member,
  leagueId: string,
): Promise<{ id: string; index: number; phase: string }> {
  const body = (await json(member.page.request.get(`/api/leagues/${leagueId}`))) as {
    currentRound: { id: string; index: number; phase: string } | null
  }

  if (!body.currentRound) throw new Error(`league ${leagueId} has no current round`)
  return body.currentRound
}

/**
 * Pick a film through the API.
 *
 * `acknowledgeOverlap` is not sent: everything in `catalogue.plain` is chosen so that
 * no warning can fire, and a spec that silently acknowledged one would hide a real
 * change in the overlap rule behind a season that still passed.
 */
export async function submitFilm(member: Member, roundId: string, film: CatalogueFilm) {
  await json(
    member.page.request.put(`/api/rounds/${roundId}/submission`, {
      data: { tmdbId: film.tmdbId },
    }),
  )
}

/** The lineup as this member may see it: submission ids and titles, in served order. */
export async function lineup(
  member: Member,
  roundId: string,
): Promise<{ submissionId: string; title: string; mine: boolean }[]> {
  // `{ round: ... }`, not the round itself: every route in this API answers with a
  // named key, so a client reading the top level gets `undefined` and no explanation.
  const body = (await json(member.page.request.get(`/api/rounds/${roundId}`))) as {
    round: { lineup: { submissionId: string; film: { title: string }; mine: boolean }[] | null }
  }

  return (body.round.lineup ?? []).map((entry) => ({
    submissionId: entry.submissionId,
    title: entry.film.title,
    mine: entry.mine,
  }))
}

/** Mark a film watched, with the reaction SPEC.md § Watch makes inseparable from it. */
export async function markWatched(
  member: Member,
  roundId: string,
  submissionId: string,
  reaction: string,
) {
  await json(
    member.page.request.put(`/api/rounds/${roundId}/watches/${submissionId}`, {
      data: { reaction },
    }),
  )
}

/** Rank the given submissions 1..n. Anything omitted is a skip, and costs. */
export async function castBallot(member: Member, roundId: string, submissionIds: string[]) {
  await json(
    member.page.request.put(`/api/rounds/${roundId}/ballot`, {
      data: {
        ranking: submissionIds.map((submissionId, index) => ({ submissionId, rank: index + 1 })),
      },
    }),
  )
}

/**
 * Unwrap a response, and fail with what the server actually said.
 *
 * Playwright's own message for a failed request is the status and the URL. The API
 * answers refusals with a `reason` and a sentence, and that sentence is almost always
 * the explanation -- "the round is not taking films", "you have already voted".
 */
export async function json(pending: Promise<APIResponse>): Promise<unknown> {
  const response = await pending
  const body: unknown = await response.json().catch(() => null)

  if (!response.ok()) {
    const detail = typeof body === 'object' && body !== null ? JSON.stringify(body) : '(no body)'
    throw new Error(`${response.url()} -> ${response.status()} ${detail}`)
  }

  return body
}
