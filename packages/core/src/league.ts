/**
 * League-level rules that are not scoring: what a league may be called, what time zone it
 * may keep, and what an invite code looks like. Pure, like everything else in this package
 * -- no clock, no randomness, no I/O. The caller supplies the random bytes.
 */

export class LeagueError extends Error {
  override readonly name = 'LeagueError'
}

const fail = (message: string): never => {
  throw new LeagueError(message)
}

/**
 * Exactly 32 characters, which is what makes `formatInviteCode` unbiased: 256 is a whole
 * number of alphabets, so every character is reachable from exactly 8 of the 256 byte
 * values. A 36-character alphabet (A-Z0-9) would make the first four characters 1/8 more
 * likely than the rest. M2 shipped a biased sampler for the same reason and had to redo
 * the analysis; see DECISIONS.md.
 *
 * O and I are dropped because 0 and 1 are the characters people type by mistake when
 * reading a code out of a message. With 0 and 1 gone, L is unambiguous and stays.
 */
export const inviteCodeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 32^6 = 1,073,741,824 codes, against a few dozen live leagues. */
export const inviteCodeLength = 6

/** One byte per character, since the alphabet divides 256 exactly. */
export const inviteCodeBytesNeeded = inviteCodeLength

/**
 * Render random bytes as an invite code. The caller is responsible for the bytes being
 * cryptographically random -- `crypto.getRandomValues(new Uint8Array(inviteCodeBytesNeeded))`
 * on the server. Keeping the randomness outside is what lets this be a pure function with
 * an exhaustive test, rather than something that has to be mocked.
 */
export function formatInviteCode(bytes: Uint8Array): string {
  if (bytes.length !== inviteCodeBytesNeeded) {
    fail(`invite code needs exactly ${inviteCodeBytesNeeded} bytes, got ${bytes.length}`)
  }

  let code = ''
  for (const byte of bytes) {
    code += inviteCodeAlphabet[byte % inviteCodeAlphabet.length]
  }
  return code
}

export const leagueNameMaxLength = 60

/** Trim the ends and collapse internal whitespace runs -- including newlines -- to one space. */
export function normaliseLeagueName(name: string): string {
  return name.trim().replace(/\s+/gu, ' ')
}

/**
 * Normalise, then reject what is left if it is empty, too long, or carries control
 * characters. Control characters survive the whitespace collapse (a NUL is not
 * whitespace) and would let a league name push text around wherever it is rendered.
 */
export function validateLeagueName(name: string): string {
  const normalised = normaliseLeagueName(name)

  if (normalised.length === 0) fail('league name cannot be empty')
  if (normalised.length > leagueNameMaxLength) {
    fail(`league name cannot exceed ${leagueNameMaxLength} characters`)
  }
  // \p{Cc} is the Unicode control category. Tab, newline and carriage return are also
  // controls but can never survive normaliseLeagueName, which treats them as whitespace.
  // Bidi and other format characters (\p{Cf}) are deliberately NOT rejected: the same
  // class carries the zero-width joiner that ordinary emoji sequences need.
  if (/\p{Cc}/u.test(normalised)) {
    fail('league name cannot contain control characters')
  }

  return normalised
}

/**
 * A league's time zone must be a real IANA zone, because SPEC.md § Durations adds days in
 * league-local calendar terms -- "+21 days" is the same wall-clock hour 21 local days
 * later, which only a zone with DST rules can answer.
 *
 * Checked against `Intl.supportedValuesOf('timeZone')` rather than by constructing a
 * formatter: the constructor accepts fixed offsets like '+01:00' and the legacy 'Etc/GMT+1'
 * aliases, neither of which has a calendar to add days in. The canonical list omits the
 * 'UTC' link, which is a legitimate choice for a league created without a browser to copy
 * a zone from, so it is allowed explicitly.
 */
const canonicalTimeZones: ReadonlySet<string> = new Set(Intl.supportedValuesOf('timeZone'))

export function isValidTimeZone(timeZone: string): boolean {
  return timeZone === 'UTC' || canonicalTimeZones.has(timeZone)
}

export function validateTimeZone(timeZone: string): string {
  if (!isValidTimeZone(timeZone)) fail(`unknown time zone: ${timeZone}`)
  return timeZone
}
