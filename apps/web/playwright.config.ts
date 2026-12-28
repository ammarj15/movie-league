/**
 * Playwright, for the flows PLAN.md M10 names.
 *
 * **One worker, and not by accident.** The league clock is a single file that the whole
 * stack reads -- it is what lets a season of five months of deadlines run in seconds --
 * and two specs moving it at once would each be running against the other's calendar.
 * Data is already isolated per spec, by unique addresses and leagues; time is the one
 * thing that cannot be.
 *
 * **No `webServer` block.** The server has to be started *after* the fixtures, because
 * what it is given as `NEXT_PUBLIC_SUPABASE_URL` and `DATABASE_URL` is where they ended
 * up. `globalSetup` starts all of it in order; see `e2e/fixtures/stack.ts`.
 */

import { defineConfig } from '@playwright/test'
import { baseUrl } from './e2e/support/stack'

export default defineConfig({
  testDir: './e2e/specs',
  // Outside `.stack`, which the teardown deletes: traces and screenshots are what a
  // failed run leaves behind to be looked at, and a teardown that took them with it
  // made the first red run unreadable.
  outputDir: './e2e/.results',

  fullyParallel: false,
  workers: 1,

  // A failing assertion is a failing assertion. A retry that goes green is a flake
  // hidden rather than found, and this suite has no sources of nondeterminism left in
  // it by construction -- the clock, the catalogue and the sign-in codes are all fixed.
  retries: 0,

  // Long enough for a season: four rounds of three submissions, three ballots and a
  // finalisation, each a real round trip through a real build.
  timeout: 120_000,
  expect: { timeout: 10_000 },

  // `list` locally for a readable run; GitHub's annotations in CI, which put a failure
  // on the line it happened on.
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],

  forbidOnly: !!process.env.CI,

  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',

  use: {
    baseURL: baseUrl,
    // **Everything, in CI.** PLAN.md M10's verification asks for "trace/screenshots
    // attached for each flow", and a passing run that wrote nothing could not supply
    // them. Locally the same setting would leave a few hundred megabytes behind per
    // run for nobody, so a green run there keeps only what a failure needs.
    trace: process.env.CI ? 'on' : 'retain-on-failure',
    screenshot: process.env.CI ? 'on' : 'only-on-failure',
    video: 'off',

    // The league's time zone comes from the browser -- `Intl.DateTimeFormat()` in the
    // create-league form -- so pinning it here is what makes a deadline the same
    // instant on a developer's laptop and on a CI runner. SPEC.md generates deadlines
    // at 20:00 **league-local**, and a suite that ran in two zones would be asserting
    // two different calendars.
    timezoneId: 'UTC',
    locale: 'en-GB',
  },

  projects: [
    {
      // **375 CSS pixels, which CLAUDE.md makes the width a page has to work at.** An
      // exact number rather than one of Playwright's device presets, because the
      // number is the requirement: "every page works at 375px before it's considered
      // done". A suite that only ever ran at 1280 would leave that unchecked.
      name: 'mobile-chromium',
      use: {
        browserName: 'chromium',
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 3,
      },
    },
  ],
})
