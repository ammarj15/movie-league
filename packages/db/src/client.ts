/**
 * Connecting to Postgres. The driver choice here is not interchangeable with the one
 * every tutorial shows, and the reason is in SETUP.md § 3 and DECISIONS.md.
 */

import { drizzle } from 'drizzle-orm/node-postgres'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { Pool } from 'pg'
import { schema } from './schema'

/**
 * What every query in this package accepts. Written against the generic `PgDatabase`
 * rather than a driver type so the same query runs on node-postgres in production and
 * on PGlite in tests -- which is the point of testing on real Postgres semantics at all.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>

export interface DbHandle {
  readonly db: Db
  /** Closes the pool. Serverless never calls this; tests and scripts do. */
  close(): Promise<void>
}

/**
 * **node-postgres, not postgres-js, and that is the whole point of this file.**
 *
 * `DATABASE_URL` is Supabase's shared pooler in TRANSACTION mode (port 6543), which is
 * what a serverless runtime needs and which Supabase's own docs say does not support
 * **query pipelining**. postgres-js pipelines by design: hand it two queries at once on
 * one connection and it writes both onto the wire before either answers. Supavisor does
 * not answer the second, nothing times out, and the connection waits forever.
 *
 * On a page that reads the database from two React `<Suspense>` boundaries -- two
 * queries, genuinely concurrent -- that is a render that never finishes. Vercel killed
 * it at its 300-second limit and the browser sat on skeletons with no error anywhere,
 * because the response had already been flushed and there was nothing left to fail into.
 * Route handlers were unaffected: they `await` one query at a time, so nothing pipelines.
 *
 * Measured against the real pooler before changing anything (every row a live trial):
 *
 * | driver       | pool | concurrent queries | result     |
 * |--------------|------|--------------------|------------|
 * | postgres-js  | 1    | 1 (sequential)     | 234 ms     |
 * | postgres-js  | 1    | 2                  | **hangs**  |
 * | postgres-js  | 3    | 6                  | **hangs**  |
 * | postgres-js  | 10   | 40                 | **hangs**  |
 * | node-postgres| 1    | 20                 | 763 ms     |
 * | node-postgres| 3    | 40                 | 610 ms     |
 *
 * Raising `max` is not a fix -- it moves the cliff to wherever the pool runs out, which
 * is why the obvious knob was tested and rejected rather than shipped. node-postgres
 * queues extra queries per connection instead of pipelining them, so the pooler only
 * ever sees one query per connection in flight and concurrency stops mattering for
 * correctness. `scripts/check-pooler.mjs` reruns that table against a live URL.
 *
 * `prepare: false` is gone with postgres-js: node-postgres only uses a *named* prepared
 * statement when a query asks for one by name, and drizzle does not. The unnamed
 * statements it sends are what transaction mode supports.
 *
 * `migrate.ts` and `testing/postgres.ts` still use postgres-js, deliberately. Neither
 * goes through the transaction pooler -- migrations need the session pooler and the
 * tests run against a Postgres of their own -- and both are strictly sequential.
 */
export function createDb(connectionString: string): DbHandle {
  const pool = new Pool({
    connectionString,
    // Small, and no longer load-bearing for correctness: the table above shows
    // node-postgres surviving 20 concurrent queries on a single connection. It is set
    // above one only to spare a page's handful of parallel reads from queueing behind
    // each other, and kept low because every warm serverless instance holds its own.
    max: 3,
  })

  return {
    db: drizzle({ client: pool, schema }),
    close: () => pool.end(),
  }
}
