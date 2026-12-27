/**
 * League-level rules that are not scoring: what a league may be called, what time zone it
 * may keep, and what an invite code looks like. Pure, like everything else in this package
 * -- no clock, no randomness, no I/O. The caller supplies the random bytes.
 */

import { minLeagueSize } from './config'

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

/**
 * A display name is shorter than a league name because it sits in a roster row and a
 * results table next to a score, where a long one wraps and breaks the column.
 */
export const displayNameMaxLength = 40

/** Trim the ends and collapse internal whitespace runs -- including newlines -- to one space. */
export function normaliseLeagueName(name: string): string {
  return name.trim().replace(/\s+/gu, ' ')
}

/** Same rule, named for its other use. Display names and league names normalise alike. */
export const normaliseDisplayName = normaliseLeagueName

/**
 * Normalise, then reject what is left if it is empty, too long, or carries control
 * characters. Control characters survive the whitespace collapse (a NUL is not
 * whitespace) and would let a league name push text around wherever it is rendered.
 */
export function validateLeagueName(name: string): string {
  return validateName(name, 'league name', leagueNameMaxLength)
}

/** The name a member is known by in a league. Same rules, a shorter limit. */
export function validateDisplayName(name: string): string {
  return validateName(name, 'display name', displayNameMaxLength)
}

/**
 * A round's prompt -- "best heist movie".
 *
 * Longer than a league name because it is a sentence rather than a label, and it gets
 * a whole line of the round panel to itself. Its own function rather than reusing
 * `validateLeagueName`, which until M4 is what the season routes called: a commissioner
 * writing a long prompt was told "league name cannot exceed 60 characters", which names
 * the wrong thing and states a limit SPEC.md never set for prompts.
 */
export const promptMaxLength = 120

export function validatePrompt(prompt: string): string {
  return validateName(prompt, 'prompt', promptMaxLength)
}

function validateName(name: string, label: string, maxLength: number): string {
  const normalised = normaliseLeagueName(name)

  // Code points, not UTF-16 units: an emoji is one character to the person typing it,
  // and counting units would also let a truncation split a surrogate pair.
  const length = [...normalised].length

  if (length === 0) fail(`${label} cannot be empty`)
  if (length > maxLength) {
    fail(`${label} cannot exceed ${maxLength} characters`)
  }
  // \p{Cc} is the Unicode control category. Tab, newline and carriage return are also
  // controls but can never survive normaliseLeagueName, which treats them as whitespace.
  // Bidi and other format characters (\p{Cf}) are deliberately NOT rejected: the same
  // class carries the zero-width joiner that ordinary emoji sequences need.
  if (/\p{Cc}/u.test(normalised)) {
    fail(`${label} cannot contain control characters`)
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

/**
 * A display name for someone who has not chosen one yet, derived from their email.
 *
 * **Must never throw.** It runs inside sign-in, and a 400 here would lock out a member
 * over a legal but awkward email address -- a quoted local part can be 64 characters and
 * can legally contain control characters. So this sanitises rather than validates, and
 * `validateDisplayName(fallbackDisplayName(x))` holds for every input.
 */
export function fallbackDisplayName(email: string): string {
  const local = email.split('@')[0] ?? ''
  const cleaned = normaliseDisplayName(local.replace(/\p{Cc}/gu, ''))
  const truncated = [...cleaned].slice(0, displayNameMaxLength).join('')

  return truncated.length > 0 ? truncated : 'Member'
}

/**
 * How many more members a league needs before a season can start.
 *
 * SPEC.md § "Starting a season requires 3 members": a round needs 3 submissions, so a
 * 2-person league could never run one. Lives here rather than in the page that happens to
 * display it, because `POST /api/leagues/:id/seasons` has to enforce the same number at
 * M4 and must not re-derive it.
 */
export function membersNeededToStartSeason(activeMembers: number): number {
  return Math.max(0, minLeagueSize - activeMembers)
}

export function canStartSeason(activeMembers: number): boolean {
  return membersNeededToStartSeason(activeMembers) === 0
}
