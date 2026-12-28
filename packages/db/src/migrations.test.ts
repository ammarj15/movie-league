/**
 * Migration 0005 against a database that already holds data.
 *
 * Every other test in this package starts from an empty database with every migration
 * already applied, which is the one case a backfill cannot fail in. 0005 adds
 * `films.top_cast` *and* a CHECK tying it to `lead_actor`, so without the `UPDATE`
 * between them the constraint rejects every film the cache already held — and the
 * failure would land on the live project, during a deploy, with no way to retry the
 * half that succeeded.
 *
 * The live project's `films` table happened to be empty when M6 was applied. That is
 * luck, not a guarantee, and it is exactly the kind of thing worth a test rather than
 * a sentence.
 */

import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { rejectionMessage } from './testing/rejection'

const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url))

interface Journal {
  readonly entries: { readonly idx: number; readonly tag: string }[]
}

/**
 * A migrations folder holding only the entries up to `lastIdx`.
 *
 * The migrator reads `meta/_journal.json` and applies whatever it names, so stopping
 * part-way is a matter of handing it a shorter journal. Copies rather than symlinks,
 * so a stray write in a test could never touch the real files.
 */
async function foldersUpTo(lastIdx: number): Promise<string> {
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as Journal
  const wanted = journal.entries.filter((entry) => entry.idx <= lastIdx)

  const dir = await mkdtemp(join(tmpdir(), 'movie-league-migrations-'))
  await mkdir(join(dir, 'meta'), { recursive: true })
  await writeFile(
    join(dir, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: wanted }),
  )
  for (const entry of wanted) {
    await copyFile(join(migrationsFolder, `${entry.tag}.sql`), join(dir, `${entry.tag}.sql`))
  }

  return dir
}

let client: PGlite
const temporary: string[] = []

beforeEach(() => {
  client = new PGlite()
})

afterEach(async () => {
  await client.close()
  await Promise.all(temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const applyUpTo = async (lastIdx: number) => {
  const dir = await foldersUpTo(lastIdx)
  temporary.push(dir)
  await migrate(drizzle({ client }), { migrationsFolder: dir })
}

describe('migration 0005, on a database that already cached films', () => {
  it('backfills top_cast from lead_actor before the CHECK that compares them', async () => {
    // Up to M5: `films` exists, `top_cast` does not.
    await applyUpTo(4)
    await client.query(
      `INSERT INTO films (tmdb_id, title, director, lead_actor)
       VALUES (949, 'Heat', 'Michael Mann', 'Al Pacino'),
              (7968, 'Ronin', 'John Frankenheimer', NULL)`,
    )

    await applyUpTo(5)

    const { rows } = await client.query<{ tmdb_id: number; top_cast: string[] }>(
      `SELECT tmdb_id, top_cast FROM films ORDER BY tmdb_id`,
    )
    expect(rows).toEqual([
      // The one name we had becomes the whole cast we know about, which is true: it is
      // what TMDB told us. A film picked again is re-cached with its full billing.
      { tmdb_id: 949, top_cast: ['Al Pacino'] },
      // And a film TMDB credits nobody for keeps an empty cast, which is the other
      // pairing the CHECK allows.
      { tmdb_id: 7968, top_cast: [] },
    ])
  })

  it('leaves the CHECK enforcing afterwards, not merely satisfied once', async () => {
    await applyUpTo(4)
    await client.query(
      `INSERT INTO films (tmdb_id, title, lead_actor) VALUES (949, 'Heat', 'Al Pacino')`,
    )
    await applyUpTo(5)

    await expect(
      client.query(`UPDATE films SET top_cast = ARRAY['Robert De Niro'] WHERE tmdb_id = 949`),
    ).rejects.toThrow(/films_lead_actor_is_top_billed/u)
  })

  it('fails if the unique the watches foreign key needs is not hoisted above it', async () => {
    // drizzle-kit writes the new table first and the altered table last, which puts
    // `submissions_id_with_round` AFTER the composite foreign key that references it.
    // The statement was moved by hand, and a regeneration of 0005 would quietly put
    // it back. Asserting the constraint exists after a successful run proves nothing
    // -- every test in the package runs these migrations, so a broken order fails
    // everywhere. This reconstructs the broken order and asserts Postgres rejects it,
    // which is the only way to know the hoist is doing work.
    const dir = await foldersUpTo(5)
    temporary.push(dir)

    const file = join(dir, '0005_watches_and_cast.sql')
    const statements = (await readFile(file, 'utf8')).split('--> statement-breakpoint')
    const hoisted = statements.findIndex((one) => one.includes('submissions_id_with_round'))
    expect(hoisted, 'the hoisted unique should still be first').toBe(0)
    await writeFile(file, [...statements.slice(1), statements[0]].join('--> statement-breakpoint'))

    // Through `rejectionMessage`, because Drizzle wraps the driver error as
    // "Failed query: <the whole statement>" and hangs the real one off `cause` --
    // and the statement text names every column involved, so matching the wrapper
    // would pass whether Postgres complained or not.
    expect(await rejectionMessage(migrate(drizzle({ client }), { migrationsFolder: dir }))).toMatch(
      /no unique constraint matching given keys/u,
    )
  })

  it('leaves the composite foreign key pointing at that unique', async () => {
    await applyUpTo(5)

    const { rows } = await client.query<{ conname: string; referenced: string }>(
      `SELECT conname, confrelid::regclass::text AS referenced
       FROM pg_constraint WHERE conname = 'watches_submission_in_round'`,
    )
    expect(rows).toEqual([{ conname: 'watches_submission_in_round', referenced: 'submissions' }])
  })
})
