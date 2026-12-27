import { describe, expect, it } from 'vitest'
import { maxLeagueSize, minLeagueSize } from './config'
import { inviteCodeAlphabet, inviteCodeLength, LeagueError } from './league'
import {
  canCommissionerLeave,
  canJoinLeague,
  canKickMember,
  canRotateInviteCode,
  canTransferCommissioner,
  normaliseInviteCode,
  rosterIsOpen,
  validateInviteCode,
} from './roster'

/** A canonical code, built from the alphabet so it cannot drift away from it. */
const canonical = inviteCodeAlphabet.slice(0, inviteCodeLength)

describe('normalising a typed invite code', () => {
  it('leaves a canonical code alone', () => {
    expect(normaliseInviteCode(canonical)).toBe(canonical)
  })

  it('uppercases, because a code is read off a screen and typed by hand', () => {
    expect(normaliseInviteCode(canonical.toLowerCase())).toBe(canonical)
  })

  it('strips surrounding and internal whitespace', () => {
    const spaced = `  ${canonical.slice(0, 3)} ${canonical.slice(3)}\n`
    expect(normaliseInviteCode(spaced)).toBe(canonical)
  })

  it('strips hyphens, including the dashes a phone keyboard substitutes', () => {
    // A code pasted out of a message can arrive with an en or em dash in it, because
    // iOS turns a typed hyphen into one. Rejecting that would look like a wrong code.
    for (const dash of ['-', '‐', '‑', '‒', '–', '—', '―']) {
      expect(normaliseInviteCode(`${canonical.slice(0, 3)}${dash}${canonical.slice(3)}`)).toBe(
        canonical,
      )
    }
  })

  it('does not map 0 to O or 1 to I', () => {
    // Neither O nor I is in the alphabet, so there is no "obvious" correction to make:
    // mapping 0 to O would invent a character the code cannot contain. The digits are
    // left exactly as typed and rejected by validation, which is the honest answer.
    expect(inviteCodeAlphabet).not.toContain('O')
    expect(inviteCodeAlphabet).not.toContain('I')
    expect(normaliseInviteCode('0OI1QQ')).toBe('0OI1QQ')
  })
})

describe('validating an invite code', () => {
  it('accepts a canonical code and returns it unchanged', () => {
    expect(validateInviteCode(canonical)).toBe(canonical)
  })

  it('accepts a lowercase, spaced, hyphenated code and returns the canonical form', () => {
    expect(
      validateInviteCode(` ${canonical.slice(0, 3).toLowerCase()}-${canonical.slice(3)} `),
    ).toBe(canonical)
  })

  it('accepts every character the generator can produce', () => {
    // 32 characters over a 6-character code: six codes cover the whole alphabet.
    for (let offset = 0; offset < inviteCodeAlphabet.length; offset += inviteCodeLength) {
      const chunk = inviteCodeAlphabet.slice(offset, offset + inviteCodeLength)
      const code = chunk.padEnd(inviteCodeLength, inviteCodeAlphabet[0])
      expect(validateInviteCode(code)).toBe(code)
    }
  })

  it('rejects a code of the wrong length', () => {
    expect(() => validateInviteCode(canonical.slice(0, -1))).toThrow(LeagueError)
    expect(() => validateInviteCode(canonical + inviteCodeAlphabet[0])).toThrow(LeagueError)
    expect(() => validateInviteCode('')).toThrow(LeagueError)
  })

  it('rejects the characters the alphabet deliberately omits', () => {
    for (const character of ['O', 'I', '0', '1']) {
      const code = character.repeat(inviteCodeLength)
      expect(() => validateInviteCode(code)).toThrow(LeagueError)
    }
  })

  it('rejects punctuation that survives normalisation', () => {
    expect(() => validateInviteCode('ABC_DE')).toThrow(LeagueError)
    expect(() => validateInviteCode('ABC/DE')).toThrow(LeagueError)
  })
})

describe('the window in which the roster may change', () => {
  it('is open until a season is in progress, and shut while one is', () => {
    expect(rosterIsOpen(false)).toBe(true)
    expect(rosterIsOpen(true)).toBe(false)
  })
})

describe('joining a league', () => {
  const join = (overrides: Partial<Parameters<typeof canJoinLeague>[0]> = {}) =>
    canJoinLeague({
      activeMembers: 1,
      maxMembers: maxLeagueSize,
      seasonInProgress: false,
      alreadyActiveMember: false,
      ...overrides,
    })

  it('admits a newcomer to a league with room', () => {
    expect(join()).toEqual({ outcome: 'join' })
  })

  it('admits a newcomer to the very last seat', () => {
    expect(join({ activeMembers: maxLeagueSize - 1 })).toEqual({ outcome: 'join' })
  })

  it('refuses a full league', () => {
    expect(join({ activeMembers: maxLeagueSize })).toEqual({
      outcome: 'refused',
      reason: 'full',
    })
  })

  it('refuses once a season is under way, because the roster locks at round 1', () => {
    expect(join({ seasonInProgress: true })).toEqual({
      outcome: 'refused',
      reason: 'season_underway',
    })
  })

  it('tells an existing member they are already in rather than treating it as an error', () => {
    expect(join({ alreadyActiveMember: true })).toEqual({ outcome: 'already_member' })
  })

  it('admits a one-member league, which is a valid joinable state', () => {
    // SPEC.md: a league of 1 or 2 is valid. 3 is a precondition for STARTING a season,
    // not for joining -- so nothing here consults minLeagueSize.
    expect(join({ activeMembers: 1, maxMembers: minLeagueSize })).toEqual({ outcome: 'join' })
  })

  const grid = () => {
    const cases: Parameters<typeof canJoinLeague>[0][] = []
    for (const maxMembers of [minLeagueSize, 4, maxLeagueSize]) {
      for (let activeMembers = 0; activeMembers <= maxMembers + 1; activeMembers += 1) {
        for (const seasonInProgress of [false, true]) {
          for (const alreadyActiveMember of [false, true]) {
            cases.push({ activeMembers, maxMembers, seasonInProgress, alreadyActiveMember })
          }
        }
      }
    }
    return cases
  }

  it('answers every combination of capacity, season state and membership', () => {
    // Exhaustive rather than sampled: the whole input space is four small dimensions,
    // so there is no reason to guess which corner matters.
    expect(grid()).not.toHaveLength(0)

    for (const input of grid()) {
      const decision = canJoinLeague(input)

      if (input.alreadyActiveMember) {
        // Deliberately ahead of every refusal: someone re-opening their own invite
        // link should be told they are already in, never "the league is full".
        expect(decision).toEqual({ outcome: 'already_member' })
        continue
      }

      if (input.seasonInProgress) {
        expect(decision).toEqual({ outcome: 'refused', reason: 'season_underway' })
        continue
      }

      expect(decision).toEqual(
        input.activeMembers < input.maxMembers
          ? { outcome: 'join' }
          : { outcome: 'refused', reason: 'full' },
      )
    }
  })

  it('never admits a newcomer to a league at or over capacity', () => {
    for (const input of grid()) {
      if (input.alreadyActiveMember) continue
      if (input.activeMembers < input.maxMembers) continue

      expect(canJoinLeague(input).outcome).toBe('refused')
    }
  })
})

describe('kicking a member', () => {
  const kick = (overrides: Partial<Parameters<typeof canKickMember>[0]> = {}) =>
    canKickMember({
      actorIsCommissioner: true,
      targetIsActiveMember: true,
      targetIsActor: false,
      seasonInProgress: false,
      ...overrides,
    })

  it('lets the commissioner kick another active member before a season starts', () => {
    expect(kick()).toEqual({ ok: true })
  })

  it('refuses anyone who is not the commissioner', () => {
    expect(kick({ actorIsCommissioner: false })).toEqual({
      ok: false,
      reason: 'not_commissioner',
    })
  })

  it('refuses once a season is under way, at every league size', () => {
    expect(kick({ seasonInProgress: true })).toEqual({ ok: false, reason: 'season_underway' })
  })

  it('refuses a target who is not an active member', () => {
    expect(kick({ targetIsActiveMember: false })).toEqual({
      ok: false,
      reason: 'target_not_a_member',
    })
  })

  it('refuses the commissioner kicking themselves, which is a hand-over or a leave', () => {
    expect(kick({ targetIsActor: true })).toEqual({ ok: false, reason: 'target_is_self' })
  })

  it('answers every combination', () => {
    for (const actorIsCommissioner of [false, true]) {
      for (const targetIsActiveMember of [false, true]) {
        for (const targetIsActor of [false, true]) {
          for (const seasonInProgress of [false, true]) {
            const decision = canKickMember({
              actorIsCommissioner,
              targetIsActiveMember,
              targetIsActor,
              seasonInProgress,
            })

            const allowed =
              actorIsCommissioner && !seasonInProgress && targetIsActiveMember && !targetIsActor

            expect(decision.ok).toBe(allowed)
          }
        }
      }
    }
  })
})

describe('rotating the invite code', () => {
  it('is the commissioner and nobody else', () => {
    expect(canRotateInviteCode({ actorIsCommissioner: true, seasonInProgress: false })).toEqual({
      ok: true,
    })
    expect(canRotateInviteCode({ actorIsCommissioner: false, seasonInProgress: false })).toEqual({
      ok: false,
      reason: 'not_commissioner',
    })
  })

  it('is allowed mid-season, alone among the roster powers', () => {
    // Not an oversight. A new code cannot admit anyone while canJoinLeague refuses
    // every join outright, so there is nothing for the roster lock to protect -- and
    // a commissioner who thinks a link has leaked should still be able to kill it.
    expect(canRotateInviteCode({ actorIsCommissioner: true, seasonInProgress: true })).toEqual({
      ok: true,
    })

    // Stated as a contrast, so a change to the rule breaks this pair and not just one
    // assertion hidden among the others.
    expect(
      canKickMember({
        actorIsCommissioner: true,
        targetIsActiveMember: true,
        targetIsActor: false,
        seasonInProgress: true,
      }).ok,
    ).toBe(false)
  })
})

describe('handing over the commissioner role', () => {
  const transfer = (overrides: Partial<Parameters<typeof canTransferCommissioner>[0]> = {}) =>
    canTransferCommissioner({
      actorIsCommissioner: true,
      successorIsActiveMember: true,
      successorIsActor: false,
      seasonInProgress: false,
      ...overrides,
    })

  it('lets the commissioner hand over to another active member', () => {
    expect(transfer()).toEqual({ ok: true })
  })

  it('refuses anyone who is not the commissioner', () => {
    expect(transfer({ actorIsCommissioner: false })).toEqual({
      ok: false,
      reason: 'not_commissioner',
    })
  })

  it('refuses mid-season, the same window as every other roster change', () => {
    expect(transfer({ seasonInProgress: true })).toEqual({
      ok: false,
      reason: 'season_underway',
    })
  })

  it('refuses a successor who is not an active member', () => {
    expect(transfer({ successorIsActiveMember: false })).toEqual({
      ok: false,
      reason: 'successor_not_a_member',
    })
  })

  it('refuses handing over to yourself rather than quietly doing nothing', () => {
    expect(transfer({ successorIsActor: true })).toEqual({
      ok: false,
      reason: 'successor_is_self',
    })
  })

  it('answers every combination', () => {
    for (const actorIsCommissioner of [false, true]) {
      for (const successorIsActiveMember of [false, true]) {
        for (const successorIsActor of [false, true]) {
          for (const seasonInProgress of [false, true]) {
            const decision = canTransferCommissioner({
              actorIsCommissioner,
              successorIsActiveMember,
              successorIsActor,
              seasonInProgress,
            })

            const allowed =
              actorIsCommissioner &&
              !seasonInProgress &&
              successorIsActiveMember &&
              !successorIsActor

            expect(decision.ok).toBe(allowed)
          }
        }
      }
    }
  })
})

describe('the commissioner leaving', () => {
  const leave = (overrides: Partial<Parameters<typeof canCommissionerLeave>[0]> = {}) =>
    canCommissionerLeave({
      actorIsCommissioner: true,
      seasonInProgress: false,
      otherActiveMembers: 2,
      successor: { isActiveMember: true, isActor: false },
      ...overrides,
    })

  it('hands over and departs when a successor is named', () => {
    expect(leave()).toEqual({ outcome: 'hand_over' })
  })

  it('deletes the league when the commissioner is its only member', () => {
    expect(leave({ otherActiveMembers: 0, successor: null })).toEqual({
      outcome: 'delete_league',
    })
  })

  it('refuses a member who is not the commissioner, because nobody else may leave', () => {
    // Per the product decision: there is no self-leave for ordinary members. The only
    // way out of a league for everyone else is being kicked.
    expect(leave({ actorIsCommissioner: false })).toEqual({
      outcome: 'refused',
      reason: 'not_commissioner',
    })
  })

  it('refuses mid-season', () => {
    expect(leave({ seasonInProgress: true })).toEqual({
      outcome: 'refused',
      reason: 'season_underway',
    })
  })

  it('refuses to leave a league ownerless when no successor is named', () => {
    expect(leave({ successor: null })).toEqual({
      outcome: 'refused',
      reason: 'successor_required',
    })
  })

  it('refuses a successor who is not an active member', () => {
    expect(leave({ successor: { isActiveMember: false, isActor: false } })).toEqual({
      outcome: 'refused',
      reason: 'successor_not_a_member',
    })
  })

  it('refuses nominating yourself', () => {
    expect(leave({ successor: { isActiveMember: true, isActor: true } })).toEqual({
      outcome: 'refused',
      reason: 'successor_is_self',
    })
  })

  it('refuses a successor named by a sole member, who has nobody to name', () => {
    expect(
      leave({ otherActiveMembers: 0, successor: { isActiveMember: false, isActor: false } }),
    ).toEqual({ outcome: 'refused', reason: 'successor_not_a_member' })
  })

  it('answers every combination', () => {
    const successors = [
      null,
      { isActiveMember: false, isActor: false },
      { isActiveMember: true, isActor: false },
      { isActiveMember: true, isActor: true },
    ]

    for (const actorIsCommissioner of [false, true]) {
      for (const seasonInProgress of [false, true]) {
        for (const otherActiveMembers of [0, 1, 4]) {
          for (const successor of successors) {
            const decision = canCommissionerLeave({
              actorIsCommissioner,
              seasonInProgress,
              otherActiveMembers,
              successor,
            })

            if (!actorIsCommissioner) {
              expect(decision).toEqual({ outcome: 'refused', reason: 'not_commissioner' })
              continue
            }
            if (seasonInProgress) {
              expect(decision).toEqual({ outcome: 'refused', reason: 'season_underway' })
              continue
            }
            if (otherActiveMembers === 0) {
              expect(decision).toEqual(
                successor === null
                  ? { outcome: 'delete_league' }
                  : { outcome: 'refused', reason: 'successor_not_a_member' },
              )
              continue
            }
            if (successor === null) {
              expect(decision).toEqual({ outcome: 'refused', reason: 'successor_required' })
              continue
            }
            if (!successor.isActiveMember) {
              expect(decision).toEqual({
                outcome: 'refused',
                reason: 'successor_not_a_member',
              })
              continue
            }
            if (successor.isActor) {
              expect(decision).toEqual({ outcome: 'refused', reason: 'successor_is_self' })
              continue
            }
            expect(decision).toEqual({ outcome: 'hand_over' })
          }
        }
      }
    }
  })

  it('never leaves a league with members but no commissioner', () => {
    for (const otherActiveMembers of [1, 2, 3, 4]) {
      for (const successor of [null, { isActiveMember: false, isActor: false }]) {
        const decision = canCommissionerLeave({
          actorIsCommissioner: true,
          seasonInProgress: false,
          otherActiveMembers,
          successor,
        })

        expect(decision.outcome).toBe('refused')
      }
    }
  })
})
