/**
 * Who may be in a league, and who may change that.
 *
 * Every rule here is a pure predicate over facts the caller has already looked up --
 * no clock, no database, no randomness. The routes do the counting and the reading;
 * this decides. That is what lets the whole space be tested exhaustively instead of
 * sampled, and what will let M4 flip `seasonInProgress` to a real answer without any
 * of these rules changing.
 */

import { inviteCodeAlphabet, inviteCodeLength, LeagueError } from './league'

const fail = (message: string): never => {
  throw new LeagueError(message)
}

/**
 * Everything a phone keyboard might put between the characters of a code read out of
 * a message: ordinary spaces and newlines, a hyphen, and the six Unicode dashes that
 * autocorrect substitutes for one. None of them can appear in a generated code, so
 * dropping them cannot turn one valid code into another.
 */
const separators = /[\s‐-―-]+/gu

/**
 * What the user typed, as the code we would have generated.
 *
 * Note what this deliberately does NOT do: map `0` to `O` or `1` to `I`. Neither
 * letter is in the alphabet -- they were dropped precisely so the digits are
 * unambiguous -- so there is no correction to make, and inventing one would accept a
 * code the generator cannot produce. The digits pass through and validation rejects
 * them, which tells the user their code is wrong rather than guessing at it.
 */
export function normaliseInviteCode(raw: string): string {
  return raw.replace(separators, '').toUpperCase()
}

/** Normalise, then reject anything the generator could not have produced. */
export function validateInviteCode(raw: string): string {
  const code = normaliseInviteCode(raw)

  if (code.length !== inviteCodeLength) {
    fail(`an invite code is ${inviteCodeLength} characters`)
  }
  for (const character of code) {
    if (!inviteCodeAlphabet.includes(character)) {
      fail(`an invite code only uses the characters ${inviteCodeAlphabet}`)
    }
  }

  return code
}

/**
 * The one rule governing when the roster may change at all.
 *
 * SPEC.md § Roster is locked: no joins, no kicks, no hand-overs once round 1 opens.
 * Every predicate below consults this rather than testing the flag itself, so M4 has
 * exactly one place to look when `seasonInProgress` stops being a constant.
 */
export const rosterIsOpen = (seasonInProgress: boolean): boolean => !seasonInProgress

export interface JoinInput {
  readonly activeMembers: number
  readonly maxMembers: number
  readonly seasonInProgress: boolean
  readonly alreadyActiveMember: boolean
}

export type JoinRefusal = 'full' | 'season_underway'

export type JoinDecision =
  | { readonly outcome: 'join' }
  | { readonly outcome: 'already_member' }
  | { readonly outcome: 'refused'; readonly reason: JoinRefusal }

/**
 * Redeeming an invite code.
 *
 * `already_member` is an outcome rather than a refusal because it is neither: the
 * caller asked to be in the league and they are in the league. The route answers 200
 * instead of 201 and the request is idempotent, which is what a forwarded link or a
 * double-tapped button needs.
 *
 * Nothing here consults `minLeagueSize`. Three members is a precondition for *starting
 * a season*, not for joining -- a league of one is a valid state and a perfectly good
 * thing to send an invite from.
 */
export function canJoinLeague(input: JoinInput): JoinDecision {
  // Ahead of both refusals on purpose. Telling someone who already holds one of the
  // five seats that the league is full is both confusing and false.
  if (input.alreadyActiveMember) return { outcome: 'already_member' }

  if (!rosterIsOpen(input.seasonInProgress)) {
    return { outcome: 'refused', reason: 'season_underway' }
  }
  if (input.activeMembers >= input.maxMembers) {
    return { outcome: 'refused', reason: 'full' }
  }

  return { outcome: 'join' }
}

export interface KickInput {
  readonly actorIsCommissioner: boolean
  readonly targetIsActiveMember: boolean
  readonly targetIsActor: boolean
  readonly seasonInProgress: boolean
}

export type KickRefusal =
  'not_commissioner' | 'season_underway' | 'target_not_a_member' | 'target_is_self'

export type Permission<Refusal> =
  { readonly ok: true } | { readonly ok: false; readonly reason: Refusal }

const allowed = { ok: true } as const
const refuse = <Refusal>(reason: Refusal): Permission<Refusal> => ({ ok: false, reason })

/**
 * The commissioner showing a member the door. The only way a membership ends:
 * ordinary members have no way to leave of their own accord, by decision -- see
 * DECISIONS.md.
 */
export function canKickMember(input: KickInput): Permission<KickRefusal> {
  if (!input.actorIsCommissioner) return refuse('not_commissioner')
  if (!rosterIsOpen(input.seasonInProgress)) return refuse('season_underway')
  if (!input.targetIsActiveMember) return refuse('target_not_a_member')
  // Kicking yourself is a hand-over or a departure, both of which have to say who
  // takes the league on. Letting it through here is how a league loses its owner.
  if (input.targetIsActor) return refuse('target_is_self')

  return allowed
}

export interface RotateInput {
  readonly actorIsCommissioner: boolean
  readonly seasonInProgress: boolean
}

export type RotateRefusal = 'not_commissioner'

/**
 * Issuing a new invite code, which retires whatever link has been forwarded around.
 *
 * **Deliberately allowed mid-season**, unlike every other power here -- which is why
 * this exists as a predicate rather than an `if` in the route. Rotation cannot admit
 * anyone while `canJoinLeague` is refusing every join outright, so the roster lock has
 * nothing to protect against; taking the power away would only stop a commissioner
 * acting on a link they believe has leaked. `seasonInProgress` is accepted and ignored
 * so that the decision is visible here, and so a future change of mind has one place to
 * make it. See DECISIONS.md.
 */
export function canRotateInviteCode(input: RotateInput): Permission<RotateRefusal> {
  if (!input.actorIsCommissioner) return refuse('not_commissioner')

  return allowed
}

export interface TransferInput {
  readonly actorIsCommissioner: boolean
  readonly successorIsActiveMember: boolean
  readonly successorIsActor: boolean
  readonly seasonInProgress: boolean
}

export type TransferRefusal =
  'not_commissioner' | 'season_underway' | 'successor_not_a_member' | 'successor_is_self'

/** Handing the role to someone else and staying in the league. */
export function canTransferCommissioner(input: TransferInput): Permission<TransferRefusal> {
  if (!input.actorIsCommissioner) return refuse('not_commissioner')
  if (!rosterIsOpen(input.seasonInProgress)) return refuse('season_underway')
  if (!input.successorIsActiveMember) return refuse('successor_not_a_member')
  // Refused rather than treated as a no-op: a hand-over to yourself reaching the API
  // means the picker sent the wrong id, and silently succeeding would hide that.
  if (input.successorIsActor) return refuse('successor_is_self')

  return allowed
}

export interface LeaveInput {
  readonly actorIsCommissioner: boolean
  readonly seasonInProgress: boolean
  readonly otherActiveMembers: number
  readonly successor: { readonly isActiveMember: boolean; readonly isActor: boolean } | null
}

export type LeaveRefusal =
  | 'not_commissioner'
  | 'season_underway'
  | 'successor_required'
  | 'successor_not_a_member'
  | 'successor_is_self'

export type LeaveDecision =
  | { readonly outcome: 'hand_over' }
  | { readonly outcome: 'delete_league' }
  | { readonly outcome: 'refused'; readonly reason: LeaveRefusal }

/**
 * The commissioner leaving, which is the only departure anyone initiates themselves.
 *
 * A successor is **required** rather than derived. SPEC.md used to hand the league to
 * the earliest-joined remaining member automatically; naming one is a deliberate act,
 * and the UI prompts for it. The consequence is that this function can never return a
 * state where members remain and nobody owns the league -- which is asserted directly,
 * not just implied by the branches.
 */
export function canCommissionerLeave(input: LeaveInput): LeaveDecision {
  if (!input.actorIsCommissioner) return { outcome: 'refused', reason: 'not_commissioner' }
  if (!rosterIsOpen(input.seasonInProgress)) {
    return { outcome: 'refused', reason: 'season_underway' }
  }

  // A commissioner alone in their league takes it with them. There is nobody to hand
  // it to, and an empty league is invisible to every query we have.
  if (input.otherActiveMembers === 0) {
    return input.successor === null
      ? { outcome: 'delete_league' }
      : { outcome: 'refused', reason: 'successor_not_a_member' }
  }

  if (input.successor === null) return { outcome: 'refused', reason: 'successor_required' }
  if (!input.successor.isActiveMember) {
    return { outcome: 'refused', reason: 'successor_not_a_member' }
  }
  if (input.successor.isActor) return { outcome: 'refused', reason: 'successor_is_self' }

  return { outcome: 'hand_over' }
}
