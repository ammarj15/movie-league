/**
 * Does the configured database survive concurrent queries?
 *
 * Nothing in `pnpm verify` or `pnpm e2e` can answer this. The unit suites run on
 * PGlite and the end-to-end suite runs against a Postgres of its own -- neither is
 * behind Supabase's transaction-mode pooler, and the pooler is the only thing that
 * breaks. So this check exists, it needs a real `DATABASE_URL`, and it is run by hand
 * after changing the driver, the pool, or the connection string.
 *
 * It is the script that found the outage: postgres-js pipelines concurrent queries onto
 * one connection, Supavisor in transaction mode never answers the second, and the render
 * waiting on it hangs until Vercel kills the function at 300 seconds. See
 * packages/db/src/client.ts and DECISIONS.md § Things we got wrong.
 *
 *   pnpm check:pooler                              # reads apps/web/.env.local
 *   DATABASE_URL=postgres://… node scripts/check-pooler.mjs
 *
 * Exits non-zero if any trial hangs, so CI could run it against a disposable project.
 */

import { readFileSync } from 'node:fs'
import { Pool } from 'pg'

const HANG_MS = 15_000

function connectionString() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL

  // The same file SETUP.md tells you to put it in. Read rather than imported, so this
  // script has no dependency on the web app's env module.
  const file = new URL('../../../apps/web/.env.local', import.meta.url)
  const line = readFileSync(file, 'utf8')
    .split('\n')
    .find((candidate) => candidate.startsWith('DATABASE_URL='))

  if (!line) throw new Error('No DATABASE_URL in the environment or apps/web/.env.local')
  return line.slice('DATABASE_URL='.length).trim().replace(/^"|"$/gu, '')
}

async function trial(label, max, concurrency) {
  const pool = new Pool({ connectionString: connectionString(), max })
  const started = Date.now()

  try {
    await Promise.race([
      Promise.all(Array.from({ length: concurrency }, () => pool.query('select 1'))),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`no answer in ${HANG_MS}ms`)), HANG_MS).unref()
      }),
    ])
    console.log(`  ok    ${label.padEnd(38)} ${Date.now() - started}ms`)
    return true
  } catch (error) {
    console.log(`  HUNG  ${label.padEnd(38)} ${error.message}`)
    return false
  } finally {
    await pool.end().catch(() => {})
  }
}

console.log('Concurrent queries through the configured pooler:\n')

const results = []
for (const [max, concurrency] of [
  [1, 1],
  [1, 2],
  [3, 6],
  [3, 40],
]) {
  results.push(await trial(`pool ${max}, ${concurrency} concurrent`, max, concurrency))
}

const failed = results.filter((passed) => !passed).length
console.log(
  failed === 0
    ? '\nAll trials answered. Concurrent reads are safe on this connection.'
    : `\n${failed} trial(s) hung. A page that reads the database from two <Suspense>\n` +
        'boundaries will hang in production. See packages/db/src/client.ts.',
)

process.exit(failed === 0 ? 0 : 1)
