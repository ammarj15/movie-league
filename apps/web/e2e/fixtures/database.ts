/**
 * A real PostgreSQL for the end-to-end suite, with no Docker and no daemon to install.
 *
 * **This was PGlite over a socket first, and PGlite could not do it.** The database
 * tests in `packages/db` run on PGlite -- Postgres compiled to WASM -- and that is
 * exactly right for them: they call the query layer in-process, so no wire protocol is
 * involved. The end-to-end suite cannot do that. What it tests is a real `next build`
 * in a server of its own, and what that server has is a `DATABASE_URL`, so every query
 * has to cross a socket.
 *
 * `@electric-sql/pglite-socket` offers to bridge that gap, and its own README warns
 * that "not all use cases are guaranteed to work". This is one of them. `postgres-js`
 * runs with `prepare: false` -- forced on us by Supabase's transaction pooler -- and
 * pipelines Parse/Bind/Describe/Execute/Sync into a single write. The bridge split that
 * buffer into separate messages and answered the trailing `Sync` with **nothing**,
 * where Postgres always answers `ReadyForQuery`. The driver waited for a message that
 * was never coming and reset the connection, so every request that made more than a
 * couple of queries failed while short ones worked -- which looks exactly like a bug in
 * the app, and was not one.
 *
 * `embedded-postgres` runs the **official PostgreSQL binaries** -- the same server
 * Supabase runs, major version 17 -- out of a directory under `node_modules`. No
 * emulation, no container runtime, nothing for a contributor to install first. The
 * cluster is initialised and thrown away per run, so no state survives to confuse the
 * next one.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import EmbeddedPostgres from 'embedded-postgres'
import { migrateTestDatabase } from '@movie-league/db/testing'
import postgres from 'postgres'

export interface TestDatabase {
  /** What the web server is given as `DATABASE_URL`. */
  readonly url: string
  /**
   * A client of the harness's own, for the fixture that writes what Supabase owns.
   *
   * Separate from the app's connection, which is now the ordinary thing rather than
   * something to be rationed: this is a real server and it takes a hundred of them.
   */
  readonly sql: ReturnType<typeof postgres>
  stop(): Promise<void>
}

export async function startDatabase(port: number): Promise<TestDatabase> {
  // Under the OS temp directory rather than the repo: a cluster is tens of megabytes
  // of binary state, and one left behind by a killed run must not be something
  // `git status` has an opinion about.
  const dataDir = mkdtempSync(join(tmpdir(), 'movie-league-e2e-pg-'))

  const server = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    // `initdb` and `pg_ctl` are chatty, and their output in the middle of a Playwright
    // run reads like a failure. A real failure still rejects the promise.
    onLog: () => {},
    onError: () => {},
  })

  await server.initialise()
  await server.start()
  await server.createDatabase(databaseName)

  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/${databaseName}`

  // Through `packages/db`, which also supplies the `auth.users` stand-in Supabase owns
  // in production. One place knows how a test database is built; see that module.
  await migrateTestDatabase(url)

  const sql = postgres(url, { max: 1 })

  return {
    url,
    sql,
    stop: async () => {
      await sql.end()
      await server.stop()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

const databaseName = 'movie_league'
