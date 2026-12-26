import { eq } from 'drizzle-orm'
import type { Db } from '../client'
import { profiles, type ProfileRow } from '../schema'

export async function getProfile(db: Db, userId: string): Promise<ProfileRow | null> {
  const [row] = await db.select().from(profiles).where(eq(profiles.id, userId)).limit(1)
  return row ?? null
}

/**
 * Create the profile for a freshly verified session, or leave an existing one alone.
 *
 * `onConflictDoNothing` rather than an upsert: a second sign-in must not overwrite a
 * display name the member has since chosen. The returning clause is empty on conflict,
 * so the existing row is read back explicitly.
 */
export async function ensureProfile(
  db: Db,
  userId: string,
  displayName: string,
): Promise<ProfileRow> {
  const [inserted] = await db
    .insert(profiles)
    .values({ id: userId, displayName })
    .onConflictDoNothing()
    .returning()

  if (inserted) return inserted

  const existing = await getProfile(db, userId)
  if (!existing) throw new Error(`profile ${userId} vanished between insert and read`)
  return existing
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
