/**
 * The migrations that do something drizzle-kit did not write, against a database that
 * already holds data.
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

describe('migration 0006, on a database that already holds a league', () => {
  /**
   * 0006 adds a table, so it has no backfill to get wrong. What it does carry by hand
   * is the trigger SPEC.md § Data model asks for -- `voter_id <> submission.user_id`,
   * which spans two tables and so cannot be a CHECK. drizzle-kit models tables and not
   * triggers, so a regenerated 0006 would drop it silently and every query test in
   * this package would still pass: `castBallot` never offers the database a self-vote,
   * because `validateBallot` refuses one first.
   *
   * This is therefore the only test that can tell the trigger is really in the
   * migration.
   */
  const seedLeague = async () => {
    await client.exec(`
      INSERT INTO profiles (id, display_name) VALUES
        ('00000000-0000-4000-8000-000000000001', 'Ada'),
        ('00000000-0000-4000-8000-000000000002', 'Grace');
      INSERT INTO leagues (id, name, commissioner_id, time_zone, invite_code) VALUES
        ('00000000-0000-4000-8000-00000000000a', 'Thursday Film Club',
         '00000000-0000-4000-8000-000000000001', 'America/New_York', 'ABC234');
      INSERT INTO seasons (id, league_id, number, planned_rounds, started_at) VALUES
        ('00000000-0000-4000-8000-00000000000b',
         '00000000-0000-4000-8000-00000000000a', 1, 6, '2027-01-04T15:00:00Z');
      INSERT INTO rounds (id, season_id, index, prompt, opens_at, submission_closes_at,
                          voting_opens_at, voting_closes_at, original_submission_deadline)
      VALUES ('00000000-0000-4000-8000-00000000000c',
              '00000000-0000-4000-8000-00000000000b', 1, 'best heist movie',
              '2027-01-04T15:00:00Z', '2027-01-08T01:00:00Z',
              '2027-01-25T15:00:00Z', '2027-01-29T15:00:00Z', '2027-01-08T01:00:00Z');
      INSERT INTO films (tmdb_id, title) VALUES (949, 'Heat'), (7968, 'Ronin');
      INSERT INTO submissions (id, round_id, user_id, tmdb_id) VALUES
        ('00000000-0000-4000-8000-00000000000d',
         '00000000-0000-4000-8000-00000000000c',
         '00000000-0000-4000-8000-000000000001', 949),
        ('00000000-0000-4000-8000-00000000000e',
         '00000000-0000-4000-8000-00000000000c',
         '00000000-0000-4000-8000-000000000002', 7968);
    `)
  }

  const vote = (voter: string, submission: string, rank: number) =>
    client.query(
      `INSERT INTO votes (round_id, voter_id, submission_id, rank)
       VALUES ('00000000-0000-4000-8000-00000000000c', '${voter}', '${submission}', ${rank})`,
    )

  const ada = '00000000-0000-4000-8000-000000000001'
  const grace = '00000000-0000-4000-8000-000000000002'
  const adasFilm = '00000000-0000-4000-8000-00000000000d'
  const gracesFilm = '00000000-0000-4000-8000-00000000000e'

  it('applies to a league that already has a round with films in it', async () => {
    await applyUpTo(5)
    await seedLeague()

    await applyUpTo(6)

    await vote(ada, gracesFilm, 1)
    const { rows } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM votes`,
    )
    expect(rows[0]?.count).toBe(1)
  })

  it('rejects a voter ranking their own film, through the hand-added trigger', async () => {
    await applyUpTo(5)
    await seedLeague()
    await applyUpTo(6)

    expect(await rejectionMessage(vote(ada, adasFilm, 1))).toContain('votes_not_your_own_film')
    expect(await rejectionMessage(vote(grace, gracesFilm, 1))).toContain('votes_not_your_own_film')
  })

  it('rejects a vote moved onto the voter own film by an update, not only an insert', async () => {
    await applyUpTo(5)
    await seedLeague()
    await applyUpTo(6)
    await vote(ada, gracesFilm, 1)

    expect(
      await rejectionMessage(
        client.query(`UPDATE votes SET submission_id = '${adasFilm}' WHERE voter_id = '${ada}'`),
      ),
    ).toContain('votes_not_your_own_film')
  })
})

describe('migration 0008, on a database that already holds a finished round', () => {
  /**
   * 0008 adds a table, so like 0006 it has no backfill to get wrong. What it carries
   * by hand is the `round_results_is_immutable` trigger, and a regenerated 0008 would
   * drop it silently -- drizzle-kit models tables, not triggers -- while every query
   * test in the package stayed green, because `finaliseRound` never offers the
   * database an UPDATE. This is the only test that can tell the trigger is really in
   * the migration.
   */
  const ada = '00000000-0000-4000-8000-000000000001'
  const roundId = '00000000-0000-4000-8000-00000000000c'

  const seedRound = async () => {
    await client.exec(`
      INSERT INTO profiles (id, display_name) VALUES ('${ada}', 'Ada');
      INSERT INTO leagues (id, name, commissioner_id, time_zone, invite_code) VALUES
        ('00000000-0000-4000-8000-00000000000a', 'Thursday Film Club',
         '${ada}', 'America/New_York', 'ABC234');
      INSERT INTO seasons (id, league_id, number, planned_rounds, started_at) VALUES
        ('00000000-0000-4000-8000-00000000000b',
         '00000000-0000-4000-8000-00000000000a', 1, 6, '2027-01-04T15:00:00Z');
      INSERT INTO rounds (id, season_id, index, prompt, opens_at, submission_closes_at,
                          voting_opens_at, voting_closes_at, original_submission_deadline)
      VALUES ('${roundId}',
              '00000000-0000-4000-8000-00000000000b', 1, 'best heist movie',
              '2027-01-04T15:00:00Z', '2027-01-08T01:00:00Z',
              '2027-01-25T15:00:00Z', '2027-01-29T15:00:00Z', '2027-01-08T01:00:00Z');
    `)
  }

  const writeResult = () =>
    client.query(
      `INSERT INTO round_results
         (round_id, user_id, points_received, films_skipped, penalty, score,
          is_round_winner, finalised_at)
       VALUES ('${roundId}', '${ada}', 4, 0, 0, 4, true, '2027-02-02T01:00:00Z')`,
    )

  it('applies to a league that already has a round in it', async () => {
    await applyUpTo(7)
    await seedRound()

    await applyUpTo(8)
    await writeResult()

    const { rows } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM round_results`,
    )
    expect(rows[0]?.count).toBe(1)
  })

  it('refuses to rewrite a published score, through the hand-added trigger', async () => {
    await applyUpTo(7)
    await seedRound()
    await applyUpTo(8)
    await writeResult()

    expect(
      await rejectionMessage(
        client.query(`UPDATE round_results SET score = 99 WHERE user_id = '${ada}'`),
      ),
    ).toContain('round_results_is_immutable')
  })

  it('still lets a round take its results with it', async () => {
    // The trigger covers UPDATE only. DELETE has to stay open for the cascade, or a
    // round -- and the league above it -- becomes undeletable.
    await applyUpTo(8)
    await seedRound()
    await writeResult()

    await client.query(`DELETE FROM rounds WHERE id = '${roundId}'`)
    const { rows } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM round_results`,
    )
    expect(rows[0]?.count).toBe(0)
  })
})
