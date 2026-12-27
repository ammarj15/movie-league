export { createDb, type Db, type DbHandle } from './client'
export {
  leagueMembers,
  leagues,
  memberRole,
  memberStatus,
  profiles,
  schema,
  type LeagueMemberRow,
  type LeagueRow,
  type MemberRole,
  type MemberStatus,
  type ProfileRow,
} from './schema'
export {
  createLeague,
  findLeagueByInviteCode,
  getLeagueForMember,
  listLeaguesForUser,
  type LeagueDetail,
  type LeagueMemberSummary,
  type LeagueSummary,
  type NewLeague,
} from './queries/leagues'
export {
  commissionerLeave,
  deleteLeague,
  getJoinTarget,
  isSeasonInProgress,
  joinLeague,
  kickMember,
  RosterError,
  rotateInviteCode,
  transferCommissioner,
  type JoinTarget,
} from './queries/roster'
export { ensureProfile, getProfile, setDisplayName, type EnsuredProfile } from './queries/profiles'
export {
  isConstraintViolation,
  inviteCodeUniqueConstraint,
  leagueCapacityConstraint,
} from './errors'
