/**
 * PLAN.md M10: *submitters stay hidden in the browser until results publish.*
 *
 * SPEC.md § Visibility rule 2 calls this a security property rather than a UX flourish,
 * and gives the number: a player who can identify the leader's film and rank it last
 * lifts their own title chances from 29.4% to 36.1%. So this is checked twice over, in
 * the two places it could leak from:
 *
 * - **on screen**, because that is where a member would read it;
 * - **in the raw JSON**, because a page that merely declines to render a name it was
 *   handed has not hidden anything. CLAUDE.md: "Test it at the API level, on raw JSON."
 *
 * And it is checked at both of the phases it has to hold through. "Until the round
 * finalises" is not "until voting closes" -- a round sits in `awaiting finalisation`
 * between those two instants, and the lineup there still shows films and still hides
 * people.
 */

import { expect, test } from '@playwright/test'
import { anvilLight, brassHarvest, coldSignal } from '../fixtures/catalogue'
import { leagueMidSeason } from '../support/league'
import { castBallot, currentRound, json, lineup, markWatched, submitFilm } from '../support/member'
import { clock } from '../support/stack'

/** Every string the round's JSON carries, flattened, so a name has nowhere to hide. */
const everyValueIn = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(everyValueIn)
  if (value && typeof value === 'object') return Object.values(value).flatMap(everyValueIn)
  return []
}

test('nobody can tell who picked what until the round finalises', async ({ browser }) => {
  const league = await leagueMidSeason(browser, 'hidden', {
    rounds: 4,
    prompt: 'best film nobody has heard of',
  })
  const [ada, bruno, chi] = league.members
  const round = await currentRound(ada, league.id)

  await submitFilm(ada, round.id, anvilLight)
  await submitFilm(bruno, round.id, brassHarvest)
  await submitFilm(chi, round.id, coldSignal)

  const films = await lineup(bruno, round.id)
  const idOf = (title: string) => films.find((entry) => entry.title === title)!.submissionId

  // Bruno is the one doing the looking throughout: he is an ordinary member, and the
  // thing he must not be able to work out is that Anvil Light is Ada's.
  const roundJson = async () => await json(bruno.page.request.get(`/api/rounds/${round.id}`))

  await test.step('watching: the films are out, the people are not', async () => {
    await bruno.page.goto(`/rounds/${round.id}`)

    await expect(bruno.page.getByRole('heading', { name: 'The lineup' })).toBeVisible()
    await expect(bruno.page.getByRole('heading', { name: anvilLight.title })).toBeVisible()
    await expect(bruno.page.getByText('Picked by')).toBeHidden()

    // The names of the other two appear nowhere on the page -- not in a card, not in
    // an attribute, not in the RSC payload the browser is holding.
    const html = await bruno.page.content()
    expect(html).not.toContain(ada.displayName)
    expect(html).not.toContain(chi.displayName)

    const values = everyValueIn(await roundJson())
    expect(values).not.toContain(ada.displayName)
    expect(values).not.toContain(chi.displayName)
  })

  await test.step('watching: a reaction is private to whoever wrote it', async () => {
    await markWatched(ada, round.id, idOf(brassHarvest.title), 'Ada saw this one')
    await markWatched(bruno, round.id, idOf(anvilLight.title), 'Bruno saw this one')

    await bruno.page.reload()
    // His own comes back to him; hers does not reach him. SPEC.md § Visibility rule 3.
    await expect(bruno.page.getByText('You watched this — Bruno saw this one')).toBeVisible()
    expect(await bruno.page.content()).not.toContain('Ada saw this one')
    expect(everyValueIn(await roundJson())).not.toContain('Ada saw this one')
  })

  await test.step('voting: still hidden, which is the phase it matters most in', async () => {
    clock().advanceDays(22)
    await bruno.page.goto(`/rounds/${round.id}`)

    await expect(bruno.page.getByRole('heading', { name: 'Your ballot' })).toBeVisible()
    expect(await bruno.page.content()).not.toContain(ada.displayName)
    expect(everyValueIn(await roundJson())).not.toContain(ada.displayName)
  })

  await test.step('reading a round whose voting has closed is what finalises it', async () => {
    // Nobody voted, and the voting deadline simply passes. SPEC.md describes a round
    // sitting in `awaiting finalisation` here, showing films and still hiding people --
    // and **a member can never actually see that**: `isDueForFinalisation` is true for
    // exactly that phase, so the page load that would have rendered it finalises the
    // round first and renders the results instead. The copy for it in the round view is
    // defensive, not reachable. Worth knowing before somebody goes looking for the bug
    // in why it never appears.
    clock().advanceDays(5)
    await bruno.page.goto(`/rounds/${round.id}`)

    await expect(bruno.page.getByText('This round is done.')).toBeVisible()
    await expect(bruno.page.getByRole('heading', { name: 'Results' })).toBeVisible()

    // And only now, with the round actually over, is Ada's name attached to her film.
    const anvilLightCard = bruno.page.getByRole('article').filter({ hasText: anvilLight.title })
    await expect(anvilLightCard.getByText(`Picked by ${ada.displayName}`)).toBeVisible()

    // A round nobody voted in scores everybody 0 and has no winner -- SPEC.md § Scoring,
    // "submitted but ranked nothing" and "a round can end with no winner". (Not worked
    // example F, which is the nearly-silent round where A does rank one film.) The
    // reveal happens anyway: it is the round ending that releases the names, not
    // anybody having earned anything.
    await expect(
      bruno.page.getByText('You did not vote in this round, so it scores you 0'),
    ).toBeVisible()
  })

  await league.close()
})

test('the names and the reactions arrive together, when the round finalises', async ({
  browser,
}) => {
  const league = await leagueMidSeason(browser, 'revealed', {
    rounds: 4,
    prompt: 'best film to fall asleep to',
  })
  const [ada, bruno, chi] = league.members
  const round = await currentRound(ada, league.id)

  await submitFilm(ada, round.id, anvilLight)
  await submitFilm(bruno, round.id, brassHarvest)
  await submitFilm(chi, round.id, coldSignal)

  const films = await lineup(bruno, round.id)
  const idOf = (title: string) => films.find((entry) => entry.title === title)!.submissionId
  await markWatched(bruno, round.id, idOf(anvilLight.title), 'Bruno thought it was fine')

  clock().advanceDays(22)
  await castBallot(ada, round.id, [idOf(brassHarvest.title), idOf(coldSignal.title)])
  await castBallot(bruno, round.id, [idOf(anvilLight.title), idOf(coldSignal.title)])
  await castBallot(chi, round.id, [idOf(anvilLight.title), idOf(brassHarvest.title)])

  // The ballot that completes the set ends voting; the next read finalises.
  await bruno.page.goto(`/rounds/${round.id}`)
  await expect(bruno.page.getByRole('heading', { name: 'Results' })).toBeVisible()

  const anvilLightCard = bruno.page.getByRole('article').filter({ hasText: anvilLight.title })
  await expect(anvilLightCard.getByText(`Picked by ${ada.displayName}`)).toBeVisible()
  await expect(anvilLightCard.getByText('Bruno thought it was fine')).toBeVisible()

  // SPEC.md § Visibility rule 4: now that submitters are out, every ballot can be
  // reconstructed from the per-voter breakdown, and that is the substance of results
  // night rather than a leak.
  expect(everyValueIn(await json(bruno.page.request.get(`/api/rounds/${round.id}`)))).toContain(
    ada.displayName,
  )

  await league.close()
})
