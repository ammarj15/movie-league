/**
 * "I watched this, and here is my line about it."
 *
 * Whether a member may say so is decided by `canRecordWatch` in `@movie-league/core`,
 * and what counts as a reaction by `validateReaction`. What lives here is the write,
 * and the two reads the round page and results night need.
 *
 * The read functions come in two shapes on purpose. `listMyWatches` answers for one
 * member and is safe at any phase; `listRoundWatches` answers for everybody and names
 * them, and must not be called before a round finalises -- SPEC.md § Visibility rule 3.
 * The comment on it says so, and the route tests prove it.
 */

import { and, asc, eq } from 'drizzle-orm'
import type { Db } from '../client'
import { profiles, watches, type WatchRow } from '../schema'

export class WatchError extends Error {
  override readonly name = 'WatchError'
}

export interface PutWatchInput {
  readonly roundId: string
  readonly userId: string
  readonly submissionId: string
  /** Already through `validateReaction`. The CHECK on the table is the backstop. */
  readonly reaction: string
  readonly now: Date
}

/**
 * Record a watch, or change what it says.
 *
 * The conflict target is the whole uniqueness rule -- one reaction per member per film
 * per round -- and only `reaction` is updated. `created_at` deliberately stays where it
 * was: it is when the member watched the film, and editing a typo an hour later is not
 * watching it again.
 *
 * `round_id` is written as given rather than looked up, and the composite foreign key
 * `watches_submission_in_round` is what makes that safe: a row naming this round and a
 * submission from another one will not insert. The caller has already checked the same
 * thing for the sake of a better message; this is the guarantee.
 */
export async function putWatch(db: Db, input: PutWatchInput): Promise<WatchRow> {
  const [row] = await db
    .insert(watches)
    .values({
      roundId: input.roundId,
      userId: input.userId,
      submissionId: input.submissionId,
      reaction: input.reaction,
      createdAt: input.now,
    })
    .onConflictDoUpdate({
      target: [watches.roundId, watches.userId, watches.submissionId],
      set: { reaction: input.reaction },
    })
    .returning()
  if (!row) throw new WatchError('the watch could not be written')

  return row
}

/**
 * One member's watches in one round.
 *
 * Safe at every phase: it carries only the caller's own reactions, which they wrote.
 * The round page reads it to fill the form in and to know which films are already
 * ticked, and M7's ballot reads it to know which ones need the reaction prompting
 * inline.
 */
export async function listMyWatches(db: Db, roundId: string, userId: string): Promise<WatchRow[]> {
  return db
    .select()
    .from(watches)
    .where(and(eq(watches.roundId, roundId), eq(watches.userId, userId)))
    .orderBy(asc(watches.createdAt))
}

export interface WatchWithWatcher extends WatchRow {
  readonly displayName: string
}

/**
 * Every watch in a round, with the name of the member who wrote it.
 *
 * **No route may return this shape before the round finalises.** SPEC.md § Visibility
 * rule 3 hides reactions for the same reason rule 2 hides submitters: a reaction is a
 * signed opinion about a film, and reading the league's opinions while voting is open
 * is exactly the information that lets somebody rank strategically. `submittersAreVisible`
 * in core is the predicate; this function trusts its caller to have asked it.
 *
 * Ordered by the watch's own timestamp, which is not the submission order and leaks
 * nothing about who picked what -- it is simply the order people saw the films in.
 */
export async function listRoundWatches(db: Db, roundId: string): Promise<WatchWithWatcher[]> {
  const rows = await db
    .select({ watch: watches, displayName: profiles.displayName })
    .from(watches)
    .innerJoin(profiles, eq(watches.userId, profiles.id))
    .where(eq(watches.roundId, roundId))
    .orderBy(asc(watches.createdAt), asc(watches.id))

  return rows.map((row) => ({ ...row.watch, displayName: row.displayName }))
}
