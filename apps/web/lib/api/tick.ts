/**
 * The scheduler tick: resolve every league, persist what the derivation already says,
 * and send the mail that is due.
 *
 * It composes three things that each decide nothing on their own -- `dueNotifications`
 * in core says *what*, `readTickLeague` in the query layer performs the
 * materialisations and reads the facts, and the `Notifier` sends -- which is the same
 * shape `buildResults` and `buildStandings` have, and the reason none of this is in the
 * route handler.
 *
 * **Every action here is a persistence or a side effect, never a decision.** That is
 * what makes the guarantee in SPEC.md § "Phase is derived, not stored" true: *a missed
 * or delayed scheduler run never changes any member's score, deadline or phase. It
 * delays email, nothing else.* Nothing below computes a phase, a deadline or a score;
 * it writes down values that were already derivable and posts messages about them.
 *
 * It is also **idempotent**, in the only sense that matters: running it twice over the
 * same state sends nothing the second time. The claim is a unique constraint, not a
 * check in this file -- see `claimNotification`.
 */

import { dueNotifications, type DueNotification, type Notifier } from '@movie-league/core'
import {
  claimNotification,
  listEmailAddresses,
  listLeaguesForTick,
  readTickLeague,
  releaseNotification,
  type Db,
  type TickLeague,
} from '@movie-league/db'
import { getDb } from '@/lib/db'
import { now } from '@/lib/clock'
import { siteUrl } from '@/lib/env'
import { getNotifier } from '@/lib/notifier'
import { renderNotification } from '@/lib/notifications/copy'

export interface TickReport {
  readonly leagues: number
  /** Messages the provider took. */
  readonly sent: number
  /** Claims somebody already held: the ordinary answer on every tick after the first. */
  readonly skipped: number
  /** Claims given back for a send the provider never accepted. These retry. */
  readonly deferred: number
  /**
   * Messages that were not sent.
   *
   * Two of the three keep their claim and will not be retried -- an address the
   * provider refused, and a member with no address at all -- because both will be just
   * as wrong in five minutes. The third, copy that could not be rendered, is **not**
   * claimed and *is* retried: a render failure is a bug in this deployment rather than
   * in one member's row, so the email should go out the moment it is fixed. An earlier
   * version of this comment said all three were final, which was wrong about the one
   * case where retrying is the whole point.
   */
  readonly failed: number
  /**
   * Leagues whose resolution threw, with the error's message.
   *
   * A league is the unit of failure, deliberately. One league with a broken round must
   * not stop the other nine from being ticked -- a scheduler that fails whole is a
   * scheduler that stops every league's clock for one league's bug.
   */
  readonly errors: readonly string[]
}

/**
 * One scheduler run.
 *
 * Sequential over leagues rather than concurrent: the connection pool is `max: 1` per
 * warm instance by design (see `createDb`), so ten leagues in parallel is ten queries
 * queueing on one connection with the overhead of pretending otherwise.
 */
export async function runTick(
  db: Db = getDb(),
  notifier: Notifier = getNotifier(),
  at: Date = now(),
): Promise<TickReport> {
  const leagues = await listLeaguesForTick(db)
  const totals = { sent: 0, skipped: 0, deferred: 0, failed: 0 }
  const errors: string[] = []

  for (const league of leagues) {
    try {
      const read = await readTickLeague(db, league, at)
      const report = await deliver(db, notifier, read, at)
      totals.sent += report.sent
      totals.skipped += report.skipped
      totals.deferred += report.deferred
      totals.failed += report.failed
    } catch (error) {
      // The id, not the name: this report goes to a log, and a league name is members'
      // text. Enough to find the league, nothing that needs redacting.
      errors.push(`${league.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return { leagues: leagues.length, ...totals, errors }
}

/** Claim, render and send everything one league is owed. */
async function deliver(
  db: Db,
  notifier: Notifier,
  read: TickLeague,
  at: Date,
): Promise<{ sent: number; skipped: number; deferred: number; failed: number }> {
  const due = dueNotifications(read.facts, at)
  const tally = { sent: 0, skipped: 0, deferred: 0, failed: 0 }
  if (due.length === 0) return tally

  // The union of every recipient list, not the active roster. `prompt_needed` goes to
  // `leagues.commissioner_id`, which DECISIONS.md records is NOT constrained to agree
  // with `league_members.role` -- and a commissioner missing from this map would have
  // the daily nag claimed, counted failed, and then never retried, losing it for that
  // day and every day after. Found by M9's pre-review.
  const addresses = await listEmailAddresses(db, [
    ...new Set(due.flatMap((notification) => notification.recipients)),
  ])
  const context = {
    siteUrl: siteUrl(),
    leagueId: read.leagueId,
    leagueName: read.leagueName,
    timeZone: read.timeZone,
    labels: read.labels,
    schedule: read.schedule,
  }

  for (const notification of due) {
    // Rendered once per kind rather than once per recipient: the body is the same for
    // everyone, and only `to` differs. A kind the copy cannot render fails for the
    // whole notification, and -- deliberately -- without claiming anything, so it is
    // retried once the bug behind it is fixed.
    const email = renderNotification(notification, context)
    if (!email) {
      tally.failed += notification.recipients.length
      continue
    }

    for (const userId of notification.recipients) {
      tally[await send(db, notifier, notification, userId, addresses.get(userId), email, at)] += 1
    }
  }

  return tally
}

/**
 * One message to one member: claim, send, and keep or release the claim.
 *
 * The claim comes **first**, which SPEC.md § Notifications requires in that word --
 * "written to `notifications` before sending". It is what makes two ticks racing, or
 * one tick retried, send once.
 */
async function send(
  db: Db,
  notifier: Notifier,
  notification: DueNotification,
  userId: string,
  address: string | undefined,
  email: { subject: string; text: string; html: string },
  at: Date,
): Promise<'sent' | 'skipped' | 'deferred' | 'failed'> {
  const claimed = await claimNotification(db, {
    userId,
    kind: notification.kind,
    subjectType: notification.subjectType,
    subjectId: notification.subjectId,
    occurrence: notification.occurrence,
    now: at,
  })
  if (claimed === null) return 'skipped'

  // No address is a dead end rather than a transient failure: it will be just as
  // absent next tick, and releasing the claim would retry it every five minutes
  // forever. The row stays, which is also the record that we tried.
  if (address === undefined) return 'failed'

  const outcome = await notifier.send({ to: address, ...email })
  if (outcome === 'sent') return 'sent'

  // Only `unavailable` gives the claim back -- the provider demonstrably did not take
  // the message. A refusal keeps it, because a retry would be refused identically.
  if (outcome === 'unavailable') {
    await releaseNotification(db, claimed)
    return 'deferred'
  }
  return 'failed'
}
