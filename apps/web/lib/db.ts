/**
 * The database handle, created once per warm serverless instance.
 *
 * Route handlers call `getDb()` rather than importing a connection, which is also the
 * seam the API tests replace with PGlite -- see apps/web/tests/support/setup.ts.
 *
 * **Cached on `globalThis`, not in a module-level variable.** A `let` here is one
 * handle per *module instance*, and Next does not give Server Components and Route
 * Handlers the same instance of a module -- it splits server code into several chunks
 * and each gets its own copy. So the pool that `createDb` deliberately caps at one
 * connection "per warm serverless instance" was really one connection per bundle, and
 * the comment in packages/db saying the pool belongs to the pooler rather than to us
 * was quietly untrue by a factor nobody had counted.
 *
 * Found by the end-to-end suite in M10: its Postgres accepts a fixed number of
 * connections, and the app turned out to want more than one. On Supabase the same
 * mistake is invisible until the pooler's connection limit is reached, which is the
 * kind of thing that shows up under load and nowhere else.
 */

import { createDb, type Db, type DbHandle } from '@movie-league/db'
import { databaseUrl } from './env'

const cache = globalThis as typeof globalThis & { movieLeagueDb?: DbHandle }

export function getDb(): Db {
  cache.movieLeagueDb ??= createDb(databaseUrl())
  return cache.movieLeagueDb.db
}
