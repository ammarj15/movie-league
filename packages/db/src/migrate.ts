/**
 * Applies `migrations/` to a real database. Run with `pnpm db:migrate`.
 *
 * Uses MIGRATION_DATABASE_URL -- the SESSION pooler, port 5432. DATABASE_URL points at
 * the transaction pooler, which cannot hold the session a migration needs. See SETUP.md § 3.
 */

import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url))

// SETUP.md keeps every secret in ONE file, and it lives in apps/web because that is what
// Next and Vercel read. Nothing loads it for a script in another package, so this does --
// without it, `pnpm db:migrate` reports the variable missing while it sits right there.
// An already-set variable wins, so CI can pass it in the environment instead.
if (!process.env.MIGRATION_DATABASE_URL) {
  const envFile = fileURLToPath(new URL('../../../apps/web/.env.local', import.meta.url))
  try {
    process.loadEnvFile(envFile)
  } catch {
    // No such file: fall through to the error below, which names the variable.
  }
}

const url = process.env.MIGRATION_DATABASE_URL
if (!url) {
  // Named explicitly rather than falling back to an empty string, which turns a typo in
  // an env var name into an unexplained connection failure.
  console.error(
    'MIGRATION_DATABASE_URL is not set, in the environment or in apps/web/.env.local.\n' +
      'It is the SESSION pooler string (...pooler.supabase.com:5432), not DATABASE_URL.\n' +
      'See SETUP.md section 3.',
  )
  process.exit(1)
}

// The migrator creates its own bookkeeping schema and table with IF NOT EXISTS, so
// every run after the first emits "already exists, skipping" NOTICEs. The driver prints
// them as objects that look exactly like errors next to a successful run.
const client = postgres(url, { max: 1, onnotice: () => {} })

try {
  await migrate(drizzle({ client }), { migrationsFolder })
  console.log('Migrations applied.')
} finally {
  await client.end()
}
