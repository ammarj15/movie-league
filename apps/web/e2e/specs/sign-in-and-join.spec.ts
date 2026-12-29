/**
 * PLAN.md M10, first flow: *sign in -> create league -> invite -> join as a second user.*
 *
 * Driven entirely through the browser, because every step of it is a screen somebody
 * has to get through. The sign-in is the real three-step form against the real
 * `@supabase/ssr` client; only the server it talks to is a fixture, and that fixture
 * refuses the wrong token type exactly as GoTrue does -- so a first sign-in here really
 * does exercise the `signup`-then-`email` retry that half of all sign-ins depend on.
 */

import { expect, test } from '@playwright/test'
import { signInCode } from '../fixtures/gotrue'
import { alert, createLeague, joinLeague, roster, signIn } from '../support/member'
import { readStack } from '../support/stack'

const prefix = 'joining'

test('a first sign-in creates a profile, and the name step is where it is chosen', async ({
  browser,
}) => {
  const { baseUrl } = readStack()
  const context = await browser.newContext({ baseURL: baseUrl })
  const page = await context.newPage()

  await page.goto('/sign-in')
  await expect(page.getByText('Sign in with a code sent to your email.')).toBeVisible()

  await page.getByLabel('Email').fill(`${prefix}-newcomer@movie-league.test`)
  await page.getByRole('button', { name: 'Send me a code' }).click()
  await expect(page.getByText('Check your email and enter the code.')).toBeVisible()

  // The wrong code is refused, and says so in its own words rather than "you are
  // signed out" -- which is the opposite of what has happened.
  await page.getByLabel('Sign-in code').fill('000000')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(alert(page)).toHaveText('That code is wrong or has expired.')

  await page.getByLabel('Sign-in code').fill(signInCode)
  await page.getByRole('button', { name: 'Sign in' }).click()

  // A brand-new address, so the profile was just created and the placeholder name is
  // offered for replacement. SPEC.md § Sign in: "First sign-in creates a profile with
  // a display name."
  const name = page.getByLabel('Display name')
  await expect(name).toBeVisible()
  await expect(name).toHaveValue(`${prefix}-newcomer`)

  await name.fill('Newcomer')
  await page.getByRole('button', { name: 'Continue' }).click()

  await expect(page).toHaveURL(/\/leagues$/u)
  await expect(page.getByRole('heading', { name: 'Your leagues' })).toBeVisible()
  await expect(page.getByText('You are not in a league yet.')).toBeVisible()

  await context.close()
})

test('a second sign-in skips the name step, because the profile already exists', async ({
  browser,
}) => {
  const { baseUrl } = readStack()
  const email = `${prefix}-returning@movie-league.test`

  const first = await signIn(browser, baseUrl, email, 'Returning')
  await first.close()

  // The fixture now knows this address, so GoTrue issues an `email` token rather than
  // a `signup` one -- the other half of the two-attempt verify.
  const context = await browser.newContext({ baseURL: baseUrl })
  const page = await context.newPage()

  await page.goto('/sign-in')
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send me a code' }).click()
  await page.getByLabel('Sign-in code').fill(signInCode)
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(page).toHaveURL(/\/leagues$/u)
  // The step's prompt, not its field. `/leagues` now carries a `Display name` field of
  // its own -- renaming yourself afterwards -- so the field is no longer evidence of
  // anything, and asserting on it here failed the moment that form shipped. What this
  // test is about is that the *step* was skipped.
  await expect(page.getByText('What should the league call you?')).toBeHidden()

  await context.close()
})

test('create a league, invite, and join as a second user', async ({ browser }) => {
  const { baseUrl } = readStack()

  const ada = await signIn(browser, baseUrl, `${prefix}-ada@movie-league.test`, 'Ada')
  const { id, inviteCode } = await createLeague(ada, 'Joining Film Club')

  await expect(ada.page.getByRole('heading', { name: 'Joining Film Club' })).toBeVisible()
  await expect(ada.page.getByText('you are the commissioner')).toBeVisible()
  // SPEC.md § Starting a season requires 3 members -- three in total, so two more
  // than the commissioner who just created the league.
  // Once, not twice: the commissioner reads this inside the season form, where the
  // button they cannot press yet is.
  await expect(ada.page.getByText('2 more members before a season can start.')).toHaveCount(1)

  const bruno = await signIn(browser, baseUrl, `${prefix}-bruno@movie-league.test`, 'Bruno')
  await joinLeague(bruno, inviteCode)

  await expect(bruno.page).toHaveURL(new RegExp(`/leagues/${id}$`, 'u'))
  await expect(bruno.page.getByRole('heading', { name: 'Joining Film Club' })).toBeVisible()
  await expect(bruno.page.getByText('you are a member')).toBeVisible()

  // Both of them on both rosters, which is the thing joining was for.
  for (const member of [ada, bruno]) {
    await member.page.goto(`/leagues/${id}`)
    await expect(roster(member.page).getByText('Ada')).toBeVisible()
    await expect(roster(member.page).getByText('Bruno')).toBeVisible()
  }

  // The commissioner's controls are theirs alone. SPEC.md § Visibility rule 5 gives
  // them no reading exemption; this is the other half -- a member cannot act.
  await expect(bruno.page.getByRole('button', { name: 'New code' })).toBeHidden()
  await expect(ada.page.getByRole('button', { name: 'New code' })).toBeVisible()

  await ada.close()
  await bruno.close()
})

test('a display name typed wrong at sign-in can be changed, and the league sees the new one', async ({
  browser,
}) => {
  const { baseUrl } = readStack()

  const host = await signIn(browser, baseUrl, `${prefix}-rename-host@movie-league.test`, 'Host')
  const { id, inviteCode } = await createLeague(host, 'Renaming Film Club')

  // The name is chosen once, in a hurry, during sign-in. This one was fat-fingered.
  const member = await signIn(browser, baseUrl, `${prefix}-rename@movie-league.test`, 'Brnuo')
  await joinLeague(member, inviteCode)
  await expect(roster(member.page).getByText('Brnuo')).toBeVisible()

  // Through the header menu, not by typing the URL, because the menu is the half of
  // this feature beta found missing: the form had worked since M11 and lived at the
  // bottom of `/leagues`, under the create-a-league form, where nobody looking for a
  // setting ever scrolled. Driving the route a member actually takes is what keeps it
  // from going missing again.
  await member.page.goto('/leagues')
  await member.page.getByRole('button', { name: 'Account and settings' }).click()
  await member.page.getByRole('menuitem', { name: 'Settings' }).click()
  await expect(member.page.getByRole('heading', { name: 'Settings' })).toBeVisible()

  const field = member.page.getByLabel('Display name')
  // Padded on both sides, because the name that comes back is the *stored* one:
  // validateDisplayName trims and collapses, and echoing the typed string instead
  // would show a name nobody else sees.
  await field.fill('  Bruno   Hamill  ')
  await member.page.getByRole('button', { name: 'Save name' }).click()

  await expect(member.page.getByRole('status')).toHaveText(
    'Saved. Everyone sees you as Bruno Hamill now.',
  )
  await expect(field).toHaveValue('Bruno Hamill')
  // Nothing left to save, so the button says so rather than offering a second write.
  await expect(member.page.getByRole('button', { name: 'Save name' })).toBeDisabled()

  // Reloaded, not just re-rendered: the change is in Postgres, not in React state.
  await member.page.reload()
  await expect(member.page.getByLabel('Display name')).toHaveValue('Bruno Hamill')

  // The point of the whole feature -- a name is what *other people* call you by.
  await host.page.goto(`/leagues/${id}`)
  await expect(roster(host.page).getByText('Bruno Hamill')).toBeVisible()
  await expect(roster(host.page).getByText('Brnuo')).toBeHidden()

  await member.close()
  await host.close()
})

test('signing out ends the session, and the signed-in pages stop answering', async ({
  browser,
}) => {
  const { baseUrl } = readStack()

  // Missing entirely until beta: `proxy.ts` refreshes the token on every request, so a
  // session with no way out renews itself indefinitely and the only exit was clearing
  // site data by hand.
  const member = await signIn(browser, baseUrl, `${prefix}-signout@movie-league.test`, 'Leaver')
  const { id } = await createLeague(member, 'Departing Film Club')

  await member.page.goto('/leagues')
  await member.page.getByRole('button', { name: 'Account and settings' }).click()

  // `menuitem`, not `button`. An explicit `role` attribute REPLACES the implicit one,
  // so a `<button role="menuitem">` is not a button as far as the accessibility tree
  // is concerned -- and therefore not as far as `getByRole` is concerned either. The
  // first version of this test queried `button` and waited two minutes for it.
  await member.page.getByRole('menuitem', { name: 'Sign out' }).click()
  await member.page.waitForURL(/\/sign-in/u)
  await expect(member.page.getByLabel('Email')).toBeVisible()

  // The cookies are gone, not merely the page. A league this member created a moment
  // ago now sends them to sign in, which is what proves the server forgot them rather
  // than the client having navigated away from a session it still holds.
  await member.page.goto(`/leagues/${id}`)
  await expect(member.page).toHaveURL(/\/sign-in/u)

  await member.close()
})

test('an invite link followed while signed out comes back to itself', async ({ browser }) => {
  const { baseUrl } = readStack()

  const host = await signIn(browser, baseUrl, `${prefix}-host@movie-league.test`, 'Host')
  const { id, inviteCode } = await createLeague(host, 'Invited Film Club')

  const context = await browser.newContext({ baseURL: baseUrl })
  const page = await context.newPage()

  // Straight to the invite with no session at all. The page sends them to sign in and
  // carries where they were going, which is the whole reason `next` exists.
  await page.goto(`/join/${inviteCode}`)
  // The path is carried as-is; a slash is legal in a query value and the page encodes
  // only the code itself, which is the part that could contain anything.
  await expect(page).toHaveURL(new RegExp(`/sign-in\\?next=/join/${inviteCode}$`, 'u'))

  await page.getByLabel('Email').fill(`${prefix}-guest@movie-league.test`)
  await page.getByRole('button', { name: 'Send me a code' }).click()
  await page.getByLabel('Sign-in code').fill(signInCode)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Display name').fill('Guest')
  await page.getByRole('button', { name: 'Continue' }).click()

  // Back at the invite, not at a league list that does not yet contain this league.
  await expect(page).toHaveURL(new RegExp(`/join/${inviteCode}$`, 'u'))
  await expect(page.getByText('You have been invited to')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Invited Film Club' })).toBeVisible()

  await page.getByRole('button', { name: 'Join this league' }).click()
  await expect(page).toHaveURL(new RegExp(`/leagues/${id}$`, 'u'))

  await context.close()
  await host.close()
})

test('a code no league holds says so without saying which guesses were close', async ({
  browser,
}) => {
  const { baseUrl } = readStack()
  const member = await signIn(browser, baseUrl, `${prefix}-lost@movie-league.test`, 'Lost')

  // One well-formed but unused, one the wrong shape entirely. Both get the same page:
  // telling them apart would confirm which guesses were worth making.
  for (const code of ['ZZZZZZ', 'nope']) {
    await member.page.goto(`/join/${code}`)
    await expect(
      member.page.getByRole('heading', { name: 'That invite did not work' }),
    ).toBeVisible()
  }

  await member.close()
})
