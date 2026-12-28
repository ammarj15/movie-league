import { describe, expect, it } from 'vitest'
import {
  canCancelRound,
  canEndSeasonEarly,
  canExtendDeadline,
  effectiveDeadlines,
  roundPhase,
  type RoundPhase,
  type RoundState,
  type RoundTimes,
} from './round'

/**
 * SPEC.md § "Phase is derived, not stored". Everything here is a pure function of
 * `(prompt presence, stored deadlines, submissions ordered by created_at, ballots,
 * active roster size, now)` -- there is no scheduler in this file and there does not
 * need to be one, which is the property the whole design exists to buy. The roster size
 * joined the list in M5 and the ballots in M7, when each phase gained a way to end
 * early; both are rows the database already holds, so nothing here became a
 * scheduler's decision.
 *
 * The fixture is a New York league whose round 1 opens 2027-01-04 10:00 local. January
 * is deliberate: the arithmetic here is about extensions and phases, and a DST boundary
 * in the middle of it would make every expectation harder to read than it needs to be.
 * Crossing one is `time.test.ts`'s job, and the season chain's.
 */
const ny = 'America/New_York'

const times: RoundTimes = {
  opensAt: new Date('2027-01-04T15:00:00Z'),
  // 2027-01-07 20:00 local, three local days on at the deadline hour.
  submissionClosesAt: new Date('2027-01-08T01:00:00Z'),
  // The two voting timestamps are FLOORS, written by planRound at the earliest instant
  // they could ever fall: 21 and 25 local days past `opensAt`, where they would land if
  // every member submitted the moment the round opened. They are not where voting
  // actually opens on a round that runs its deadline out -- that is the cascade below.
  votingOpensAt: new Date('2027-01-25T15:00:00Z'),
  votingClosesAt: new Date('2027-01-29T15:00:00Z'),
  originalSubmissionDeadline: new Date('2027-01-08T01:00:00Z'),
}

/** Where the chain actually falls for a round that waits out its deadline. */
const cascade = {
  votingOpens: new Date('2027-01-29T01:00:00Z'),
  votingCloses: new Date('2027-02-02T01:00:00Z'),
}

/** + 30 local days from the original deadline: 2027-02-06 20:00 local. */
const backstop = new Date('2027-02-07T01:00:00Z')

/**
 * Five active members by default, so the three-film fixtures below are a round that is
 * still waiting on two people. Early advancement needs *every* active member, and a
 * default of three would silently close half this file's rounds the moment the third
 * film landed.
 */
const round = (overrides: Partial<RoundState> = {}): RoundState => ({
  status: 'active',
  prompt: 'best heist movie',
  timeZone: ny,
  times,
  submittedAt: [],
  activeMembers: 5,
  ballotsCast: 0,
  ...overrides,
})

/** Three submissions, all arriving at the given instant or before it. */
const threeBy = (iso: string): readonly Date[] => [
  new Date('2027-01-05T12:00:00Z'),
  new Date('2027-01-05T18:00:00Z'),
  new Date(iso),
]

const at = (iso: string): Date => new Date(iso)

describe('the phase a round is in', () => {
  it('is scheduled before it opens', () => {
    expect(roundPhase(round(), at('2027-01-04T14:59:59Z'))).toBe('scheduled')
  })

  it('is submitting from the moment it opens', () => {
    expect(roundPhase(round(), times.opensAt)).toBe('submitting')
  })

  it('stays scheduled forever while the prompt is missing', () => {
    // SPEC.md: "A round with a null prompt cannot open: the season stalls in
    // `scheduled` and the commissioner is emailed daily until a prompt is set."
    // The timestamps are long past here and must not matter.
    const promptless = round({ prompt: null, submittedAt: threeBy('2027-01-06T09:00:00Z') })
    expect(roundPhase(promptless, at('2027-06-01T00:00:00Z'))).toBe('scheduled')
  })

  it('is submitting right up to the deadline, then watching', () => {
    const full = round({ submittedAt: threeBy('2027-01-06T09:00:00Z') })
    expect(roundPhase(full, at('2027-01-08T00:59:59Z'))).toBe('submitting')
    expect(roundPhase(full, times.submissionClosesAt)).toBe('watching')
  })

  it('is watching until voting opens, then voting', () => {
    const full = round({ submittedAt: threeBy('2027-01-06T09:00:00Z') })
    expect(roundPhase(full, at('2027-01-29T00:59:59Z'))).toBe('watching')
    expect(roundPhase(full, cascade.votingOpens)).toBe('voting')
  })

  it('awaits finalisation once voting closes', () => {
    const full = round({ submittedAt: threeBy('2027-01-06T09:00:00Z') })
    expect(roundPhase(full, at('2027-02-02T00:59:59Z'))).toBe('voting')
    expect(roundPhase(full, cascade.votingCloses)).toBe('awaiting_finalisation')
  })

  it('reports the two stored statuses whatever the clock says', () => {
    // These are the only two states `rounds.status` holds, because they record a
    // human decision and a completed write rather than the passage of time.
    const full = { submittedAt: threeBy('2027-01-06T09:00:00Z') }
    expect(roundPhase(round({ ...full, status: 'finalised' }), times.opensAt)).toBe('finalised')
    expect(roundPhase(round({ ...full, status: 'cancelled' }), times.opensAt)).toBe('cancelled')
  })
})

describe('a round that cannot fill', () => {
  it('keeps extending past its deadline rather than running thin', () => {
    // SPEC.md § Short rounds: a round needs 3 submissions to leave `submitting`.
    const thin = round({ submittedAt: [at('2027-01-05T12:00:00Z'), at('2027-01-05T18:00:00Z')] })
    expect(roundPhase(thin, at('2027-01-20T00:00:00Z'))).toBe('submitting')
  })

  it('expires once the backstop passes', () => {
    const thin = round({ submittedAt: [at('2027-01-05T12:00:00Z')] })
    expect(roundPhase(thin, at('2027-02-07T00:59:59Z'))).toBe('submitting')
    expect(roundPhase(thin, backstop)).toBe('expired')
  })

  it('expires with no submissions at all', () => {
    expect(roundPhase(round(), backstop)).toBe('expired')
  })

  it('defers expiry when the commissioner pushed the deadline past the backstop', () => {
    // SPEC.md: expiry keys off the EFFECTIVE close, not the raw backstop. "The
    // backstop caps the automatic extension; it does not override a human decision."
    const extended = round({
      submittedAt: [at('2027-01-05T12:00:00Z')],
      times: { ...times, submissionClosesAt: at('2027-03-02T01:00:00Z') },
    })
    expect(roundPhase(extended, at('2027-02-10T00:00:00Z'))).toBe('submitting')
    expect(roundPhase(extended, at('2027-03-02T01:00:00Z'))).toBe('expired')
  })

  it('can never expire once it reached three films', () => {
    // SPEC.md: "A round that has reached `watching` can never be cancelled or
    // expire." Films have been submitted and people are watching them.
    const full = round({ submittedAt: threeBy('2027-01-06T09:00:00Z') })
    expect(roundPhase(full, at('2027-09-01T00:00:00Z'))).toBe('awaiting_finalisation')
  })

  it('stays expired even if three films arrive long afterwards', () => {
    // The mirror of the test above, and the one that matters more: `expired` is
    // terminal. SPEC.md says "never reached 3 films", not "has fewer than 3 right
    // now" -- and by the time a late third film lands, a replacement round has
    // already been materialised against this one.
    const tooLate = round({ submittedAt: threeBy('2027-03-01T12:00:00Z') })
    expect(roundPhase(tooLate, at('2027-03-01T12:00:00Z'))).toBe('expired')
    expect(roundPhase(tooLate, at('2027-06-01T00:00:00Z'))).toBe('expired')
  })

  it('still runs a round whose third film arrived just inside the backstop', () => {
    // The boundary the rule above must not overreach: a film landing before the
    // effective close is in time, however many extensions it took to get there.
    // Ten increments take the close to the backstop itself, 2027-02-06 20:00 local,
    // so watching runs to 2027-02-27 20:00 and voting to 2027-03-03 20:00.
    const justInTime = round({ submittedAt: threeBy('2027-02-06T00:00:00Z') })
    expect(roundPhase(justInTime, at('2027-02-06T00:00:00Z'))).toBe('submitting')
    expect(roundPhase(justInTime, at('2027-02-20T00:00:00Z'))).toBe('watching')
    expect(roundPhase(justInTime, at('2027-03-01T00:00:00Z'))).toBe('voting')
  })

  it('cannot expire while still inside its original window', () => {
    expect(roundPhase(round(), at('2027-01-05T00:00:00Z'))).toBe('submitting')
  })
})

describe('the effective deadlines', () => {
  it('leaves a round that filled on time on the template chain', () => {
    const full = round({ submittedAt: threeBy('2027-01-06T09:00:00Z') })
    const schedule = effectiveDeadlines(full, at('2027-01-06T10:00:00Z'))

    expect(schedule.submissionCloses.toISOString()).toBe(times.submissionClosesAt.toISOString())
    expect(schedule.votingOpens.toISOString()).toBe(cascade.votingOpens.toISOString())
    expect(schedule.votingCloses.toISOString()).toBe(cascade.votingCloses.toISOString())
    expect(schedule.extensionIndex).toBe(0)
  })

  it('reports the backstop as thirty local days past the original deadline', () => {
    expect(effectiveDeadlines(round(), times.opensAt).backstop.toISOString()).toBe(
      backstop.toISOString(),
    )
  })

  it('extends by one increment when the third film arrives just late', () => {
    // The third film lands 2027-01-09, a day after the deadline. One 3-day
    // increment covers it: 2027-01-10 20:00 local.
    const late = round({ submittedAt: threeBy('2027-01-09T12:00:00Z') })
    const schedule = effectiveDeadlines(late, at('2027-01-09T12:00:00Z'))

    expect(schedule.submissionCloses.toISOString()).toBe('2027-01-11T01:00:00.000Z')
    expect(schedule.extensionIndex).toBe(1)
  })

  it('takes as many increments as it needs, in one step', () => {
    // 2027-01-15 20:00 local is eight days past the deadline, so the first
    // increment that clears it is the third: 2027-01-16 20:00 local. A loop that
    // extended once per missed tick would give a different -- and scheduler-
    // dependent -- answer.
    const veryLate = round({ submittedAt: threeBy('2027-01-16T01:00:00Z') })
    const schedule = effectiveDeadlines(veryLate, at('2027-01-16T01:00:00Z'))

    expect(schedule.submissionCloses.toISOString()).toBe('2027-01-17T01:00:00.000Z')
    expect(schedule.extensionIndex).toBe(3)
  })

  it('never extends past the backstop', () => {
    const thin = round({ submittedAt: [at('2027-01-05T12:00:00Z')] })
    const schedule = effectiveDeadlines(thin, at('2027-04-01T00:00:00Z'))
    expect(schedule.submissionCloses.toISOString()).toBe(backstop.toISOString())
  })

  it('cascades an extension to every downstream deadline', () => {
    // SPEC.md: a 10-day extension must not silently shrink the 21-day watching
    // window. Watching and voting are derived from the effective close, so the
    // whole chain shifts together.
    const late = round({ submittedAt: threeBy('2027-01-09T12:00:00Z') })
    const schedule = effectiveDeadlines(late, at('2027-01-09T12:00:00Z'))

    expect(schedule.votingOpens.toISOString()).toBe('2027-02-01T01:00:00.000Z')
    expect(schedule.votingCloses.toISOString()).toBe('2027-02-05T01:00:00.000Z')
    expect(schedule.votingOpens.getTime() - schedule.submissionCloses.getTime()).toBe(
      21 * 24 * 3_600_000,
    )
  })

  it('stops counting automatic extensions once a manual one overtakes them', () => {
    // SPEC.md § Data model makes extensionIndex the `occurrence` key for M9's
    // `round_extended` mail, which covers AUTO-extension only -- a commissioner's own
    // extension has its own kind. Reporting ten here would mail the league about ten
    // extensions that never happened.
    const manual = round({
      submittedAt: [at('2027-01-05T12:00:00Z')],
      times: { ...times, submissionClosesAt: at('2027-03-02T01:00:00Z') },
    })

    expect(effectiveDeadlines(manual, at('2027-02-10T00:00:00Z')).extensionIndex).toBe(0)
    // And the automatic count is still reported while it is the one governing.
    const auto = round({ submittedAt: [at('2027-01-05T12:00:00Z')] })
    expect(effectiveDeadlines(auto, at('2027-01-12T00:00:00Z')).extensionIndex).toBeGreaterThan(0)
  })

  it('respects a commissioner who pushed a live voting deadline out by hand', () => {
    // The max() at every link is what lets the cascade and a manual extension
    // coexist. A round in `watching` or `voting` can never be cancelled, so this
    // is the only tool available for a stuck one -- recomputing the chain purely
    // from the template would discard it.
    const stuck = round({
      submittedAt: threeBy('2027-01-06T09:00:00Z'),
      times: { ...times, votingClosesAt: at('2027-02-20T01:00:00Z') },
    })
    const schedule = effectiveDeadlines(stuck, at('2027-02-02T00:00:00Z'))

    expect(schedule.votingCloses.toISOString()).toBe('2027-02-20T01:00:00.000Z')
    expect(roundPhase(stuck, at('2027-02-10T00:00:00Z'))).toBe('voting')
  })

  /**
   * The three `auto*` values are the same deadlines before `max()` with the stored
   * column: where the rules alone put them. They exist so that M9 can DETECT a manual
   * extension rather than record one -- a stored deadline strictly above its automatic
   * value can only have been put there by a human, because nothing else is allowed to
   * write one. See SPEC.md § Data model on `voting_opens_at`.
   */
  describe('the deadlines before any human touched them', () => {
    it('reports the floors as below the cascade, so a floor is never mistaken for a decision', () => {
      const waiting = round({ submittedAt: threeBy('2027-01-06T09:00:00Z') })
      const schedule = effectiveDeadlines(waiting, at('2027-01-09T00:00:00Z'))

      expect(schedule.autoSubmissionCloses).toEqual(times.submissionClosesAt)
      expect(schedule.autoVotingOpens.toISOString()).toBe(cascade.votingOpens.toISOString())
      expect(schedule.autoVotingCloses.toISOString()).toBe(cascade.votingCloses.toISOString())
      expect(schedule.autoVotingOpens.getTime()).toBeGreaterThan(times.votingOpensAt.getTime())
    })

    it('leaves the automatic value below a deadline the commissioner pushed out', () => {
      const stuck = round({
        submittedAt: threeBy('2027-01-06T09:00:00Z'),
        times: { ...times, votingClosesAt: at('2027-02-20T01:00:00Z') },
      })
      const schedule = effectiveDeadlines(stuck, at('2027-02-02T00:00:00Z'))

      expect(schedule.votingCloses.toISOString()).toBe('2027-02-20T01:00:00.000Z')
      expect(schedule.autoVotingCloses.toISOString()).toBe(cascade.votingCloses.toISOString())
    })

    /**
     * An extension the tick has persisted must read as automatic, or every later tick
     * would announce it again as the commissioner's doing.
     */
    it('equals the stored column once the tick has persisted an extension', () => {
      const extended = round({
        times: { ...times, submissionClosesAt: at('2027-01-11T01:00:00Z') },
      })
      const schedule = effectiveDeadlines(extended, at('2027-01-09T00:00:00Z'))

      expect(schedule.autoSubmissionCloses.toISOString()).toBe('2027-01-11T01:00:00.000Z')
      expect(schedule.submissionCloses.toISOString()).toBe('2027-01-11T01:00:00.000Z')
    })
  })
})

describe('the guarantee that a missing scheduler changes nothing', () => {
  /**
   * SPEC.md states this as the point of the whole design: "a missed or delayed
   * scheduler run never changes any member's score, deadline or phase. It delays
   * email, nothing else." These are the tests that make it true rather than
   * aspirational.
   */
  const thirdFilm = '2027-01-09T12:00:00Z'
  const lagging = round({ submittedAt: threeBy(thirdFilm) })
  /** The same round, with a tick having written the derived value to the column. */
  const ticked = round({
    submittedAt: threeBy(thirdFilm),
    times: {
      ...times,
      submissionClosesAt: at('2027-01-11T01:00:00Z'),
      votingOpensAt: at('2027-02-01T01:00:00Z'),
      votingClosesAt: at('2027-02-05T01:00:00Z'),
    },
  })

  const instants = [
    '2027-01-09T13:00:00Z',
    '2027-01-11T01:00:00Z',
    '2027-01-25T00:00:00Z',
    '2027-02-01T01:00:00Z',
    '2027-02-05T01:00:00Z',
  ]

  it('derives the same deadlines whether or not the tick ran', () => {
    for (const iso of instants) {
      expect(effectiveDeadlines(lagging, at(iso))).toEqual(effectiveDeadlines(ticked, at(iso)))
    }
  })

  it('derives the same phase whether or not the tick ran', () => {
    for (const iso of instants) {
      expect(roundPhase(lagging, at(iso))).toBe(roundPhase(ticked, at(iso)))
    }
  })

  it('is monotone: the third film arriving never pulls a deadline back', () => {
    // The naive rule -- extend only while there are fewer than 3 films -- fails
    // here. With the scheduler down, a round sitting at 2 films shows an extended
    // deadline; the third film arrives, the condition goes false, and the deadline
    // snaps back to the stored past value, jumping the round straight to
    // `watching` and robbing members 4 and 5 of a window they would have had.
    const now = at('2027-01-09T12:00:00Z')
    const before = effectiveDeadlines(
      round({ submittedAt: [at('2027-01-05T12:00:00Z'), at('2027-01-05T18:00:00Z')] }),
      now,
    )
    const after = effectiveDeadlines(round({ submittedAt: threeBy(now.toISOString()) }), now)

    expect(after.submissionCloses.getTime()).toBeGreaterThanOrEqual(
      before.submissionCloses.getTime(),
    )
    expect(roundPhase(round({ submittedAt: threeBy(now.toISOString()) }), now)).toBe('submitting')
  })

  it('never goes backwards as the clock advances', () => {
    const thin = round({ submittedAt: [at('2027-01-05T12:00:00Z')] })
    let previous = 0
    for (let day = 4; day <= 40; day += 1) {
      const now = new Date(times.opensAt.getTime() + (day - 4) * 24 * 3_600_000)
      const close = effectiveDeadlines(thin, now).submissionCloses.getTime()
      expect(close).toBeGreaterThanOrEqual(previous)
      previous = close
    }
  })
})

describe('a phase that ends when its work is done', () => {
  /**
   * SPEC.md § "A phase ends when its work is done". A deadline is a backstop, not a
   * schedule: `submitting` ends the moment every active member has submitted, and the
   * whole chain moves in with it so watching keeps its full 21 local days.
   *
   * A league of three, so "everyone" and "the three-film minimum" are the same number
   * and the fixtures stay short. The 5-member case is the one below it.
   */
  const threeMember = (submittedAt: readonly Date[], overrides: Partial<RoundState> = {}) =>
    round({ activeMembers: 3, submittedAt, ...overrides })

  /** All three in, the last at 2027-01-06 04:00 local -- two days inside the deadline. */
  const allIn = [at('2027-01-05T12:00:00Z'), at('2027-01-05T18:00:00Z'), at('2027-01-06T09:00:00Z')]
  const lastFilm = at('2027-01-06T09:00:00Z')

  it('reveals the lineup the instant the last member submits', () => {
    expect(roundPhase(threeMember(allIn.slice(0, 2)), at('2027-01-06T08:59:59Z'))).toBe(
      'submitting',
    )
    expect(roundPhase(threeMember(allIn), lastFilm)).toBe('watching')
  })

  it('gives watching its full 21 local days, measured from the actual close', () => {
    // "A league of five who all submit on the first evening starts watching that
    // evening rather than three days later, and nobody's watch window is shortened."
    const schedule = effectiveDeadlines(threeMember(allIn), lastFilm)

    expect(schedule.submissionsClosedAt.toISOString()).toBe(lastFilm.toISOString())
    expect(schedule.votingOpens.getTime() - schedule.submissionsClosedAt.getTime()).toBe(
      21 * 24 * 3_600_000,
    )
  })

  it('finishes the round sooner, rather than only starting it sooner', () => {
    // The stored chain has voting opening 2027-01-28 20:00 local and closing
    // 2027-02-01 20:00. Closing two days early moves both in by the same two days.
    const schedule = effectiveDeadlines(threeMember(allIn), lastFilm)

    expect(schedule.votingOpens.toISOString()).toBe('2027-01-27T09:00:00.000Z')
    expect(schedule.votingCloses.toISOString()).toBe('2027-01-31T09:00:00.000Z')
    expect(schedule.votingOpens.getTime()).toBeLessThan(cascade.votingOpens.getTime())
  })

  it('walks the whole chain through at the earlier times', () => {
    const full = threeMember(allIn)
    expect(roundPhase(full, at('2027-01-27T08:59:59Z'))).toBe('watching')
    expect(roundPhase(full, at('2027-01-27T09:00:00Z'))).toBe('voting')
    expect(roundPhase(full, at('2027-01-31T08:59:59Z'))).toBe('voting')
    expect(roundPhase(full, at('2027-01-31T09:00:00Z'))).toBe('awaiting_finalisation')
  })

  it('leaves the deadline itself exactly where it was', () => {
    // The one min() in a document full of max(). What ends early is the PHASE; the
    // deadline still only ever moves later, which is what keeps every other rule in
    // this file monotone.
    const schedule = effectiveDeadlines(threeMember(allIn), lastFilm)

    expect(schedule.submissionCloses.toISOString()).toBe(times.submissionClosesAt.toISOString())
    expect(schedule.closedEarlyAt?.toISOString()).toBe(lastFilm.toISOString())
  })

  it('reports no early close when the round is still waiting on someone', () => {
    const schedule = effectiveDeadlines(round({ submittedAt: allIn }), lastFilm)

    expect(schedule.closedEarlyAt).toBeNull()
    expect(schedule.submissionsClosedAt.toISOString()).toBe(times.submissionClosesAt.toISOString())
  })

  it('is suspended by one quiet member, as it should be', () => {
    // "One person who never submits means no early close, and the deadline and the
    // auto-extension govern exactly as before. The feature speeds up a league that is
    // keeping up; it does nothing for one that is not."
    const waiting = round({ submittedAt: allIn })

    expect(roundPhase(waiting, lastFilm)).toBe('submitting')
    expect(roundPhase(waiting, at('2027-01-08T00:59:59Z'))).toBe('submitting')
    expect(roundPhase(waiting, times.submissionClosesAt)).toBe('watching')
  })

  it('never closes a round that has not reached three films', () => {
    // Belt and braces against a roster that should be impossible: a league cannot
    // start a season with two members and cannot lose one mid-season. A round of two
    // films is the degenerate case the minimum exists to prevent, and "everybody has
    // submitted" must not be a way round it.
    const two = round({ activeMembers: 2, submittedAt: allIn.slice(0, 2) })

    expect(roundPhase(two, lastFilm)).toBe('submitting')
    expect(effectiveDeadlines(two, lastFilm).closedEarlyAt).toBeNull()
  })

  it('beats a manual extension, deliberately', () => {
    // SPEC.md: "If a commissioner extended a stuck round and the missing ballot then
    // arrives, the round ends -- the extension existed to buy time for work that has
    // now happened." The same applies to a stuck submission deadline.
    const extended = threeMember(allIn, {
      times: { ...times, submissionClosesAt: at('2027-03-02T01:00:00Z') },
    })

    expect(roundPhase(extended, lastFilm)).toBe('watching')
    expect(effectiveDeadlines(extended, lastFilm).submissionsClosedAt.toISOString()).toBe(
      lastFilm.toISOString(),
    )
  })

  it('closes early against an auto-extended deadline too', () => {
    // Three films, the last arriving a day after the original deadline, so the round
    // had auto-extended to 2027-01-10 20:00 local. The close is still the film, not
    // the extension -- and the chain runs 21 days from it.
    const late = [
      at('2027-01-05T12:00:00Z'),
      at('2027-01-06T12:00:00Z'),
      at('2027-01-09T12:00:00Z'),
    ]
    const schedule = effectiveDeadlines(threeMember(late), at('2027-01-09T12:00:00Z'))

    expect(schedule.submissionCloses.toISOString()).toBe('2027-01-11T01:00:00.000Z')
    expect(schedule.submissionsClosedAt.toISOString()).toBe('2027-01-09T12:00:00.000Z')
    expect(schedule.votingOpens.toISOString()).toBe('2027-01-30T12:00:00.000Z')
  })

  it('still honours a voting deadline the commissioner pushed out by hand', () => {
    // The hard case the early close has to coexist with. The stored voting_opens_at
    // is a FLOOR, but the value a round is created with is only the template -- and
    // if the template counted as a floor, closing early could never move anything.
    // What makes them distinguishable is that all five timestamps are written
    // together from `opens_at`, so only a human can put one LATER than the template.
    const stuck = threeMember(allIn, {
      times: { ...times, votingOpensAt: at('2027-02-20T01:00:00Z') },
    })
    const schedule = effectiveDeadlines(stuck, at('2027-02-01T00:00:00Z'))

    expect(schedule.votingOpens.toISOString()).toBe('2027-02-20T01:00:00.000Z')
    expect(roundPhase(stuck, at('2027-02-01T00:00:00Z'))).toBe('watching')
    // And the cascade still carries the manual value downstream.
    expect(schedule.votingCloses.toISOString()).toBe('2027-02-24T01:00:00.000Z')
  })

  it('is monotone: once the work is done the round never reopens', () => {
    const full = threeMember(allIn)
    let previous = ''
    const order = ['submitting', 'watching', 'voting', 'awaiting_finalisation']

    for (let hour = 0; hour <= 24 * 30; hour += 6) {
      const phase = roundPhase(full, new Date(times.opensAt.getTime() + hour * 3_600_000))
      if (previous !== '') {
        expect(order.indexOf(phase)).toBeGreaterThanOrEqual(order.indexOf(previous))
      }
      previous = phase
    }
  })

  it('derives the same answer whether or not a tick ever ran', () => {
    // Nothing about the early close is persisted, so a missed tick has nothing to
    // miss -- and a tick that DID run, writing the auto-extended deadline into the
    // column, must not change the answer either. The round below extended once
    // before its third film landed, so there is a value for a tick to have written.
    const late = [
      at('2027-01-05T12:00:00Z'),
      at('2027-01-06T12:00:00Z'),
      at('2027-01-09T12:00:00Z'),
    ]
    const lagging = threeMember(late)
    const ticked = threeMember(late, {
      times: { ...times, submissionClosesAt: at('2027-01-11T01:00:00Z') },
    })

    for (const iso of ['2027-01-09T12:00:00Z', '2027-01-20T00:00:00Z', '2027-01-30T12:00:00Z']) {
      expect(effectiveDeadlines(lagging, at(iso))).toEqual(effectiveDeadlines(ticked, at(iso)))
      expect(roundPhase(lagging, at(iso))).toBe(roundPhase(ticked, at(iso)))
    }
  })
})

describe('voting ending when every ballot is in', () => {
  /**
   * The second half of SPEC.md § "A phase ends when its work is done": `voting` ends
   * the moment every eligible voter has balloted, and the round moves to
   * `awaiting finalisation`.
   *
   * What M7 adds is the **derivation**. Writing `round_results` and opening the next
   * round is M8's finalisation, and it is lazy -- so the phase has to be true before
   * anything is materialised, or the round would sit in `voting` with nothing left to
   * wait for and reactions still editable against ballots that can never change.
   */
  const allIn = [at('2027-01-05T12:00:00Z'), at('2027-01-05T18:00:00Z'), at('2027-01-06T09:00:00Z')]
  const threeMember = (ballotsCast: number) =>
    round({ activeMembers: 3, submittedAt: allIn, ballotsCast })

  /** The chain for that round: voting opens 2027-01-27 and closes 2027-01-31, both 09:00Z. */
  const whileVoting = at('2027-01-28T00:00:00Z')

  it('waits while a ballot is still outstanding', () => {
    expect(roundPhase(threeMember(0), whileVoting)).toBe('voting')
    expect(roundPhase(threeMember(2), whileVoting)).toBe('voting')
  })

  it('ends the moment the last ballot lands', () => {
    expect(roundPhase(threeMember(3), whileVoting)).toBe('awaiting_finalisation')
  })

  it('counts eligible voters, not members', () => {
    // "An eligible voter is a member with a submission in this round -- a member who
    // did not submit cannot vote, so the round must not wait for them." Five members,
    // three of whom submitted, so the round waited out its deadline; three ballots is
    // every ballot there will ever be.
    const twoQuiet = round({ submittedAt: threeBy('2027-01-06T09:00:00Z'), ballotsCast: 3 })

    expect(roundPhase({ ...twoQuiet, ballotsCast: 2 }, at('2027-01-30T00:00:00Z'))).toBe('voting')
    expect(roundPhase(twoQuiet, at('2027-01-30T00:00:00Z'))).toBe('awaiting_finalisation')
  })

  it('never walks a round forward out of watching', () => {
    // Defensive, and the reason the check is placed after the voting-opens comparison
    // rather than before it. A ballot cannot be cast during `watching` -- the route
    // refuses it and `canSubmitBallot` is the predicate -- but a derivation that
    // skipped `voting` entirely on a bad row would hide the lineup's whole voting
    // window, and nothing downstream would ever notice.
    expect(roundPhase(threeMember(3), at('2027-01-20T00:00:00Z'))).toBe('watching')
  })

  it('leaves the voting deadline exactly where it was', () => {
    // The same min()/max() distinction as the submission close: what ends early is the
    // PHASE. Nothing here may pull a deadline in, because a deadline that moved would
    // be one M9 could mail a 48-hour warning against and then contradict.
    const early = effectiveDeadlines(threeMember(3), whileVoting)
    const waiting = effectiveDeadlines(threeMember(0), whileVoting)

    expect(early).toEqual(waiting)
    expect(early.votingCloses.toISOString()).toBe('2027-01-31T09:00:00.000Z')
  })

  it('is still beaten by the stored statuses', () => {
    const cancelled = round({ status: 'cancelled', activeMembers: 3, submittedAt: allIn })
    const finalised = threeMember(3)

    expect(roundPhase(cancelled, whileVoting)).toBe('cancelled')
    expect(roundPhase({ ...finalised, status: 'finalised' }, whileVoting)).toBe('finalised')
  })

  it('beats a voting deadline the commissioner pushed out by hand', () => {
    // SPEC.md § Edge cases: "The commissioner extended a deadline, then the last
    // ballot arrives -- the round ends. The extension bought time for work that has
    // now happened."
    const extended = round({
      activeMembers: 3,
      submittedAt: allIn,
      ballotsCast: 3,
      times: { ...times, votingClosesAt: at('2027-03-01T01:00:00Z') },
    })

    expect(roundPhase({ ...extended, ballotsCast: 2 }, whileVoting)).toBe('voting')
    expect(roundPhase(extended, whileVoting)).toBe('awaiting_finalisation')
  })

  it('is monotone: a round whose ballots are all in never returns to voting', () => {
    const full = threeMember(3)
    const order = ['submitting', 'watching', 'voting', 'awaiting_finalisation']
    let previous = ''

    for (let hour = 0; hour <= 24 * 30; hour += 6) {
      const phase = roundPhase(full, new Date(times.opensAt.getTime() + hour * 3_600_000))
      if (previous !== '') {
        expect(order.indexOf(phase)).toBeGreaterThanOrEqual(order.indexOf(previous))
      }
      previous = phase
    }
    expect(previous).toBe('awaiting_finalisation')
  })

  it('never reports voting over on a round that never reached three films', () => {
    // `ballotsCast >= submittedAt.length` is trivially true at zero of zero, and would
    // be true again for two ballots on a two-film round. Neither may walk an unfilled
    // round anywhere: it extends until the backstop and then expires, which is the
    // whole point of the three-film minimum. The minimum is therefore checked here as
    // well as in the submission close.
    const empty = round({ activeMembers: 3, submittedAt: [], ballotsCast: 0 })
    const two = round({ activeMembers: 3, submittedAt: allIn.slice(0, 2), ballotsCast: 2 })
    const pastBackstop = at('2027-02-08T00:00:00Z')

    expect(roundPhase(empty, whileVoting)).toBe('submitting')
    expect(roundPhase(two, whileVoting)).toBe('submitting')
    expect(roundPhase(empty, pastBackstop)).toBe('expired')
    expect(roundPhase(two, pastBackstop)).toBe('expired')
  })
})

describe('what the commissioner may do to a round', () => {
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

  it('allows a direct cancel only while the round is still submitting', () => {
    // SPEC.md § Round lifecycle: `submitting -> cancelled` is the commissioner's
    // own transition. A `scheduled` or `expired` round can also end up cancelled,
    // but only as a consequence of ending the season -- never from this button.
    expect(phases.filter(canCancelRound)).toEqual(['submitting'])
  })

  it('refuses to end a season while anyone is watching or voting', () => {
    // There is no coherent standing to publish: the round can be neither
    // cancelled nor finalised.
    expect(canEndSeasonEarly('watching')).toBe('rejected')
    expect(canEndSeasonEarly('voting')).toBe('rejected')
  })

  it('allows ending a season while the round has nothing to protect', () => {
    expect(canEndSeasonEarly('scheduled')).toBe('allowed')
    expect(canEndSeasonEarly('submitting')).toBe('allowed')
    expect(canEndSeasonEarly('expired')).toBe('allowed')
  })

  it('finalises an awaiting round first, because it has a real result', () => {
    expect(canEndSeasonEarly('awaiting_finalisation')).toBe('finalise_first')
  })

  it('has an answer for every phase', () => {
    for (const phase of phases) {
      expect(['allowed', 'finalise_first', 'rejected']).toContain(canEndSeasonEarly(phase))
    }
  })

  it('accepts a deadline pushed later and refuses one pulled earlier', () => {
    // SPEC.md: "The API rejects it rather than appearing to accept it." The
    // derivation would silently ignore an earlier value, which looks to the
    // commissioner like it worked.
    const stored = cascade.votingCloses
    expect(canExtendDeadline(stored, at('2027-02-03T01:00:00Z'))).toBe(true)
    expect(canExtendDeadline(stored, at('2027-02-01T01:00:00Z'))).toBe(false)
  })

  it('refuses a deadline that does not move', () => {
    expect(canExtendDeadline(cascade.votingCloses, new Date(cascade.votingCloses))).toBe(false)
  })
})
