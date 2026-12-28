/**
 * A real Postgres for tests, in-process and fresh per call.
 *
 * PGlite is Postgres compiled to WASM, so the constraints this package leans on --
 * uniques, checks, foreign keys, enum domains -- behave exactly as they will in
 * production. A hand-written fake would test our reimplementation of those rules
 * instead, which always passes. See DECISIONS.md § "Database tests run on PGlite".
 */

import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import type { Db } from '../client'
import { schema } from '../schema'

const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url))

export interface TestDb {
  readonly db: Db
  /** The raw client, for catalog queries that have no business being in the schema. */
  readonly client: PGlite
  close(): Promise<void>
}

export async function createTestDb(): Promise<TestDb> {
  const client = new PGlite()
  const db = drizzle({ client, schema })

  // Supabase owns `auth`, and our migrations never touch it -- see `src/auth.ts`. In
  // production the table is already there; here nothing would create it, and the one
  // query that reads an email address would fail for a reason that has nothing to do
  // with the code under test. Two columns, because two columns are all we read.
  await client.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text);
  `)

  await migrate(db, { migrationsFolder })

  return {
    db,
    client,
    close: () => client.close(),
  }
}
