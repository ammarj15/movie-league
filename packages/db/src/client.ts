/**
 * Connecting to Postgres. Two things here are not interchangeable with the defaults a
 * tutorial would give you, and both are explained in SETUP.md § 3.
 */

import { drizzle } from 'drizzle-orm/postgres-js'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import postgres from 'postgres'
import { schema } from './schema'

/**
 * What every query in this package accepts. Written against the generic `PgDatabase`
 * rather than a driver type so the same query runs on postgres-js in production and on
 * PGlite in tests -- which is the point of testing on real Postgres semantics at all.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>

export interface DbHandle {
  readonly db: Db
  /** Closes the pool. Serverless never calls this; tests and scripts do. */
  close(): Promise<void>
}

export function createDb(connectionString: string): DbHandle {
  const client = postgres(connectionString, {
    // One connection per warm serverless instance. The pool belongs to the pooler, not
    // to us -- opening ten here would just multiply by however many instances Vercel
    // has warm.
    max: 1,
    // Mandatory, not cautious: DATABASE_URL points at Supabase's shared pooler in
    // TRANSACTION mode (port 6543), which does not support prepared statements. Leaving
    // this on produces errors under concurrency rather than at the first query, so it
    // looks like a flake rather than a configuration mistake.
    prepare: false,
  })

  return {
    db: drizzle({ client, schema }),
    close: () => client.end(),
  }
}
