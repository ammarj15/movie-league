/**
 * PLAN.md M10: *a full season driven by the fake clock, asserting the champion.*
 *
 * Four rounds -- the shortest season SPEC.md allows -- played start to finish, with
 * drop-lowest on, which is its default and which needs three counting rounds before it
 * does anything. Five months of deadlines go past in a few seconds, because the server
 * reads its clock out of a file this spec writes.
 *
 * **The champion is arithmetic, not a guess.** Every round is played identically: three
 * films, three full ballots, and both of the other two put Ada's film first. SPEC.md
 * § worked example D is this exact round, and gives 4 / 3 / 2. Over four rounds with
 * each player's lowest dropped that is 12 / 9 / 6, and Ada wins every round. If any of
 * those numbers changes, something in the scoring changed, and this spec should be the
 * thing that says so.
 *
 * The rounds themselves are driven over the API. What makes this a season test is the
 * clock and the table at the end; clicking through seventy-two individual actions would
 * test the same code paths twelve times over and make the failure harder to read. The
 * assertion at the end is in the browser, where a member reads it.
 */

import { expect, test } from '@playwright/test'
import { filmsForRound } from '../fixtures/catalogue'
import { leagueMidSeason } from '../support/league'
import {
  castBallot,
  currentRound,
  lineup,
  markWatched,
  setPrompt,
  submitFilm,
  type Member,
} from '../support/member'
import { clock } from '../support/stack'

/** Four rounds of three films, taken in order and never reused. SPEC.md forbids a repeat. */
const seasonRounds = 4

test('a season of four rounds, and the champion the arithmetic says', async ({ browser }) => {
  const league = await leagueMidSeason(browser, 'season', {
    rounds: seasonRounds,
    prompt: 'round one: best film about a house',
  })
  const [ada, bruno, chi] = league.members

  for (let index = 0; index < seasonRounds; index += 1) {
    const round = await currentRound(ada, league.id)
    expect(round.index, 'the season moves one round at a time').toBe(index + 1)

    // Round 1's prompt was written when the season started. Every round after it opens
    // `scheduled` and waits for one -- see `setPrompt`. Writing it rebases the round's
    // deadlines from this moment, so a league that took a week to think of a question
    // does not open with a week already spent.
    if (index > 0) {
      expect(round.phase, 'a round with no prompt has not opened').toBe('scheduled')
      await setPrompt(ada, round.id, `round ${round.index}: best film about a journey`)
    }
    expect((await currentRound(ada, league.id)).phase).toBe('submitting')

    // Three films nobody in this league has played: a film is used once per league,
    // ever, across seasons.
    const films = filmsForRound(index)
    const picks = [
      { member: ada, film: films[0] },
      { member: bruno, film: films[1] },
      { member: chi, film: films[2] },
    ]

    for (const { member, film } of picks) await submitFilm(member, round.id, film)

    // Every member submitted, so submissions closed early and watching has begun --
    // without the deadline being anywhere near. SPEC.md § "A phase ends when its work
    // is done".
    const lineUp = await lineup(ada, round.id)
    expect(lineUp.map((entry) => entry.title)).toEqual(
      films.map((film) => film.title).sort((left, right) => left.localeCompare(right, 'en')),
    )

    const byTitle = new Map(lineUp.map((entry) => [entry.title, entry.submissionId]))
    const mine = (member: Member) => {
      const title = picks.find((pick) => pick.member === member)?.film.title
      const submissionId = title === undefined ? undefined : byTitle.get(title)
      if (!submissionId)
        throw new Error(`${member.displayName} has no film in round ${round.index}`)
      return submissionId
    }
    const theirs = (member: Member) =>
      lineUp.filter((entry) => entry.submissionId !== mine(member)).map((e) => e.submissionId)

    for (const { member } of picks) {
      for (const submissionId of theirs(member)) {
        await markWatched(
          member,
          round.id,
          submissionId,
          `${member.displayName}: round ${round.index}`,
        )
      }
    }

    // 21 local days of watching, then voting. 22 clears the window with a day to spare.
    clock().advanceDays(22)
    expect((await currentRound(ada, league.id)).phase).toBe('voting')

    // Both of the others put Ada's film first. She ranks Bruno first, which is what
    // separates second place from third.
    await castBallot(bruno, round.id, [mine(ada), mine(chi)])
    await castBallot(chi, round.id, [mine(ada), mine(bruno)])
    await castBallot(ada, round.id, [mine(bruno), mine(chi)])

    // The last ballot ends voting; this read is what finalises and opens the next round.
    await ada.page.goto(`/rounds/${round.id}`)
    await expect(ada.page.getByRole('heading', { name: 'Results' })).toBeVisible()
    await expect(ada.page.getByRole('listitem').filter({ hasText: 'round win' })).toContainText(
      ada.displayName,
    )
  }

  await test.step('the season is over and the table is final', async () => {
    await ada.page.goto(`/leagues/${league.id}`)

    const table = ada.page
      .locator('section')
      .filter({ has: ada.page.getByRole('heading', { name: /^Season 1/u }) })

    await expect(table.getByRole('heading')).toHaveText('Season 1 · final')
    await expect(
      table.getByText("4 of 4 rounds played, each player's lowest dropped."),
    ).toBeVisible()

    // 4 / 3 / 2 every round, lowest dropped: 12 / 9 / 6. Ada is champion with four
    // round wins, and the season is over so there is no next round to open.
    const rows = table.getByRole('listitem')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText(ada.displayName)
    await expect(rows.nth(0)).toContainText('champion')
    await expect(rows.nth(0)).toContainText('12')
    await expect(rows.nth(0)).toContainText('4 round wins')
    await expect(rows.nth(1)).toContainText(bruno.displayName)
    await expect(rows.nth(1)).toContainText('9')
    await expect(rows.nth(2)).toContainText(chi.displayName)
    await expect(rows.nth(2)).toContainText('6')

    // Nobody but Ada won a round, so neither of the others carries the mark.
    await expect(rows.nth(1)).not.toContainText('champion')
    await expect(rows.nth(2)).not.toContainText('champion')
  })

  await test.step('a finished season goes to the archive, and stays exactly as it was', async () => {
    await ada.page.goto(`/leagues/${league.id}/seasons`)
    await expect(ada.page.getByRole('heading', { name: /^Season 1/u })).toBeVisible()
    await expect(ada.page.getByText('12')).toBeVisible()
  })

  await league.close()
})
