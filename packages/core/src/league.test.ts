import { describe, expect, it } from 'vitest'
import {
  canStartSeason,
  displayNameMaxLength,
  fallbackDisplayName,
  formatInviteCode,
  inviteCodeAlphabet,
  inviteCodeBytesNeeded,
  inviteCodeLength,
  isValidTimeZone,
  leagueNameMaxLength,
  membersNeededToStartSeason,
  normaliseLeagueName,
  validateDisplayName,
  validateLeagueName,
  LeagueError,
} from './league'

describe('invite codes', () => {
  const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)

  it('needs one byte per character', () => {
    expect(inviteCodeBytesNeeded).toBe(inviteCodeLength)
  })

  it('produces a code of the stated length from the stated alphabet', () => {
    const code = formatInviteCode(bytes(0, 1, 2, 3, 4, 5))

    expect(code).toHaveLength(inviteCodeLength)
    for (const character of code) {
      expect(inviteCodeAlphabet).toContain(character)
    }
  })

  it('maps each byte through the alphabet by index', () => {
    expect(formatInviteCode(bytes(0, 1, 2, 3, 4, 5))).toBe(
      [0, 1, 2, 3, 4, 5].map((i) => inviteCodeAlphabet[i]).join(''),
    )
  })

  it('has a 32-character alphabet, so folding a byte into it carries no modulo bias', () => {
    // 256 / 32 is exact. A 31- or 36-character alphabet would make the first few
    // characters measurably more likely -- the same mistake the M2 PRNG made with
    // modulo instead of rejection sampling, and the reason this is asserted rather
    // than assumed. See DECISIONS.md.
    expect(inviteCodeAlphabet).toHaveLength(32)
    expect(256 % inviteCodeAlphabet.length).toBe(0)
  })

  it('covers the whole byte range, every 32 bytes landing on the same character', () => {
    expect(formatInviteCode(bytes(0, 32, 64, 96, 128, 255))).toBe(
      [
        inviteCodeAlphabet[0],
        inviteCodeAlphabet[0],
        inviteCodeAlphabet[0],
        inviteCodeAlphabet[0],
        inviteCodeAlphabet[0],
        inviteCodeAlphabet[31],
      ].join(''),
    )
  })

  it('rejects a byte array of the wrong length rather than padding it', () => {
    expect(() => formatInviteCode(bytes(1, 2, 3))).toThrow(LeagueError)
    expect(() => formatInviteCode(bytes(1, 2, 3, 4, 5, 6, 7))).toThrow(LeagueError)
  })

  it('excludes characters that are misread when a code is typed from a message', () => {
    // A join code gets read aloud and retyped, so O/0 and I/1 are out. L stays: it is
    // only confusable with 1, which is already gone.
    for (const confusable of ['O', '0', 'I', '1']) {
      expect(inviteCodeAlphabet).not.toContain(confusable)
    }
    expect(inviteCodeAlphabet).toContain('L')
  })

  it('is upper case with no repeated characters', () => {
    expect(inviteCodeAlphabet).toBe(inviteCodeAlphabet.toUpperCase())
    expect(new Set(inviteCodeAlphabet).size).toBe(inviteCodeAlphabet.length)
  })
})

describe('league names', () => {
  it('accepts an ordinary name unchanged', () => {
    expect(validateLeagueName('Thursday Film Club')).toBe('Thursday Film Club')
  })

  it('trims surrounding whitespace and collapses runs inside', () => {
    expect(normaliseLeagueName('  Thursday   Film Club  ')).toBe('Thursday Film Club')
  })

  it('rejects a name that is empty or only whitespace', () => {
    expect(() => validateLeagueName('')).toThrow(LeagueError)
    expect(() => validateLeagueName('   ')).toThrow(LeagueError)
    expect(() => validateLeagueName('\t\n ')).toThrow(LeagueError)
  })

  it('rejects a name longer than the maximum, measured after normalising', () => {
    const atLimit = 'x'.repeat(leagueNameMaxLength)
    expect(validateLeagueName(`  ${atLimit}  `)).toBe(atLimit)
    expect(() => validateLeagueName('x'.repeat(leagueNameMaxLength + 1))).toThrow(LeagueError)
  })

  it('rejects control characters, which would let a name forge layout in the UI', () => {
    expect(() => validateLeagueName('Thursday\u0000Film Club')).toThrow(LeagueError)
    expect(() => validateLeagueName('Thursday\u0007Film Club')).toThrow(LeagueError)
    // A newline is whitespace, so it collapses to a space rather than being rejected.
    expect(validateLeagueName('Thursday\nFilm Club')).toBe('Thursday Film Club')
  })

  it('keeps non-ASCII names, which are ordinary and not a threat', () => {
    expect(validateLeagueName('Cinéma Vérité')).toBe('Cinéma Vérité')
    expect(validateLeagueName('映画リーグ')).toBe('映画リーグ')
  })
})

describe('time zones', () => {
  it('accepts IANA zones', () => {
    expect(isValidTimeZone('Europe/London')).toBe(true)
    expect(isValidTimeZone('America/New_York')).toBe(true)
  })

  it('accepts UTC, which the runtime omits from its canonical list', () => {
    // Intl.supportedValuesOf('timeZone') returns canonical zones only and leaves out
    // the UTC link. A server-created league with no browser zone to copy needs it.
    expect(Intl.supportedValuesOf('timeZone')).not.toContain('UTC')
    expect(isValidTimeZone('UTC')).toBe(true)
  })

  it('rejects anything the runtime does not know', () => {
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false)
    expect(isValidTimeZone('')).toBe(false)
    expect(isValidTimeZone('GMT+1')).toBe(false)
  })

  it('rejects fixed offsets, which have no DST rules to follow', () => {
    // SPEC.md § Durations adds days in league-local calendar terms, so a league needs a
    // zone with a calendar. Intl.DateTimeFormat accepts '+01:00' happily, which is
    // exactly why this is checked against a list rather than by construction.
    expect(() => new Intl.DateTimeFormat('en', { timeZone: '+01:00' })).not.toThrow()
    expect(isValidTimeZone('+01:00')).toBe(false)
    expect(isValidTimeZone('Etc/GMT+1')).toBe(false)
    expect(isValidTimeZone('GMT')).toBe(false)
  })
})

describe('fallback display names', () => {
  it('uses the local part of the email', () => {
    expect(fallbackDisplayName('ada@example.com')).toBe('ada')
  })

  it('never produces something validateDisplayName would reject', () => {
    // This runs inside sign-in. If it could produce an invalid name, a legal but awkward
    // address would lock its owner out of the app entirely -- a quoted local part can be
    // 64 characters long and can legally carry control characters.
    const awkward = [
      `${'x'.repeat(64)}@example.com`,
      'ada lovelace@example.com',
      '  spaced   out  @example.com',
      'ada\u0007lovelace@example.com',
      '@example.com',
      '',
      ' @example.com',
      `${'\u{1F469}\u200D\u{1F4BB}'.repeat(30)}@example.com`,
    ]

    for (const email of awkward) {
      expect(() => validateDisplayName(fallbackDisplayName(email))).not.toThrow()
    }
  })

  it('falls back to a word when the local part sanitises to nothing', () => {
    expect(fallbackDisplayName('@example.com')).toBe('Member')
    expect(fallbackDisplayName(' @example.com')).toBe('Member')
  })

  it('truncates a long local part rather than rejecting it', () => {
    const name = fallbackDisplayName(`${'x'.repeat(64)}@example.com`)
    expect([...name]).toHaveLength(displayNameMaxLength)
  })

  it('strips control characters rather than passing them on', () => {
    expect(fallbackDisplayName('ada\u0000lovelace@example.com')).toBe('adalovelace')
  })
})

describe('starting a season', () => {
  it('needs the league minimum, counting only active members', () => {
    expect(membersNeededToStartSeason(0)).toBe(3)
    expect(membersNeededToStartSeason(1)).toBe(2)
    expect(membersNeededToStartSeason(3)).toBe(0)
    expect(membersNeededToStartSeason(5)).toBe(0)
  })

  it('agrees with canStartSeason', () => {
    for (let members = 0; members <= 6; members += 1) {
      expect(canStartSeason(members)).toBe(membersNeededToStartSeason(members) === 0)
    }
  })
})
