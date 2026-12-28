/**
 * Preparing a throwaway **server** Postgres for a test, as opposed to the in-process
 * PGlite in `./pglite.ts`.
 *
 * The end-to-end suite needs one: what it drives is a real `next build` in a server of
 * its own, which reaches the database over a socket and cannot share a WASM instance
 * with the test that started it. See `apps/web/e2e/fixtures/database.ts` for why that
 * is not negotiable.
 *
 * It lives here and not there so that "how a test database is built" is one fact in
 * one package. `createTestDb` and this function must agree about the `auth.users`
 * stand-in and about which migrations have run, and the surest way for them to agree is
 * for both to be written down beside each other.
 */

import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url))

/**
 * Bring an empty database up to the current schema.
 *
 * Opens a connection of its own and closes it again: migrating is a session-scoped job
 * -- it takes advisory locks and creates its own bookkeeping table -- and handing it
 * somebody else's pooled connection is how that goes wrong on a transaction pooler.
 */
export async function migrateTestDatabase(connectionString: string): Promise<void> {
  // The migrator creates its bookkeeping schema with IF NOT EXISTS, so a second run
  // emits "already exists, skipping" NOTICEs that the driver prints as objects looking
  // exactly like errors. `src/migrate.ts` silences them for the same reason.
  const client = postgres(connectionString, { max: 1, onnotice: () => {} })

  try {
    // Supabase owns `auth` and our migrations never touch it -- see `src/auth.ts`. On a
    // real project the table is already there. On a bare cluster nothing would create
    // it, and the one query that reads an email address would fail for a reason that
    // has nothing to do with the code under test. Two columns, because two is all we
    // read.
    await client.unsafe(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text);
    `)

    await migrate(drizzle({ client }), { migrationsFolder })
  } finally {
    await client.end()
  }
}
