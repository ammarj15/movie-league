/**
 * PLAN.md M11: *mobile-first layout verified at 375px, 768px and 1280px.*
 *
 * Every other spec in this suite runs at 375 and asserts what a page *says*. This one
 * runs at all three widths and asserts what a page *is*: that it fits, and that above
 * `lg` it has actually rearranged rather than sitting in a 448px ribbon with 830px of
 * nothing beside it.
 *
 * **The overflow check is the valuable half.** A page that scrolls sideways on a phone
 * is the most common mobile defect there is, it is invisible in a screenshot taken at
 * desktop width, and it is trivially machine-checkable: the document may never be wider
 * than the window. Asserted element by element as well as on the document, because an
 * element 40px past the right edge inside a container that clips it is still broken --
 * it is just broken quietly.
 *
 * **The screenshots are the milestone's evidence**, not decoration. M11's verification
 * asks for screenshots at all three widths for every page, so the run writes one per
 * page per width into `e2e/.results/responsive/`.
 *
 * The round is walked through three phases rather than photographed once, because the
 * round page has three layouts and only one of them is visible while it is `watching`.
 */

import { expect, test, type Browser, type Page } from '@playwright/test'
import { anvilLight, brassHarvest, coldSignal } from '../fixtures/catalogue'
import { leagueMidSeason } from '../support/league'
import {
  castBallot,
  currentRound,
  lineup,
  markWatched,
  signIn,
  submitFilm,
} from '../support/member'
import type { Member } from '../support/member'
import { clock, readStack } from '../support/stack'

/**
 * The three widths, and what a browser at each one actually is.
 *
 * `isMobile` is not cosmetic: it switches Chromium's meta-viewport handling on, which is
 * what makes 375 a *CSS* 375 rather than a window that happens to be 375 device pixels
 * wide. Leaving it on at 1280 would be emulating a phone with a very large screen, which
 * is not a thing anybody owns.
 */
const widths = [
  { label: 'phone-375', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
  { label: 'tablet-768', viewport: { width: 768, height: 1024 }, isMobile: false, hasTouch: true },
  {
    label: 'laptop-1280',
    viewport: { width: 1280, height: 900 },
    isMobile: false,
    hasTouch: false,
  },
] as const

type Width = (typeof widths)[number]

test('every page fits, and uses the width it is given', async ({ browser }) => {
  // One league, read at three widths. The fixture clock is a single file the whole run
  // shares, so a spec that built a league per viewport would be three leagues deep in
  // one calendar for no gain.
  const league = await leagueMidSeason(browser, 'responsive', {
    rounds: 4,
    prompt: 'best film shot in one city',
  })
  const [ada, bruno, chi] = league.members
  const round = await currentRound(ada, league.id)

  // All three, so the lineup is revealed and there is something to lay out.
  await submitFilm(ada, round.id, anvilLight)
  await submitFilm(bruno, round.id, brassHarvest)
  await submitFilm(chi, round.id, coldSignal)

  await test.step('watching: every page in the app, at every width', async () => {
    for (const width of widths) {
      const viewer = await viewerAt(browser, ada, width)

      for (const [name, path] of [
        ['leagues', '/leagues'],
        ['league', `/leagues/${league.id}`],
        ['seasons', `/leagues/${league.id}/seasons`],
        ['round-watching', `/rounds/${round.id}`],
        ['join', '/join'],
        // The invite landing's refusal branch. A code this viewer could actually redeem
        // would redirect them into the league -- they are already a member of the only
        // one in this spec -- so the page worth photographing is the one that says no.
        ['join-bad-code', '/join/ZZZZZZ'],
        ['about', '/about'],
        // A uuid that is well formed and belongs to nobody, which is what the 404 page
        // is for. SPEC.md § Visibility rule 1: a league you are not in answers exactly
        // as a league that does not exist.
        ['not-found', '/leagues/00000000-0000-4000-8000-000000000000'],
      ] as const) {
        await shoot(viewer.page, width, name, path)
      }

      await signedOutSignIn(browser, width)
      await expectLeagueColumns(viewer.page, league.id, width)
      await viewer.close()
    }
  })

  await test.step('voting: the ballot and the films share the page', async () => {
    const films = await lineup(ada, round.id)
    const idOf = (title: string) => films.find((entry) => entry.title === title)!.submissionId

    // One reaction each, so the results page below has something in it other than
    // scores -- reactions are revealed at finalisation and are half of what that page
    // is for. A member cannot react to their own film.
    await markWatched(ada, round.id, idOf(brassHarvest.title), 'a city I have never been to')
    await markWatched(bruno, round.id, idOf(anvilLight.title), 'the long middle hour is the point')

    // Past the watching window, which SPEC.md § Durations puts at 21 days.
    clock().advanceDays(22)

    for (const width of widths) {
      const viewer = await viewerAt(browser, ada, width)
      await shoot(viewer.page, width, 'round-voting', `/rounds/${round.id}`)
      await viewer.close()
    }
  })

  await test.step('finalised: the results table and the films share the page', async () => {
    const films = await lineup(ada, round.id)
    const idOf = (title: string) => films.find((entry) => entry.title === title)!.submissionId

    // Two full ballots and one abstention, so the table has a winner, a middle and a
    // zero in it rather than three identical rows.
    await castBallot(ada, round.id, [idOf(brassHarvest.title), idOf(coldSignal.title)])
    await castBallot(bruno, round.id, [idOf(anvilLight.title), idOf(coldSignal.title)])
    clock().advanceDays(5)

    for (const width of widths) {
      const viewer = await viewerAt(browser, ada, width)
      await shoot(viewer.page, width, 'round-results', `/rounds/${round.id}`)
      await expect(viewer.page.getByRole('heading', { name: 'Results' })).toBeVisible()
      await viewer.close()
    }
  })

  await league.close()
})

/**
 * The same person, in a browser of the given size.
 *
 * Signing in again rather than resizing the one they already have: `isMobile` is a
 * context option and cannot be changed on a live page, and changing only the viewport
 * would leave a phone emulating a laptop-sized phone. The GoTrue fixture derives a user
 * id from the address, so this is the same member and the same league either way.
 */
async function viewerAt(browser: Browser, member: Member, width: Width): Promise<Member> {
  return signIn(browser, readStack().baseUrl, member.email, member.displayName, {
    context: { ...contextFor(width) },
  })
}

const contextFor = (width: Width) => ({
  viewport: width.viewport,
  isMobile: width.isMobile,
  hasTouch: width.hasTouch,
  deviceScaleFactor: 2,
})

/** Go there, wait for it to be the page rather than its skeleton, check it, keep it. */
async function shoot(page: Page, width: Width, name: string, path: string) {
  await page.goto(path)
  // The heading says the page's own awaited work is done.
  await expect(page.getByRole('heading').first()).toBeVisible()
  // The skeletons say the rest of it is. These are two different moments, and this
  // used to assert only the first: on `/leagues` the heading sits *outside* the
  // Suspense boundary, so all three of that page's screenshots were of grey bars and
  // its overflow check was measuring placeholders rather than the forms they stood in
  // for. A page with nothing suspended passes this instantly.
  await expect(page.locator('[data-loading]')).toHaveCount(0)

  await expectNoSidewaysScroll(page, `${name} at ${width.label}`)
  await page.screenshot({
    path: `e2e/.results/responsive/${width.label}-${name}.png`,
    fullPage: true,
  })
}

/** Sign-in needs a browser with no session: it redirects anyone holding one straight past. */
async function signedOutSignIn(browser: Browser, width: Width) {
  const context = await browser.newContext({
    baseURL: readStack().baseUrl,
    ...contextFor(width),
  })
  const page = await context.newPage()
  await shoot(page, width, 'sign-in', '/sign-in')
  await context.close()
}

/**
 * The league page is two columns above `lg`, and one stacked column below it.
 *
 * All three rectangles are read in **one** `evaluate`, rather than through three
 * `boundingBox()` calls. Three calls are three separate round trips to the page, and the
 * first version of this flaked on exactly that: one of them came back `null` because it
 * landed while the browser was between layouts. One read cannot disagree with itself.
 */
async function expectLeagueColumns(page: Page, leagueId: string, width: Width) {
  await page.goto(`/leagues/${leagueId}`)

  // The league's furniture -- roster, invite, commissioner controls -- which is the half
  // that moves. Asked for as `<aside>`, the element that says what it is, rather than by
  // a class name a redesign would quietly rename.
  await expect(page.locator('main aside')).toBeVisible()
  await expect(page.getByRole('heading', { name: /^Round 1/u })).toBeVisible()

  const geometry = await page.evaluate(() => {
    const main = document.querySelector('main')
    const aside = document.querySelector('main aside')
    // The grid's other child: the round panel and the leaderboard. Taken as the aside's
    // sibling because that is what the layout actually says -- the two of them are the
    // two columns, and nothing else in the DOM can become one by being renamed.
    const column = aside?.previousElementSibling ?? null
    if (!main || !aside || !column) return null

    const box = (element: Element) => {
      const rect = element.getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width }
    }
    return { main: box(main), aside: box(aside), column: box(column) }
  })

  expect(geometry, 'the league page has a main, an aside and a column beside it').not.toBeNull()
  const { main, aside, column } = geometry!

  if (width.viewport.width >= 1024) {
    // Side by side: the aside begins after the other column ends.
    expect(aside.x, 'the roster sits beside the round, not under it').toBeGreaterThanOrEqual(
      column.x + column.width,
    )
    expect(aside.width / main.width, 'and is the narrower of the two').toBeLessThan(0.5)
  } else {
    // Stacked, in the source order: the round first, because it is the only thing on
    // the page with a deadline on it.
    expect(aside.x, 'one column').toBe(column.x)
    expect(aside.y, 'the round comes first').toBeGreaterThan(column.y)
    expect(aside.width / main.width, 'as wide as the page').toBeGreaterThan(0.8)
  }
}

/**
 * Nothing on this page is wider than the window.
 *
 * Two checks, because they fail differently. The document one catches a page that
 * scrolls sideways; the per-element one catches a child that runs past the right edge
 * inside a parent that hides the evidence -- a long film title, a fixed-width table, a
 * row of buttons that will not wrap. A pixel of slack on each: sub-pixel layout
 * rounding is not a defect.
 */
async function expectNoSidewaysScroll(page: Page, what: string) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement
    const guilty: { tag: string; text: string; right: number }[] = []

    // Everything the body holds, not just `<main>`'s descendants. The header and the
    // footer M11 added are siblings of `<main>`, so the first version of this checked
    // the one part of the page this milestone had not changed.
    for (const element of document.body.querySelectorAll('*')) {
      const box = element.getBoundingClientRect()
      if (box.width === 0 && box.height === 0) continue
      if (box.right > root.clientWidth + 1) {
        guilty.push({
          tag: element.tagName.toLowerCase(),
          text: (element.textContent ?? '').trim().slice(0, 40),
          right: Math.round(box.right),
        })
      }
    }

    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, guilty }
  })

  expect(overflow.scrollWidth, `${what}: the document scrolls sideways`).toBeLessThanOrEqual(
    overflow.clientWidth + 1,
  )
  expect(overflow.guilty, `${what}: elements past the right edge`).toEqual([])
}
