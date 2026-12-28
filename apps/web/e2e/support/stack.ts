/**
 * What a spec knows about the stack it is running against.
 *
 * Its own module, and a deliberately tiny one, because both sides of a run import it:
 * `fixtures/stack.ts`, which starts PGlite and four servers, and every Playwright
 * worker, which must not. Keeping the constants here means a worker never pulls a 3 MB
 * WASM build in for the sake of one path.
 *
 * Nothing is read at import time. The global setup imports this module *before* the
 * file it describes exists.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { leagueClock, type LeagueClock } from '../fixtures/clock'

/** `apps/web/e2e/.stack` -- gitignored, and removed when the run ends. */
export const stateDir = join(fileURLToPath(new URL('..', import.meta.url)), '.stack')

export const stackFile = join(stateDir, 'stack.json')

/**
 * The first of five consecutive ports.
 *
 * Fixed rather than ephemeral because `proxy.ts` reads `NEXT_PUBLIC_SUPABASE_URL` as a
 * literal, so Next inlines it at build time -- a port that changed every run would mean
 * a full rebuild every run. 33xx is clear of `next dev` on 3000 and of a real Postgres
 * on 5432. Declared here rather than beside the fixtures because `playwright.config.ts`
 * needs the web one for its `baseURL`, and must not import anything that loads PGlite.
 */
const portBase = Number(process.env.E2E_PORT_BASE ?? 3300)

export const ports = {
  web: portBase,
  gotrue: portBase + 1,
  tmdb: portBase + 2,
  resend: portBase + 3,
  postgres: portBase + 4,
}

export const baseUrl = `http://127.0.0.1:${ports.web}`

/** What a spec needs to know, and all it needs to know. */
export interface StackInfo {
  readonly baseUrl: string
  readonly clockFile: string
  readonly outboxUrl: string
  /** The bearer `POST /api/internal/tick` wants. The scheduler is a flow like any other. */
  readonly cronSecret: string
}

export function readStack(): StackInfo {
  try {
    return JSON.parse(readFileSync(stackFile, 'utf8')) as StackInfo
  } catch {
    throw new Error(
      `No stack at ${stackFile}. Specs are started by the global setup in e2e/global-setup.ts; ` +
        'run them with `pnpm e2e` rather than `npx playwright test` from somewhere else.',
    )
  }
}

/**
 * The league's clock, already pointed at the running stack's file.
 *
 * A getter rather than a constant for the same reason as `readStack`: the module is
 * imported before the stack exists.
 */
export const clock = (): LeagueClock => leagueClock(readStack().clockFile)
