export { createDb, type Db, type DbHandle } from './client'
export {
  leagueMembers,
  leagues,
  memberRole,
  memberStatus,
  profiles,
  rounds,
  roundStatus,
  schema,
  seasons,
  seasonStatus,
  type LeagueMemberRow,
  type LeagueRow,
  type MemberRole,
  type MemberStatus,
  type ProfileRow,
  type RoundRow,
  type RoundStatus,
  type SeasonRow,
  type SeasonStatus,
} from './schema'
export {
  createLeague,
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
  joinLeague,
  kickMember,
  RosterError,
  rotateInviteCode,
  transferCommissioner,
  type JoinTarget,
} from './queries/roster'
export {
  getRunningSeason,
  getSeasonLeagueId,
  isSeasonInProgress,
  SeasonError,
  startSeason,
  type StartedSeason,
  type StartSeasonInput,
} from './queries/seasons'
export {
  appendRound,
  cancelRound,
  countCountingRounds,
  extendDeadline,
  getRoundWithLeague,
  getSubmissionTimes,
  listRounds,
  resolveCurrentRound,
  RoundError,
  setPrompt,
  type CurrentRound,
  type ExtendableDeadline,
} from './queries/rounds'
export { ensureProfile, getProfile, setDisplayName, type EnsuredProfile } from './queries/profiles'
export {
  isConstraintViolation,
  inviteCodeUniqueConstraint,
  leagueCapacityConstraint,
  roundIndexPerSeasonConstraint,
  roundReplacedOnceConstraint,
} from './errors'
