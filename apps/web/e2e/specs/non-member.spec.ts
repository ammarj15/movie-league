/**
 * PLAN.md M10: *a non-member cannot reach any league URL.*
 *
 * SPEC.md § Visibility rule 1 is specific about the number: **404, not 403.** A 403
 * says "this league exists and you are not in it", which for a private league is most
 * of what an attacker wanted. So every route below is asserted against 404 exactly,
 * and a 403 anywhere here is a failure rather than a near miss.
 *
 * The outsider is a real signed-in member of the app -- somebody with an account and no
 * business in this league -- which is the case that actually matters. Signed out is
 * easier and less interesting: those requests never reach the membership check at all.
 */

import { expect, test } from '@playwright/test'
import { anvilLight, brassHarvest, coldSignal } from '../fixtures/catalogue'
import { leagueMidSeason } from '../support/league'
import { currentRound, lineup, signIn, submitFilm } from '../support/member'
import { readStack } from '../support/stack'

test('a signed-in stranger gets 404 from every league URL there is', async ({ browser }) => {
  const league = await leagueMidSeason(browser, 'outsider', {
    rounds: 4,
    prompt: 'best film set in one room',
  })
  const [ada, bruno, chi] = league.members
  const round = await currentRound(ada, league.id)

  await submitFilm(ada, round.id, anvilLight)
  await submitFilm(bruno, round.id, brassHarvest)
  await submitFilm(chi, round.id, coldSignal)

  const films = await lineup(ada, round.id)
  const aSubmission = films[0]?.submissionId ?? ''
  expect(aSubmission, 'the lineup is revealed once all three have submitted').not.toBe('')

  const stranger = await signIn(
    browser,
    readStack().baseUrl,
    'outsider-mallory@movie-league.test',
    'Mallory',
  )

  await test.step('the pages say the same thing a missing page would', async () => {
    // **The status, not the words on the page.** M11 found out why that distinction is
    // worth the assertion: a `loading.tsx` added at `app/leagues/` put every route
    // beneath it behind a Suspense boundary, so the response began streaming -- and a
    // streamed response has already sent `200` by the time `notFound()` runs. The page
    // still *said* "Nothing here", and `/leagues/:id` still *looked* refused. Only the
    // status gave it away.
    //
    // The archive is in this list because of that: it was the one league URL nothing
    // checked, and it is the same shape of route as the two that broke.
    for (const path of [
      `/leagues/${league.id}`,
      `/leagues/${league.id}/seasons`,
      `/rounds/${round.id}`,
    ]) {
      const response = await stranger.page.goto(path)
      expect(response?.status(), `GET ${path}`).toBe(404)
    }
  })

  await test.step('so does every route of the API', async () => {
    const request = stranger.page.request
    const calls: [string, Promise<{ status(): number }>][] = [
      [`GET /api/leagues/${league.id}`, request.get(`/api/leagues/${league.id}`)],
      [`GET /api/rounds/${round.id}`, request.get(`/api/rounds/${round.id}`)],
      [`GET /api/rounds/${round.id}/results`, request.get(`/api/rounds/${round.id}/results`)],
      // Membership is checked BEFORE TMDB -- SPEC.md § Visibility rule 7 -- so holding
      // a round id does not let a stranger spend our rate limit either.
      [`GET /api/rounds/${round.id}/search`, request.get(`/api/rounds/${round.id}/search?q=anvil`)],
      [
        `GET /api/rounds/${round.id}/films/:id/providers`,
        request.get(`/api/rounds/${round.id}/films/${anvilLight.tmdbId}/providers?region=GB`),
      ],
      [
        `PUT /api/rounds/${round.id}/submission`,
        request.put(`/api/rounds/${round.id}/submission`, { data: { tmdbId: coldSignal.tmdbId } }),
      ],
      [
        `PUT /api/rounds/${round.id}/watches/:sid`,
        request.put(`/api/rounds/${round.id}/watches/${aSubmission}`, {
          data: { reaction: 'I should not be here' },
        }),
      ],
      [
        `PUT /api/rounds/${round.id}/ballot`,
        request.put(`/api/rounds/${round.id}/ballot`, {
          data: { ranking: [{ submissionId: aSubmission, rank: 1 }] },
        }),
      ],
      [
        `POST /api/leagues/${league.id}/seasons`,
        request.post(`/api/leagues/${league.id}/seasons`, {
          data: { plannedRounds: 4, dropLowest: true, prompt: 'mine now' },
        }),
      ],
      [
        `POST /api/leagues/${league.id}/invite`,
        request.post(`/api/leagues/${league.id}/invite`, { data: {} }),
      ],
      [`GET /api/leagues/${league.id}/seasons`, request.get(`/api/leagues/${league.id}/seasons`)],
    ]

    for (const [name, pending] of calls) {
      expect((await pending).status(), name).toBe(404)
    }
  })

  await test.step('and nothing about the league reaches them on the way', async () => {
    // A 404 that leaked the league's name in its body would be the same disclosure by
    // another route.
    const body = await (await stranger.page.request.get(`/api/leagues/${league.id}`)).text()
    expect(body).not.toContain('outsider Film Club')
    expect(body).not.toContain(ada.displayName)

    // Their own league list is empty, which is the other way round to check it: the
    // stranger is a real account, and nothing about this league is on it.
    await stranger.page.goto('/leagues')
    await expect(stranger.page.getByText('You are not in a league yet.')).toBeVisible()
  })

  await test.step('a stranger holding the invite code is offered the league, and that is fine', async () => {
    // Not a leak: SPEC.md § Join a league says the name is "not a secret from someone
    // holding its code", and the confirmation step exists so a forwarded link does not
    // join a group by accident. The code is the credential; the id is not.
    await stranger.page.goto(`/join/${league.inviteCode}`)
    await expect(stranger.page.getByText('You have been invited to')).toBeVisible()
    await expect(stranger.page.getByRole('heading', { name: 'outsider Film Club' })).toBeVisible()
  })

  await stranger.close()
  await league.close()
})

test('a signed-out visitor is sent to sign in, not told what is there', async ({ browser }) => {
  const league = await leagueMidSeason(browser, 'signedout', {
    rounds: 4,
    prompt: 'best film with no dialogue',
  })
  const round = await currentRound(league.members[0], league.id)

  const context = await browser.newContext({ baseURL: readStack().baseUrl })
  const page = await context.newPage()

  for (const path of [`/leagues/${league.id}`, `/rounds/${round.id}`]) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/sign-in$/u)
  }

  // The API does not redirect: a mobile client needs an answer, not a login page.
  //
  // It answers 401, which SPEC.md § Visibility rule 1 does not mention -- the rule is
  // about a **non-member**, and this caller is not anybody yet. What matters is that it
  // discloses nothing, and the reason it cannot is that the session is resolved before
  // the league is looked up: a real league and an invented id get the same answer,
  // byte for byte. Asserted, rather than taken on trust, because the day somebody moves
  // the membership check above the session check is the day this becomes an oracle.
  const real = await page.request.get(`/api/leagues/${league.id}`)
  const invented = await page.request.get('/api/leagues/3f6c2b1e-0d4a-4f8b-9c7e-15a2d9b84c30')

  expect(real.status()).toBe(401)
  expect(invented.status()).toBe(401)
  expect(await real.text()).toBe(await invented.text())

  await context.close()
  await league.close()
})
