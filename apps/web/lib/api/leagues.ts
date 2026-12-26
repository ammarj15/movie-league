/**
 * Turning database rows into the JSON a client sees.
 *
 * Serialisation is explicit rather than spreading the row: a column added by a later
 * milestone then has to be named here before it reaches a browser, instead of appearing
 * in every response the moment it exists. SPEC.md § Visibility has several columns that
 * must never be returned early, and `...row` is how they would be.
 */

import type { LeagueDetail, LeagueSummary } from '@movie-league/db'

export const serialiseLeague = (league: LeagueSummary) => ({
  id: league.id,
  name: league.name,
  timeZone: league.timeZone,
  inviteCode: league.inviteCode,
  maxMembers: league.maxMembers,
  commissionerId: league.commissionerId,
  createdAt: league.createdAt.toISOString(),
  myRole: league.myRole,
  memberCount: league.memberCount,
})

export const serialiseLeagueDetail = (league: LeagueDetail) => ({
  ...serialiseLeague(league),
  members: league.members.map((member) => ({
    userId: member.userId,
    displayName: member.displayName,
    role: member.role,
    joinedAt: member.joinedAt.toISOString(),
  })),
})
