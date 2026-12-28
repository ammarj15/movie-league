/**
 * The whole end-to-end stack: four fixtures, a production build, and a server.
 *
 * What this assembles is deliberately ordinary from the app's point of view. It gets a
 * `DATABASE_URL`, a Supabase URL, a TMDB base, a Resend base and a site URL, exactly as
 * Vercel would give it, and every one of them happens to point at something on
 * 127.0.0.1. The only thing in the environment that has no production counterpart is
 * `E2E_CLOCK_FILE`, and all that can do is tell the server what time it is.
 *
 * Started once per run from `global-setup.ts`, which lives for the whole run. Specs run
 * in worker processes that cannot see any of these objects, so what they need -- the
 * base URL, the clock's path, the outbox's address -- is written to `stackFile` as JSON
 * and read back by `e2e/support/stack.ts`.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { baseUrl, ports, stackFile, stateDir, type StackInfo } from '../support/stack'
import { seasonStart } from './clock'
import { startDatabase } from './database'
import { startGoTrue } from './gotrue'
import { startResend } from './resend'
import { startTmdb } from './tmdb'

const webDir = fileURLToPath(new URL('../..', import.meta.url))

/**
 * Values that are not seams -- they are things the app puts *into* something, and the
 * fixtures check that what arrived is what was sent. A recognisable value is what makes
 * "the proxy really did send the key" an assertion rather than an assumption.
 */
const tmdbToken = 'e2e-tmdb-token'
const resendKey = 'e2e-resend-key'
const cronSecret = 'e2e-cron-secret'

export interface Stack {
  readonly info: StackInfo
  stop(): Promise<void>
}

export async function startStack(): Promise<Stack> {
  await refuseIfPortsAreTaken()

  mkdirSync(stateDir, { recursive: true })
  const clockFile = join(stateDir, 'clock.json')
  writeFileSync(clockFile, JSON.stringify({ now: seasonStart.toISOString() }))

  const database = await startDatabase(ports.postgres)
  const gotrue = await startGoTrue(database.sql, ports.gotrue)
  const tmdb = await startTmdb(tmdbToken, ports.tmdb)
  const resend = await startResend(resendKey, ports.resend)

  const env = {
    ...process.env,
    // Next does not overwrite a variable that is already in the environment, so these
    // win over whatever `.env.local` holds -- which on a developer's machine is a real
    // Supabase project and a real TMDB key.
    DATABASE_URL: database.url,
    NEXT_PUBLIC_SUPABASE_URL: gotrue.url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_e2e',
    NEXT_PUBLIC_SITE_URL: baseUrl,
    TMDB_READ_ACCESS_TOKEN: tmdbToken,
    TMDB_API_BASE: `${tmdb.url}/3`,
    RESEND_API_KEY: resendKey,
    RESEND_API_BASE: resend.url,
    EMAIL_FROM: 'Movie League <league@movie-league.test>',
    CRON_SECRET: cronSecret,
    E2E_CLOCK_FILE: clockFile,
    // Keeps `next build` from phoning home mid-run and from printing an upgrade notice
    // into the middle of the suite's output.
    NEXT_TELEMETRY_DISABLED: '1',
  }

  build(env)
  const server = await serve(env, baseUrl)

  const info: StackInfo = { baseUrl, clockFile, outboxUrl: resend.outboxUrl, cronSecret }
  writeFileSync(stackFile, JSON.stringify(info, null, 2))

  return {
    info,
    stop: async () => {
      await stop(server)
      await resend.stop()
      await tmdb.stop()
      await gotrue.stop()
      await database.stop()
      rmSync(stateDir, { recursive: true, force: true })
    },
  }
}

/**
 * A real `next build`, which is what PLAN.md M10 means by "against a real build".
 *
 * `next dev` would be faster and would be testing something else: a different bundler
 * path, no route optimisation, and error overlays that swallow the failures this suite
 * exists to see.
 *
 * **The fetch cache is cleared first.** `lib/tmdb.ts` asks Next to hold identical TMDB
 * requests for an hour, and that cache survives on disk between runs -- so an edit to
 * the fixture catalogue would otherwise be invisible until it expired, and a spec would
 * assert against yesterday's films.
 */
function build(env: NodeJS.ProcessEnv) {
  rmSync(join(webDir, '.next', 'cache', 'fetch-cache'), { recursive: true, force: true })
  execFileSync('npx', ['next', 'build'], { cwd: webDir, env, stdio: 'inherit' })
}

async function serve(env: NodeJS.ProcessEnv, baseUrl: string): Promise<ChildProcess> {
  const server = spawn('npx', ['next', 'start', '--port', String(ports.web)], {
    cwd: webDir,
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  })

  server.once('exit', (code) => {
    if (code !== null && code !== 0) console.error(`[e2e] next start exited with ${code}`)
  })

  await waitForReady(baseUrl, server)
  return server
}

/**
 * Poll the running server until it answers.
 *
 * Any answer at all, including a redirect to sign-in: what is being waited for is a
 * process that has bound its port and compiled its first route, not a particular page.
 */
async function waitForReady(baseUrl: string, server: ChildProcess): Promise<void> {
  const deadline = Date.now() + 60_000

  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`next start exited with ${server.exitCode} before it was ready`)
    }
    try {
      await fetch(baseUrl, { redirect: 'manual', signal: AbortSignal.timeout(2_000) })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }

  throw new Error(`the web server did not answer on ${baseUrl} within 60s`)
}

async function stop(server: ChildProcess): Promise<void> {
  if (server.exitCode !== null) return

  const exited = new Promise<void>((resolve) => server.once('exit', () => resolve()))
  server.kill('SIGTERM')

  // `next start` supervises a child of its own; if the group has not gone in five
  // seconds, the port stays bound and the next run fails for a reason that looks
  // nothing like this one.
  const giveUp = setTimeout(() => server.kill('SIGKILL'), 5_000)
  await exited
  clearTimeout(giveUp)
}

/**
 * Fail before building rather than after.
 *
 * A port already in use is the one predictable way this stack fails on a developer's
 * machine -- a suite left running, or two copies at once -- and the default failure is
 * a fixture that cannot bind reported several minutes later, through a browser timeout.
 * Checking first turns that into one sentence naming the port and the way out.
 */
async function refuseIfPortsAreTaken(): Promise<void> {
  const taken: string[] = []

  for (const [name, port] of Object.entries(ports)) {
    if (await isListening(port)) taken.push(`${name} (${port})`)
  }

  if (taken.length > 0) {
    throw new Error(
      `these ports are already in use: ${taken.join(', ')}. ` +
        'Stop whatever is on them, or set E2E_PORT_BASE to a free block of five.',
    )
  }
}

const isListening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' })
    const settle = (answer: boolean) => {
      socket.destroy()
      resolve(answer)
    }
    socket.setTimeout(500)
    socket.once('connect', () => settle(true))
    socket.once('timeout', () => settle(false))
    socket.once('error', () => settle(false))
  })
