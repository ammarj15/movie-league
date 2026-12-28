import { eq, inArray } from 'drizzle-orm'
import type { Db } from '../client'
import { profiles, type ProfileRow } from '../schema'

export async function getProfile(db: Db, userId: string): Promise<ProfileRow | null> {
  const [row] = await db.select().from(profiles).where(eq(profiles.id, userId)).limit(1)
  return row ?? null
}

/**
 * Display names for a set of ids, for the standings.
 *
 * The roster would usually answer this, and for a running season it does. A past
 * season's leaderboard is the case it cannot: a member who has since been kicked keeps
 * their `round_results` rows -- that is why their `league_members` row is kept too --
 * but they are no longer an *active* member, and `getLeagueForMember` only returns
 * those. A champion with no name on the archive page would be a worse bug than a
 * query.
 */
export async function listDisplayNames(
  db: Db,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map()

  const rows = await db
    .select({ id: profiles.id, displayName: profiles.displayName })
    .from(profiles)
    .where(inArray(profiles.id, [...userIds]))

  return new Map(rows.map((row) => [row.id, row.displayName]))
}

export interface EnsuredProfile {
  readonly profile: ProfileRow
  /** True only on the sign-in that created the row. */
  readonly created: boolean
}

/**
 * Create the profile for a freshly verified session, or leave an existing one alone.
 *
 * `onConflictDoNothing` rather than an upsert: a second sign-in must not overwrite a
 * display name the member has since chosen. The returning clause is empty on conflict,
 * so the existing row is read back explicitly.
 *
 * `created` is reported rather than inferred. Comparing the stored name against the
 * fallback would be wrong for anyone who deliberately chose the same string -- someone
 * whose address is ada@ and whose name is "ada" would be asked to pick a name on every
 * sign-in, forever.
 */
export async function ensureProfile(
  db: Db,
  userId: string,
  displayName: string,
): Promise<EnsuredProfile> {
  const [inserted] = await db
    .insert(profiles)
    .values({ id: userId, displayName })
    .onConflictDoNothing()
    .returning()

  if (inserted) return { profile: inserted, created: true }

  const existing = await getProfile(db, userId)
  if (!existing) throw new Error(`profile ${userId} vanished between insert and read`)
  return { profile: existing, created: false }
}

export async function setDisplayName(
  db: Db,
  userId: string,
  displayName: string,
): Promise<ProfileRow | null> {
  const [row] = await db
    .update(profiles)
    .set({ displayName })
    .where(eq(profiles.id, userId))
    .returning()
  return row ?? null
}
