import { and, asc, count, eq, inArray } from 'drizzle-orm'
import type { Db } from '../client'
import { leagueMembers, leagues, profiles, type LeagueRow, type MemberRole } from '../schema'

export interface NewLeague {
  readonly name: string
  readonly timeZone: string
  readonly inviteCode: string
  readonly commissionerId: string
}

/**
 * A league and its commissioner's membership are written together or not at all. A
 * league with no members would be unreachable by every query below -- including the one
 * that would let its creator see it.
 */
export async function createLeague(db: Db, input: NewLeague): Promise<LeagueRow> {
  return db.transaction(async (tx) => {
    const [league] = await tx
      .insert(leagues)
      .values({
        name: input.name,
        timeZone: input.timeZone,
        inviteCode: input.inviteCode,
        commissionerId: input.commissionerId,
      })
      .returning()

    if (!league) throw new Error('league insert returned no row')

    await tx.insert(leagueMembers).values({
      leagueId: league.id,
      userId: input.commissionerId,
      role: 'commissioner',
      status: 'active',
    })

    return league
  })
}

export interface LeagueSummary extends LeagueRow {
  readonly myRole: MemberRole
  readonly memberCount: number
}

export interface LeagueMemberSummary {
  readonly userId: string
  readonly displayName: string
  readonly role: MemberRole
  readonly joinedAt: Date
}

export interface LeagueDetail extends LeagueSummary {
  readonly members: readonly LeagueMemberSummary[]
}

/**
 * Leagues the caller is an *active* member of. A departed member keeps their row for
 * past standings but loses access, so `status` is part of the join, not a filter applied
 * afterwards by whoever remembers to.
 */
export async function listLeaguesForUser(
  db: Db,
  userId: string,
): Promise<readonly LeagueSummary[]> {
  const rows = await db
    .select({ league: leagues, role: leagueMembers.role })
    .from(leagues)
    .innerJoin(
      leagueMembers,
      and(
        eq(leagueMembers.leagueId, leagues.id),
        eq(leagueMembers.userId, userId),
        eq(leagueMembers.status, 'active'),
      ),
    )
    .orderBy(asc(leagues.createdAt))

  if (rows.length === 0) return []

  const counts = await db
    .select({ leagueId: leagueMembers.leagueId, memberCount: count() })
    .from(leagueMembers)
    .where(
      and(
        inArray(
          leagueMembers.leagueId,
          rows.map((row) => row.league.id),
        ),
        eq(leagueMembers.status, 'active'),
      ),
    )
    .groupBy(leagueMembers.leagueId)

  const countByLeague = new Map(counts.map((row) => [row.leagueId, row.memberCount]))

  return rows.map((row) => ({
    ...row.league,
    myRole: row.role,
    memberCount: countByLeague.get(row.league.id) ?? 0,
  }))
}

/**
 * The league, or `null` when the caller is not an active member of it -- which is the
 * same answer as "no such league". SPEC.md § Visibility rule 1 requires a non-member to
 * get a 404 rather than a 403, because a 403 confirms the league exists. Returning null
 * for both cases is what makes the route unable to tell them apart, and therefore unable
 * to leak the difference by accident.
 */
export async function getLeagueForMember(
  db: Db,
  leagueId: string,
  userId: string,
): Promise<LeagueDetail | null> {
  const [row] = await db
    .select({ league: leagues, role: leagueMembers.role })
    .from(leagues)
    .innerJoin(
      leagueMembers,
      and(
        eq(leagueMembers.leagueId, leagues.id),
        eq(leagueMembers.userId, userId),
        eq(leagueMembers.status, 'active'),
      ),
    )
    .where(eq(leagues.id, leagueId))
    .limit(1)

  if (!row) return null

  const members = await db
    .select({
      userId: leagueMembers.userId,
      displayName: profiles.displayName,
      role: leagueMembers.role,
      joinedAt: leagueMembers.joinedAt,
    })
    .from(leagueMembers)
    .innerJoin(profiles, eq(profiles.id, leagueMembers.userId))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.status, 'active')))
    .orderBy(asc(leagueMembers.joinedAt))

  return {
    ...row.league,
    myRole: row.role,
    memberCount: members.length,
    members,
  }
}

/** Used by the join flow at M3; here because the unique index on it is M1's to prove. */
export async function findLeagueByInviteCode(
  db: Db,
  inviteCode: string,
): Promise<LeagueRow | null> {
  const [row] = await db.select().from(leagues).where(eq(leagues.inviteCode, inviteCode)).limit(1)
  return row ?? null
}
