/**
 * Claiming an email before it is sent, and finding the address to send it to.
 *
 * SPEC.md § Notifications: "Each notification is written to `notifications` before
 * sending, under the unique key `(user_id, kind, subject_type, subject_id,
 * occurrence)`, so a scheduler retry cannot double-send."
 *
 * The unique **is** the dedup, and the insert **is** the claim. Two ticks racing on the
 * same row both try to insert; exactly one gets it back, and only that one sends. There
 * is no lock, no status column and no "sending" state -- all three would be ways for a
 * crash to leave a row that no later tick will ever pick up or retire.
 *
 * Nothing here decides anything. What is due is `dueNotifications` in
 * `@movie-league/core`; this module performs.
 */

import { eq, inArray } from 'drizzle-orm'
import type { NotificationKind, NotificationSubjectType } from '@movie-league/core'
import { authUsers } from '../auth'
import type { Db } from '../client'
import { notifications, type NotificationRow } from '../schema'

export interface NotificationClaim {
  readonly userId: string
  readonly kind: NotificationKind
  readonly subjectType: NotificationSubjectType
  readonly subjectId: string
  readonly occurrence: string
  readonly now: Date
}

/**
 * Write the row, and hand back its id if this caller is the one that got it.
 *
 * An id means send; `null` means somebody already has, or already will. `null` is not
 * an error -- it is the ordinary answer on every tick after the first, which is the
 * whole point of a scheduler that runs every five minutes against a league that moves
 * once a month.
 */
export async function claimNotification(db: Db, claim: NotificationClaim): Promise<string | null> {
  const written = await db
    .insert(notifications)
    .values({
      userId: claim.userId,
      kind: claim.kind,
      subjectType: claim.subjectType,
      subjectId: claim.subjectId,
      occurrence: claim.occurrence,
      sentAt: claim.now,
    })
    .onConflictDoNothing()
    .returning({ id: notifications.id })

  return written[0]?.id ?? null
}

/**
 * Give a claimed row back, for a send the provider never accepted.
 *
 * SPEC.md's "written before sending" makes the row the guarantee that a retry cannot
 * double-send, and the literal reading of it -- never release -- means a tick that
 * dies mid-send silently loses that email forever. For "the results are in", which a
 * league of five is waiting on, that is the worse failure.
 *
 * So the row is released for exactly the failures where the provider demonstrably did
 * NOT take the message: the request never completed, or it came back 5xx. A 2xx is
 * kept, obviously; so is a **4xx**, which means the address or the payload is wrong
 * and will be just as wrong in five minutes -- releasing there would retry forever.
 *
 * The residual risk is a provider that accepted the message and then failed to say so,
 * which costs one duplicate. Deciding which failures qualify belongs to the adapter,
 * in `apps/web`, because it is a property of the transport rather than of the schedule.
 * See DECISIONS.md.
 */
export async function releaseNotification(db: Db, id: string): Promise<void> {
  await db.delete(notifications).where(eq(notifications.id, id))
}

/** Every notification for one subject, for the tests that count them. */
export async function listNotifications(db: Db, subjectId: string): Promise<NotificationRow[]> {
  return db.select().from(notifications).where(eq(notifications.subjectId, subjectId))
}

/**
 * The email addresses of the members named, by user id.
 *
 * Read from `auth.users`, which is where Supabase keeps them and where SPEC.md § Data
 * model deliberately leaves them -- `profiles` carries a display name and no address.
 * See `src/auth.ts` for why that table is declared outside `schema.ts`.
 *
 * A member with no address is simply **absent from the map** rather than an error. It
 * should not happen in a league anybody signed into, and one missing address must not
 * cost the other four their mail.
 */
export async function listEmailAddresses(
  db: Db,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map()

  const rows = await db
    .select({ id: authUsers.id, email: authUsers.email })
    .from(authUsers)
    .where(inArray(authUsers.id, [...userIds]))

  const byUser = new Map<string, string>()
  for (const row of rows) {
    if (row.email !== null && row.email.length > 0) byUser.set(row.id, row.email)
  }
  return byUser
}
