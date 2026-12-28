/**
 * The wall clock, as a seam.
 *
 * Route handlers call `getClock()` rather than `new Date()`, the same way they call
 * `getDb()` rather than importing a connection -- and for the same reason: it is the
 * seam the tests replace, which is what lets a whole season run in milliseconds.
 *
 * This is the only place in the app that reads the real time. `packages/core` cannot
 * (lint forbids it), and the query layer takes `now` as an argument.
 */

import { readFileSync } from 'node:fs'
import type { Clock } from '@movie-league/core'

const systemClock: Clock = { now: () => new Date() }

/**
 * The clock a built server can be driven by, read from a file named by the environment.
 *
 * The vitest suite replaces this module outright, so it needs none of this. The
 * end-to-end suite cannot: it drives a real `next build`, in another process, through a
 * browser -- and "a full season driven by the fake clock" is the one thing in PLAN.md
 * M10 that a server reading the real time can never do.
 *
 * **A file rather than a module-level variable set over HTTP.** Next does not promise
 * that a route handler and a Server Component share one module instance, so a variable
 * a control route had written could be invisible to the page that read it, in a way no
 * test would reliably reproduce. A path on disk is the same path from every bundle, and
 * the test that writes it does not have to go through the server at all.
 *
 * Re-read on **every** call, deliberately: the point of it is that the instant changes
 * between requests, so caching it would freeze the season at round 1.
 *
 * Falls back to the real clock on anything unreadable rather than throwing. An unset
 * variable is the production case and must cost nothing; a malformed file is a broken
 * test, and a server that will not answer at all makes that much harder to see than a
 * failed assertion does.
 */
function fileClock(path: string): Clock {
  return {
    now: () => {
      let instant: Date
      try {
        instant = new Date(String((JSON.parse(readFileSync(path, 'utf8')) as { now: unknown }).now))
      } catch {
        return new Date()
      }
      return Number.isNaN(instant.getTime()) ? new Date() : instant
    },
  }
}

/**
 * Resolved once. The variable is read at module load because it cannot change under a
 * running process, and because `getClock()` is called on the hot path of every request.
 *
 * **Ignored outright on Vercel**, which sets `VERCEL=1` in every deployment it runs.
 * Nothing in this repo sets `E2E_CLOCK_FILE` there and nothing should, but a clock is
 * not a small thing to hand over: every deadline, every derived phase and every
 * finalisation in the app is a function of what this returns. The guard costs one
 * comparison and removes the deployed environment from the list of places the override
 * can possibly apply.
 *
 * It is a second lock, not the first. Setting an environment variable on a running
 * server already means holding `DATABASE_URL` and every secret in `lib/env.ts` -- an
 * attacker there has no need of this. What it protects against is the variable reaching
 * production by accident: copied into a Vercel project alongside the ones that belong
 * there, or inherited by a preview deployment from a shell that had it set.
 */
const clockFile = process.env.VERCEL ? undefined : process.env.E2E_CLOCK_FILE

const clock: Clock = clockFile ? fileClock(clockFile) : systemClock

export function getClock(): Clock {
  return clock
}

/** Shorthand for the overwhelmingly common case: one instant, at the top of a handler. */
export const now = (): Date => getClock().now()
