/**
 * The database handle, created once per warm serverless instance.
 *
 * Route handlers call `getDb()` rather than importing a connection, which is also the
 * seam the API tests replace with PGlite -- see apps/web/tests/support/setup.ts.
 */

import { createDb, type Db, type DbHandle } from '@movie-league/db'
import { databaseUrl } from './env'

let handle: DbHandle | null = null

export function getDb(): Db {
  handle ??= createDb(databaseUrl())
  return handle.db
}
