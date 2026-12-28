/**
 * The writes that change who is in a league: joining, being kicked, handing the league
 * over, leaving, and rotating the code that lets people in.
 *
 * Whether any of these is *allowed* is decided in `@movie-league/core`, which is pure
 * and testable exhaustively. What lives here is the write itself, plus the invariants
 * that only the database can hold -- capacity, and the fact that a league has exactly
 * one commissioner by both of the two records that name one.
 */

import { and, asc, count, eq, sql } from 'drizzle-orm'
import type { Db } from '../client'
import { leagueMembers, leagues, type LeagueRow } from '../schema'

/** A write refused by a rule this module owns, as opposed to one the database caught. */
export class RosterError extends Error {
  override readonly name = 'RosterError'
}

/**
 * How many members a league is actually running with.
 *
 * Active only: a departed member keeps their row so past standings stay attributable,
 * but they do not count toward capacity, toward the three needed to start a season, or
 * toward "everybody has submitted".
 */
export async function countActiveMembers(db: Db, leagueId: string): Promise<number> {
  const [tally] = await db
    .select({ activeMembers: count() })
    .from(leagueMembers)
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.status, 'active')))

  return tally?.activeMembers ?? 0
}

/**
 * Who the league is actually running with, in the order they joined.
 *
 * The same population `countActiveMembers` tallies, as a list: finalisation writes a
 * `round_results` row for every one of them, including a member who never submitted,
 * and the order is the one the standings use as their last tiebreak.
 */
export async function listActiveMemberIds(db: Db, leagueId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: leagueMembers.userId })
    .from(leagueMembers)
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.status, 'active')))
    .orderBy(asc(leagueMembers.joinedAt), asc(leagueMembers.userId))

  return rows.map((row) => row.userId)
}

/**
 * Everyone who has *ever* been in this league, departed members included.
 *
 * Not the same population as `listActiveMemberIds`, and the difference is the point.
 * A departed member keeps their `league_members` row so past standings stay
 * attributable -- and they keep their `submissions` and `round_results` rows too. Any
 * read that re-examines a finished round has to know they were there: `scoreRound` and
 * `roundBreakdown` both refuse a submission from somebody not in `members`, so a
 * results page built from the *active* roster throws the moment anyone is kicked.
 *
 * Finalisation still writes a row per ACTIVE member -- that is who the round was played
 * by. This is for reading one back afterwards.
 */
export async function listAllMemberIds(db: Db, leagueId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: leagueMembers.userId })
    .from(leagueMembers)
    .where(eq(leagueMembers.leagueId, leagueId))
    .orderBy(asc(leagueMembers.joinedAt), asc(leagueMembers.userId))

  return rows.map((row) => row.userId)
}

export interface JoinTarget {
  readonly league: LeagueRow
  readonly activeMembers: number
  readonly alreadyActiveMember: boolean
}

/**
 * What `canJoinLeague` needs that only a database can answer, from a code and a caller.
 * Null when no league holds the code -- including when it held it until a rotation a
 * moment ago, which is exactly what rotation is for.
 *
 * `seasonInProgress` is deliberately not folded in. Every route asks `isSeasonInProgress`
 * for itself, so there is one seam rather than one seam plus a field that quietly closed
 * over it -- which is what lets a test drive the locked-roster case through the real
 * route before `seasons` exists.
 */
export async function getJoinTarget(
  db: Db,
  inviteCode: string,
  userId: string,
): Promise<JoinTarget | null> {
  const [league] = await db
    .select()
    .from(leagues)
    .where(eq(leagues.inviteCode, inviteCode))
    .limit(1)
  if (!league) return null

  const [mine] = await db
    .select({ userId: leagueMembers.userId })
    .from(leagueMembers)
    .where(
      and(
        eq(leagueMembers.leagueId, league.id),
        eq(leagueMembers.userId, userId),
        eq(leagueMembers.status, 'active'),
      ),
    )
    .limit(1)

  return {
    league,
    activeMembers: await countActiveMembers(db, league.id),
    alreadyActiveMember: mine !== undefined,
  }
}

/**
 * Put someone in a league, whether or not they have been in it before.
 *
 * A departed member keeps their row -- the primary key is (league_id, user_id) and past
 * standings are attributed through it -- so a return is an UPDATE, not an INSERT. The
 * capacity trigger covers both, which is the only reason this can be a single statement
 * instead of a count-then-write.
 *
 * `joined_at` is reset, deliberately: it orders the roster, and someone who left months
 * ago should not reappear at the top of it. Nothing historical is attributed by it.
 *
 * `role` is reset to `member` for the same kind of reason -- a returning member must not
 * be handed back a commissioner role they held before they left.
 *
 * The `where` makes an already-active member a no-op rather than a conflict, so a
 * forwarded link or a double-tapped button is harmless.
 */
export async function joinLeague(
  db: Db,
  input: { leagueId: string; userId: string },
): Promise<void> {
  await db
    .insert(leagueMembers)
    .values({
      leagueId: input.leagueId,
      userId: input.userId,
      role: 'member',
      status: 'active',
    })
    .onConflictDoUpdate({
      target: [leagueMembers.leagueId, leagueMembers.userId],
      set: {
        role: 'member',
        status: 'active',
        departedAt: null,
        joinedAt: sql`now()`,
      },
      setWhere: eq(leagueMembers.status, 'departed'),
    })
}

/** A new code. The old one stops working the moment this commits. */
export async function rotateInviteCode(
  db: Db,
  leagueId: string,
  inviteCode: string,
): Promise<void> {
  await db.update(leagues).set({ inviteCode }).where(eq(leagues.id, leagueId))
}

/**
 * The commissioner showing a member the door. The row stays so past-season standings
 * remain attributable; only `status` and `departed_at` move, and the check constraint
 * on the table keeps those two honest about each other.
 */
export async function kickMember(
  db: Db,
  input: { leagueId: string; userId: string },
): Promise<void> {
  await db
    .update(leagueMembers)
    .set({ status: 'departed', departedAt: sql`now()` })
    .where(
      and(
        eq(leagueMembers.leagueId, input.leagueId),
        eq(leagueMembers.userId, input.userId),
        eq(leagueMembers.status, 'active'),
      ),
    )
}

/**
 * Move the commissioner role, in both of the places that record it.
 *
 * `leagues.commissioner_id` and `league_members.role` are not constrained to agree --
 * see DECISIONS.md -- so this transaction is the only thing keeping them in step, and
 * the test for it is the one that milestone note says M3 owes.
 *
 * Both updates are guarded and both check that they matched a row, so a successor who
 * is not a member, or a league whose ownership moved under us, rolls the whole thing
 * back rather than half-applying it.
 */
export async function transferCommissioner(
  db: Db,
  input: { leagueId: string; fromUserId: string; toUserId: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    await handOver(tx, input)
  })
}

/** The body of a hand-over, so leaving can reuse it inside its own transaction. */
async function handOver(
  tx: Db,
  input: { leagueId: string; fromUserId: string; toUserId: string },
): Promise<void> {
  const promoted = await tx
    .update(leagueMembers)
    .set({ role: 'commissioner' })
    .where(
      and(
        eq(leagueMembers.leagueId, input.leagueId),
        eq(leagueMembers.userId, input.toUserId),
        eq(leagueMembers.status, 'active'),
      ),
    )
    .returning({ userId: leagueMembers.userId })

  if (promoted.length === 0) {
    throw new RosterError('the successor is not an active member of this league')
  }

  await tx
    .update(leagueMembers)
    .set({ role: 'member' })
    .where(
      and(eq(leagueMembers.leagueId, input.leagueId), eq(leagueMembers.userId, input.fromUserId)),
    )

  // Guarded on the outgoing commissioner still being the one on record: two hand-overs
  // racing would otherwise both succeed and the loser would silently win.
  const owned = await tx
    .update(leagues)
    .set({ commissionerId: input.toUserId })
    .where(and(eq(leagues.id, input.leagueId), eq(leagues.commissionerId, input.fromUserId)))
    .returning({ id: leagues.id })

  if (owned.length === 0) {
    throw new RosterError('this league is no longer yours to hand over')
  }
}

/**
 * The commissioner handing over and departing in one write.
 *
 * The only departure anyone initiates themselves -- ordinary members have no way out
 * except being kicked. A successor is required by the caller's rules in core; here the
 * point is that the hand-over and the departure share a transaction, so the league can
 * never be left with members and no owner.
 */
export async function commissionerLeave(
  db: Db,
  input: { leagueId: string; userId: string; successorId: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    await handOver(tx, {
      leagueId: input.leagueId,
      fromUserId: input.userId,
      toUserId: input.successorId,
    })

    const departed = await tx
      .update(leagueMembers)
      .set({ status: 'departed', departedAt: sql`now()` })
      .where(
        and(
          eq(leagueMembers.leagueId, input.leagueId),
          eq(leagueMembers.userId, input.userId),
          eq(leagueMembers.status, 'active'),
        ),
      )
      .returning({ userId: leagueMembers.userId })

    if (departed.length === 0) {
      throw new RosterError('you are not an active member of this league')
    }
  })
}

/**
 * A commissioner alone in their league takes it with them. Memberships cascade from the
 * foreign key; profiles are not ours to delete.
 */
export async function deleteLeague(db: Db, leagueId: string): Promise<void> {
  await db.delete(leagues).where(eq(leagues.id, leagueId))
}
