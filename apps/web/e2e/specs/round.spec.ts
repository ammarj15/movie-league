/**
 * PLAN.md M10, second flow: *submit -> watch + react -> vote -> see results.*
 *
 * One round, played properly. The commissioner does every step through the browser --
 * searching TMDB, picking a film, writing a reaction, dragging nothing and pressing the
 * arrows instead, reading the skip cost before a ballot they cannot take back. The other
 * two members do the same things over the API, because what this spec is about is the
 * screens, and a league of three means everything has to happen three times.
 *
 * The clock moves once, by 22 days, which is what carries the round out of its 21-day
 * watching window and into voting. SPEC.md § Durations is why it is 21 and not 20.
 */

import { expect, test } from '@playwright/test'
import { anvilLight, brassHarvest, coldSignal } from '../fixtures/catalogue'
import { leagueMidSeason } from '../support/league'
import { castBallot, currentRound, lineup, markWatched, submitFilm } from '../support/member'
import { clock } from '../support/stack'

test('a round from the first search to the published results', async ({ browser }) => {
  const league = await leagueMidSeason(browser, 'round', {
    rounds: 4,
    prompt: 'best film about a long drive',
  })
  const [ada, bruno, chi] = league.members
  const round = await currentRound(ada, league.id)

  await test.step('the commissioner picks a film by searching for it', async () => {
    await ada.page.goto(`/rounds/${round.id}`)
    await expect(ada.page.getByRole('heading', { name: 'Round 1' })).toBeVisible()
    await expect(ada.page.getByText('best film about a long drive')).toBeVisible()
    await expect(ada.page.getByText('0 of 3 films are in.')).toBeVisible()

    // No button to press: beta asked for results while typing, so filling the box is
    // the whole interaction. The 300ms debounce means the assertion below is the
    // first thing that waits, which Playwright's auto-waiting already handles.
    await ada.page.getByLabel('Search for a film').fill(anvilLight.title)

    // The proxy is what answered: the browser never holds the TMDB token, and the
    // fixture refuses a request that arrives without it.
    const result = ada.page.getByRole('button', { name: new RegExp(anvilLight.title, 'u') })
    await expect(result).toBeVisible()
    await result.click()

    await expect(ada.page.getByText(`Directed by ${anvilLight.director}`)).toBeVisible()
    await expect(
      ada.page.getByText('You can change this until submissions close, and 2 members have still'),
    ).toBeVisible()
  })

  await test.step('the lineup stays hidden until the last film is in', async () => {
    // Two of three: still `submitting`, so there is no lineup to look at yet.
    await submitFilm(bruno, round.id, brassHarvest)
    await ada.page.reload()
    await expect(ada.page.getByRole('heading', { name: 'The lineup' })).toBeHidden()

    // The third closes submissions early -- SPEC.md § "A phase ends when its work is
    // done" -- without the deadline being anywhere near.
    await submitFilm(chi, round.id, coldSignal)
    await ada.page.reload()

    await expect(ada.page.getByRole('heading', { name: 'The lineup' })).toBeVisible()
    await expect(
      ada.page.getByText('who picked what stays hidden until the round finishes'),
    ).toBeVisible()
  })

  await test.step('the films are in title order, not arrival order', async () => {
    // Ada submitted first and Chi last. Serving the lineup in that order would hand
    // over the whole mapping, because the league page has been publishing the count as
    // it climbed -- SPEC.md § Visibility rule 2.
    await expect(ada.page.getByRole('article').locator('h3')).toHaveText([
      new RegExp(`^${anvilLight.title}`, 'u'),
      new RegExp(`^${brassHarvest.title}`, 'u'),
      new RegExp(`^${coldSignal.title}`, 'u'),
    ])
  })

  await test.step('marking a film watched requires saying something about it', async () => {
    const card = ada.page.getByRole('article').filter({ hasText: brassHarvest.title })

    // SPEC.md § Watch step 3, word for word, and as a hint rather than a placeholder.
    await card.getByRole('button', { name: 'Mark watched' }).click()
    await expect(
      card.getByText(
        'One line is plenty — even just ‘watched’. If you haven’t seen it, leave this blank.',
      ),
    ).toBeVisible()

    // Blank is not a watch: it is how a member says they have not seen the film, so
    // the button that would record one is not pressable.
    await expect(card.getByRole('button', { name: 'Mark watched' })).toBeDisabled()

    await card.getByLabel('What did you make of it?').fill('a long drive, and worth it')
    await card.getByRole('button', { name: 'Mark watched' }).click()
    await expect(card.getByText('You watched this — a long drive, and worth it')).toBeVisible()
  })

  await test.step('a member cannot mark their own film watched', async () => {
    const own = ada.page.getByRole('article').filter({ hasText: anvilLight.title })
    await expect(own.getByText('This one is yours.')).toBeVisible()
    await expect(own.getByRole('button', { name: 'Mark watched' })).toBeHidden()
  })

  // Everyone else watches everything that is not theirs, so the round is a full ballot
  // rather than an accident of who had the time.
  const films = await lineup(ada, round.id)
  const idOf = (title: string) => films.find((entry) => entry.title === title)!.submissionId

  await test.step('the rest of the league watches too', async () => {
    await markWatched(ada, round.id, idOf(coldSignal.title), 'coldSignal and very good')
    for (const [member, mine] of [
      [bruno, brassHarvest.title],
      [chi, coldSignal.title],
    ] as const) {
      for (const film of films.filter((entry) => entry.title !== mine)) {
        await markWatched(member, round.id, film.submissionId, `${member.displayName} saw it`)
      }
    }
  })

  await test.step('voting opens when the watching window runs out', async () => {
    // 21 local days is the window; 22 clears it with a day to spare rather than
    // landing on the boundary, which is a different test's job.
    clock().advanceDays(22)

    await ada.page.goto(`/rounds/${round.id}`)
    await expect(ada.page.getByRole('heading', { name: 'Your ballot' })).toBeVisible()
    await expect(ada.page.getByText('Voting is open. Put the films in order below')).toBeVisible()
  })

  await test.step('the skip cost is on screen before the ballot is final', async () => {
    const ballot = ada.page
      .locator('section')
      .filter({ has: ada.page.getByRole('heading', { name: 'Your ballot' }) })

    // Her own film is not rankable, so there are two rows and no more.
    await expect(ballot.getByRole('button', { name: 'Rank it' })).toHaveCount(2)

    // Rank one, leave one. SPEC.md § Vote step 3: the member is shown the exact cost
    // before submitting, and step 4 is why -- there is no editing it afterwards.
    await ballot
      .getByRole('listitem')
      .filter({ hasText: coldSignal.title })
      .getByRole('button', { name: 'Rank it' })
      .click()
    await expect(ballot.getByText('Not ranked — 1 skipped')).toBeVisible()

    await ballot
      .getByRole('listitem')
      .filter({ hasText: brassHarvest.title })
      .getByRole('button', { name: 'Rank it' })
      .click()

    // Cold Signal went in first, so it is sitting first. The arrows are the accessible
    // control -- M7 added them because "drag the row" is a mouse idiom.
    await ballot.getByRole('button', { name: `Move ${brassHarvest.title} up` }).click()

    await ballot.getByRole('button', { name: 'Submit ballot' }).click()
    await expect(ballot.getByText('Submit your ranking of all 2 films?')).toBeVisible()
    await expect(
      ballot.getByText('This is final. You cannot change a ballot once it is in.'),
    ).toBeVisible()
    await ballot.getByRole('button', { name: 'Yes, submit it' }).click()

    await expect(ballot.getByText('Your ballot is in')).toBeVisible()
  })

  await test.step('the last ballot finalises the round and the names come out', async () => {
    // Ada put Brass first and Cold second. Both of the others put Anvil Light first,
    // which makes Ada the round winner on the arithmetic in SPEC.md § worked example D.
    await castBallot(bruno, round.id, [idOf(anvilLight.title), idOf(coldSignal.title)])
    await ada.page.goto(`/rounds/${round.id}`)
    // Two of three ballots: still voting, still nothing about anybody.
    await expect(ada.page.getByText('Picked by')).toBeHidden()

    await castBallot(chi, round.id, [idOf(anvilLight.title), idOf(brassHarvest.title)])

    // The page load is what finalises it -- SPEC.md § "Finalisation is lazy and
    // idempotent", the tick or the first request that needs results.
    await ada.page.goto(`/rounds/${round.id}`)
    await expect(ada.page.getByRole('heading', { name: 'Results' })).toBeVisible()

    const own = ada.page.getByRole('article').filter({ hasText: anvilLight.title })
    await expect(own.getByText(`Picked by ${ada.displayName}`)).toBeVisible()

    // First place was worth 2 and both of them gave it to her: 4, and the round win.
    const results = ada.page
      .locator('section')
      .filter({ has: ada.page.getByRole('heading', { name: 'Results' }) })
    const top = results.getByRole('listitem').first()
    await expect(top).toContainText(ada.displayName)
    await expect(top).toContainText('round win')
    await expect(top).toContainText('4 from votes = 4.')
  })

  await test.step('the reactions are revealed with the names', async () => {
    const card = ada.page.getByRole('article').filter({ hasText: brassHarvest.title })
    await expect(card.getByText('a long drive, and worth it')).toBeVisible()
    await expect(card.getByText(`${chi.displayName} saw it`)).toBeVisible()
  })

  await league.close()
})
