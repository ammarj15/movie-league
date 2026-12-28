import { describe, expect, it } from 'vitest'
import {
  canRecordWatch,
  filmCacheIsStale,
  lineupIsVisible,
  orderLineup,
  submittersAreVisible,
  validateReaction,
  type LineupEntry,
} from './watch'
import { filmCacheDays, reactionMaxLength } from './config'
import { addLocalDays } from './time'
import type { RoundPhase } from './round'

/**
 * SPEC.md § Watch, and the two visibility rules the lineup has to satisfy:
 *
 * > 2. **Submitter identity is hidden until the round is finalised.** During `watching`
 * >    and `voting`, the API must not return `submissions.user_id`, nor anything derived
 * >    from it, **nor an ordering that leaks it**.
 * > 3. **Reactions are hidden until finalised**, for the same reason.
 *
 * Every phase is named explicitly in the tests below rather than covered by a default,
 * because "which phases reveal a submitter" is the security property itself and a
 * phase added later must fail here rather than quietly inherit an answer.
 */
const phases: readonly RoundPhase[] = [
  'scheduled',
  'submitting',
  'watching',
  'voting',
  'awaiting_finalisation',
  'finalised',
  'cancelled',
  'expired',
]

describe('who may see the lineup', () => {
  it('reveals it from the moment submissions close, and never before', () => {
    const visible = phases.filter(lineupIsVisible)
    expect(visible).toEqual(['watching', 'voting', 'awaiting_finalisation', 'finalised'])
  })

  it('keeps it hidden from a round that never got there', () => {
    // A cancelled or expired round may well hold one or two films. Nobody is watching
    // them, the round will not score, and the members who picked them should be able to
    // pick them again -- `listPlayedTmdbIds` says so. Revealing them buys nothing.
    expect(lineupIsVisible('cancelled')).toBe(false)
    expect(lineupIsVisible('expired')).toBe(false)
  })
})

describe('who may see who submitted what', () => {
  it('is nobody, until the round finalises', () => {
    const visible = phases.filter(submittersAreVisible)
    expect(visible).toEqual(['finalised'])
  })

  it('still hides them while voting has closed but results are not written', () => {
    // `awaiting_finalisation` is the window between the last ballot being due and the
    // results being materialised. SPEC.md § Visibility rule 2 keys on FINALISED, not on
    // "voting is over": a round can sit here for as long as it takes the next request
    // to arrive, and a ballot cast in that window is still a ballot.
    expect(lineupIsVisible('awaiting_finalisation')).toBe(true)
    expect(submittersAreVisible('awaiting_finalisation')).toBe(false)
  })
})

describe('when a watch may be recorded or changed', () => {
  it('is exactly while there is still a ballot to cast', () => {
    const open = phases.filter(canRecordWatch)
    expect(open).toEqual(['watching', 'voting'])
  })

  it('closes when voting closes, not when the round finalises', () => {
    // SPEC.md § Watch step 4: "Reactions are private until results publish, and
    // editable until voting closes." The gap between the two is real -- a round in
    // `awaiting_finalisation` has closed voting and published nothing -- and a reaction
    // edited in it would change what results night says about a ballot already cast.
    expect(canRecordWatch('awaiting_finalisation')).toBe(false)
    expect(canRecordWatch('finalised')).toBe(false)
  })

  it('is closed while the lineup is still hidden', () => {
    expect(canRecordWatch('submitting')).toBe(false)
    expect(canRecordWatch('scheduled')).toBe(false)
  })
})

describe('a reaction', () => {
  it('is the text the member typed, trimmed', () => {
    expect(validateReaction('  loved it  ')).toBe('loved it')
  })

  it('collapses the newlines a textarea lets through', () => {
    // SPEC.md calls it "a one-line reaction" and the placeholder says "One line is
    // plenty". A reaction is rendered inline beside a film on results night, so a
    // pasted paragraph has to become a line rather than push the table around.
    expect(validateReaction('loved it\n\nthe first hour especially')).toBe(
      'loved it the first hour especially',
    )
  })

  it('is rejected when blank, which is how "I have not seen it" is said', () => {
    // SPEC.md § Watch step 3: "a blank or whitespace-only reaction is rejected, and
    // leaving it blank simply means no watch is recorded, i.e. you haven't seen it."
    // Rejected, not stored empty -- an empty reaction row is a claim to have watched
    // something with nothing to say about it, which is indistinguishable from a
    // mis-tap and would still count as a watch at results.
    expect(() => validateReaction('')).toThrow(/reaction cannot be empty/u)
    expect(() => validateReaction('   \n\t ')).toThrow(/reaction cannot be empty/u)
  })

  it('is rejected when it is longer than one line', () => {
    expect(() => validateReaction('x'.repeat(reactionMaxLength + 1))).toThrow(
      new RegExp(`cannot exceed ${reactionMaxLength} characters`, 'u'),
    )
    expect(validateReaction('x'.repeat(reactionMaxLength))).toHaveLength(reactionMaxLength)
  })

  it('counts an emoji as the one character the member typed', () => {
    // Code points, not UTF-16 units, exactly as league and display names are counted:
    // a family emoji is several units and one character to the person typing it.
    expect(() => validateReaction('👍'.repeat(reactionMaxLength))).not.toThrow()
  })

  it('is rejected when it carries control characters', () => {
    expect(() => validateReaction('loved\u0000it')).toThrow(/control characters/u)
  })
})

describe('the order the lineup is served in', () => {
  const entry = (tmdbId: number, title: string): LineupEntry => ({ tmdbId, title })

  it('is by title, not by when each film arrived', () => {
    // The ordering IS the leak. `submissions.created_at` is the column the phase
    // function reads, and the league page has been counting "2 of 3 films in" as they
    // landed -- so anyone watching the page knows the arrival order, and a lineup
    // served in it hands them the mapping from film to member. SPEC.md § Visibility
    // rule 2 names "an ordering that leaks it" as part of the rule.
    const arrivalOrder = [entry(1598, 'Collateral'), entry(949, 'Heat'), entry(238, 'The Big One')]
    expect(orderLineup(arrivalOrder).map((film) => film.title)).toEqual([
      'Collateral',
      'Heat',
      'The Big One',
    ])

    const reversed = [...arrivalOrder].reverse()
    expect(orderLineup(reversed)).toEqual(orderLineup(arrivalOrder))
  })

  it('breaks a tie on the tmdb id, so two identical titles still have one order', () => {
    const sameTitle = [entry(949, 'Heat'), entry(238, 'Heat')]
    expect(orderLineup(sameTitle).map((film) => film.tmdbId)).toEqual([238, 949])
  })

  it("does not depend on the server's locale", () => {
    // `localeCompare` with no locale reads the host's, so the same round could be
    // ordered differently by two serverless instances -- and a member who saw both
    // would learn that the order means something. Pinned to one locale.
    const films = [entry(1, 'Zabriskie Point'), entry(2, 'Ägypten'), entry(3, 'apocalypse now')]
    expect(orderLineup(films).map((film) => film.tmdbId)).toEqual([2, 3, 1])
  })

  it("leaves the caller's array alone", () => {
    const films = [entry(949, 'Heat'), entry(238, 'Collateral')]
    orderLineup(films)
    expect(films.map((film) => film.title)).toEqual(['Heat', 'Collateral'])
  })
})

describe('when a cached film is worth fetching again', () => {
  const timeZone = 'America/New_York'
  const cachedAt = new Date('2027-01-04T15:00:00Z')

  it('is not on the day it was cached', () => {
    expect(filmCacheIsStale(cachedAt, cachedAt, timeZone)).toBe(false)
  })

  it('is not one local day short of the window', () => {
    const almost = addLocalDays(cachedAt, filmCacheDays - 1, timeZone)
    expect(filmCacheIsStale(cachedAt, almost, timeZone)).toBe(false)
  })

  it('is at the window, and after it', () => {
    const due = addLocalDays(cachedAt, filmCacheDays, timeZone)
    expect(filmCacheIsStale(cachedAt, due, timeZone)).toBe(true)
    expect(filmCacheIsStale(cachedAt, new Date(due.getTime() + 1), timeZone)).toBe(true)
  })

  it('counts local days, so a DST boundary does not move it by an hour', () => {
    // The same discipline as every other duration in this package -- SPEC.md
    // § Durations: "+21 days" is the same wall-clock hour 21 local days later, not
    // 504 fixed hours. A cache window is not a deadline, but a rule that drifts an
    // hour twice a year is a rule nobody can reason about.
    const beforeSpring = new Date('2027-03-01T20:00:00Z')
    const due = addLocalDays(beforeSpring, 30, timeZone)
    expect(due.getTime() - beforeSpring.getTime()).toBe(30 * 24 * 3_600_000 - 3_600_000)
    expect(filmCacheIsStale(beforeSpring, new Date(due.getTime() - 1), timeZone)).toBe(false)
  })
})
