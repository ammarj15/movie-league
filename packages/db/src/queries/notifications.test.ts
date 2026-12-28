/**
 * The claim, the release, and the addresses.
 *
 * SPEC.md § Notifications makes the unique key `(user_id, kind, subject_type,
 * subject_id, occurrence)` the thing that stops a scheduler retry double-sending. These
 * tests are about that key doing its job against a real Postgres -- the dedup is a
 * database constraint rather than a check in our code, so a test that mocked the
 * database would be testing our reimplementation of it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { createTestDb, type TestDb } from '../testing/pglite'
import { rejectionMessage } from '../testing/rejection'
import { profiles } from '../schema'
import {
  claimNotification,
  listEmailAddresses,
  listNotifications,
  releaseNotification,
} from './notifications'

let harness: TestDb

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ada = id(1)
const grace = id(2)
const roundId = id(100)
const seasonId = id(200)

const now = new Date('2027-01-08T01:00:00Z')

const claim = (overrides: Partial<Parameters<typeof claimNotification>[1]> = {}) =>
  claimNotification(harness.db, {
    userId: ada,
    kind: 'round_opened',
    subjectType: 'round',
    subjectId: roundId,
    occurrence: '',
    now,
    ...overrides,
  })

beforeEach(async () => {
  harness = await createTestDb()
  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
  ])
})

afterEach(async () => {
  await harness.close()
})

describe('claiming a notification', () => {
  it('hands the row to the first caller and nobody else', async () => {
    expect(await claim()).not.toBeNull()
    expect(await claim()).toBeNull()
    expect(await claim()).toBeNull()

    expect(await listNotifications(harness.db, roundId)).toHaveLength(1)
  })

  /**
   * Every part of the key is part of the key. A kind, a subject or a member that
   * differs is a different notification, and the five together are what makes "the
   * same email" meaningful at all.
   */
  it('separates claims that differ in any one field', async () => {
    expect(await claim()).not.toBeNull()
    expect(await claim({ userId: grace })).not.toBeNull()
    expect(await claim({ kind: 'lineup_revealed' })).not.toBeNull()
    expect(await claim({ subjectId: id(101) })).not.toBeNull()
    expect(await claim({ occurrence: '1' })).not.toBeNull()

    const { rows } = await harness.client.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM notifications',
    )
    expect(rows[0]?.count).toBe(5)
  })

  /**
   * SPEC.md § Data model: the repeating kinds vary `occurrence` "so each repeat is a
   * distinct row". A second extension is a second email; a re-run of the first is not.
   */
  it('lets a kind repeat under a new occurrence and not under the same one', async () => {
    const first = { kind: 'round_extended', occurrence: '1' } as const
    expect(await claim(first)).not.toBeNull()
    expect(await claim(first)).toBeNull()

    expect(await claim({ kind: 'round_extended', occurrence: '2' })).not.toBeNull()
    expect(await claim({ kind: 'round_extended', occurrence: '2' })).toBeNull()

    expect(await listNotifications(harness.db, roundId)).toHaveLength(2)
  })

  it('keys a season-level notification on the season', async () => {
    expect(
      await claim({ kind: 'season_ended', subjectType: 'season', subjectId: seasonId }),
    ).not.toBeNull()
    expect(
      await claim({ kind: 'season_ended', subjectType: 'season', subjectId: seasonId }),
    ).toBeNull()
  })

  /**
   * `occurrence` is NOT NULL with an empty default for exactly this reason: in Postgres
   * two NULLs do not collide, so a nullable column would make the unique key useless
   * for the once-only kinds -- which is nine of the eleven.
   */
  it('refuses a null occurrence outright, rather than letting it bypass the key', async () => {
    await expect(
      rejectionMessage(
        harness.db.execute(
          sql`INSERT INTO notifications (user_id, kind, subject_type, subject_id, occurrence, sent_at)
              VALUES (${ada}, 'round_opened', 'round', ${roundId}, NULL, ${now.toISOString()})`,
        ),
      ),
    ).resolves.toMatch(/null/iu)
  })

  /** The enum is the schema refusing a kind nothing would ever send. */
  it('refuses a kind that is not one of the eleven', async () => {
    await expect(
      rejectionMessage(
        harness.db.execute(
          sql`INSERT INTO notifications (user_id, kind, subject_type, subject_id, sent_at)
              VALUES (${ada}, 'round_nearly_opened', 'round', ${roundId}, ${now.toISOString()})`,
        ),
      ),
    ).resolves.toMatch(/notification_kind/u)
  })
})

describe('releasing a claim', () => {
  /**
   * For a send the provider never accepted. The next tick must be able to claim it
   * again -- a row left behind for an email that was never sent is an email nobody
   * ever gets.
   */
  it('lets the next tick claim it again', async () => {
    const claimed = await claim()
    expect(claimed).not.toBeNull()

    await releaseNotification(harness.db, claimed as string)
    expect(await listNotifications(harness.db, roundId)).toHaveLength(0)

    expect(await claim()).not.toBeNull()
  })

  it('does nothing to a row that is not there', async () => {
    await expect(releaseNotification(harness.db, id(999))).resolves.toBeUndefined()
  })
})

describe('the addresses to send to', () => {
  /**
   * From `auth.users`, which is Supabase's table and the only place an address lives.
   * `profiles` carries a display name and no address -- see `src/auth.ts` for why this
   * package reads that schema and never writes it.
   */
  beforeEach(async () => {
    await harness.client.exec(`
      INSERT INTO auth.users (id, email) VALUES
        ('${ada}', 'ada@example.com'),
        ('${grace}', NULL);
    `)
  })

  it('finds the address of each member named', async () => {
    const byUser = await listEmailAddresses(harness.db, [ada])

    expect(byUser.get(ada)).toBe('ada@example.com')
  })

  /**
   * A member with no address is absent from the map rather than an error. It should not
   * happen in a league somebody signed into, and one missing address must not cost the
   * other four their mail.
   */
  it('leaves out a member with no address, and one that does not exist', async () => {
    const byUser = await listEmailAddresses(harness.db, [ada, grace, id(3)])

    expect([...byUser.keys()]).toEqual([ada])
  })

  it('asks the database nothing when asked about nobody', async () => {
    expect(await listEmailAddresses(harness.db, [])).toEqual(new Map())
  })
})
