import { describe, expect, it } from 'vitest'
import {
  dueNotifications,
  notificationKinds,
  type DueNotification,
  type LeagueNotificationFacts,
  type NotificationKind,
  type RoundNotificationFacts,
} from './notifications'
import type { RoundState, RoundTimes } from './round'

/**
 * SPEC.md § Notifications is a table of triggers; this is that table, asserted.
 *
 * Everything here is pure. The scheduler does not appear in this file and does not need
 * to: what is due is a function of the rows the database already holds and the clock,
 * which is the property `roundPhase` has and for the same reason -- a tick that ran
 * late must send the mail late, never send different mail.
 *
 * The timestamps are `round.test.ts`'s, deliberately: a New York league whose round 1
 * opens 2027-01-04 10:00 local, January so that no DST boundary muddies a deadline. A
 * reader who has understood the phases already knows what they mean.
 *
 * The default roster is **four** members with **three** films in, which is a round that
 * waits its deadline out -- early advancement needs every active member, and a default
 * of three would close half this file's rounds the moment the third film landed. The
 * early-close cases say so by naming a three-member league.
 */
const ny = 'America/New_York'

const times: RoundTimes = {
  opensAt: new Date('2027-01-04T15:00:00Z'),
  // 2027-01-07 20:00 local, three local days on at the deadline hour.
  submissionClosesAt: new Date('2027-01-08T01:00:00Z'),
  // Floors, at the earliest instant each could ever fall -- 21 and 25 local days past
  // `opensAt` -- not where the chain lands for a round that waits its deadline out.
  votingOpensAt: new Date('2027-01-25T15:00:00Z'),
  votingClosesAt: new Date('2027-01-29T15:00:00Z'),
  originalSubmissionDeadline: new Date('2027-01-08T01:00:00Z'),
}

/** Where the chain actually falls for this round: 21 and 25 days past the real close. */
const cascade = {
  votingOpens: new Date('2027-01-29T01:00:00Z'),
  votingCloses: new Date('2027-02-02T01:00:00Z'),
}

const alice = 'alice'
const bob = 'bob'
const carol = 'carol'
const dave = 'dave'
const roster = [alice, bob, carol, dave]

const roundId = 'round-1'
const seasonId = 'season-1'

/** Three films in on the first evening, all well before the deadline. */
const threeIn: readonly Date[] = [
  new Date('2027-01-05T12:00:00Z'),
  new Date('2027-01-05T13:00:00Z'),
  new Date('2027-01-05T14:00:00Z'),
]

const state = (overrides: Partial<RoundState> = {}): RoundState => ({
  status: 'active',
  prompt: 'best heist movie',
  timeZone: ny,
  times,
  submittedAt: [],
  activeMembers: roster.length,
  ballotsCast: 0,
  ...overrides,
})

const current = (overrides: Partial<RoundNotificationFacts> = {}): RoundNotificationFacts => ({
  roundId,
  state: state(),
  submitterIds: [],
  voterIds: [],
  ...overrides,
})

const league = (overrides: Partial<LeagueNotificationFacts> = {}): LeagueNotificationFacts => ({
  commissionerId: alice,
  activeMemberIds: roster,
  current: current(),
  latestFinalisedRoundId: null,
  endedSeasonId: null,
  latestReplacedRoundId: null,
  ...overrides,
})

/** Alice, Bob and Carol have picked; Dave has not, so nothing closes early. */
const threeOfFour = (overrides: Partial<RoundNotificationFacts> = {}) =>
  current({
    state: state({ submittedAt: threeIn }),
    submitterIds: [alice, bob, carol],
    ...overrides,
  })

const at = (iso: string) => new Date(iso)

const kindsOf = (due: readonly DueNotification[]): NotificationKind[] =>
  due.map((notification) => notification.kind)

const find = (due: readonly DueNotification[], kind: NotificationKind): DueNotification => {
  const found = due.find((notification) => notification.kind === kind)
  if (!found) throw new Error(`expected a ${kind} notification, got ${kindsOf(due).join(', ')}`)
  return found
}

describe('dueNotifications', () => {
  describe('a round open for submissions', () => {
    it('tells everyone the round has opened', () => {
      const due = dueNotifications(league(), at('2027-01-04T15:05:00Z'))

      expect(kindsOf(due)).toEqual(['round_opened'])
      expect(find(due, 'round_opened')).toMatchObject({
        subjectType: 'round',
        subjectId: roundId,
        occurrence: '',
        recipients: roster,
      })
    })

    it('says nothing at all before the round opens', () => {
      expect(dueNotifications(league(), at('2027-01-04T14:00:00Z'))).toEqual([])
    })

    /**
     * SPEC.md § Notifications: "Submission deadline in 48h | only those who haven't
     * submitted". Emailing a member who has already picked to tell them to pick is the
     * fastest way to teach a league to ignore the mail.
     */
    it('warns only the members who have not submitted, 48 hours out', () => {
      const due = dueNotifications(league({ current: threeOfFour() }), at('2027-01-06T01:00:00Z'))

      expect(find(due, 'submission_48h')).toMatchObject({
        occurrence: times.submissionClosesAt.toISOString(),
        recipients: [dave],
      })
    })

    it('does not warn before the 48 hours begin', () => {
      const due = dueNotifications(league({ current: threeOfFour() }), at('2027-01-06T00:59:00Z'))

      expect(kindsOf(due)).not.toContain('submission_48h')
    })

    /**
     * Not a redaction -- a round every member has submitted to has already closed
     * early and is being watched, so there is no submission deadline left to warn
     * about. SPEC.md § "A phase ends when its work is done".
     */
    it('cannot warn once everybody has submitted, because the round has moved on', () => {
      const due = dueNotifications(
        league({
          activeMemberIds: [alice, bob, carol],
          current: current({
            state: state({ submittedAt: threeIn, activeMembers: 3 }),
            submitterIds: [alice, bob, carol],
          }),
        }),
        at('2027-01-06T01:00:00Z'),
      )

      expect(kindsOf(due)).toEqual(['lineup_revealed'])
    })

    /**
     * The warning's occurrence is the deadline it refers to, so an extension makes the
     * next warning a DISTINCT row rather than a duplicate of one already sent. SPEC.md
     * § Data model calls this out as the easy one to miss.
     */
    it('keys the warning on the deadline, so an extended round warns again', () => {
      const extended = at('2027-01-11T01:00:00Z')
      const due = dueNotifications(
        league({
          current: threeOfFour({
            state: state({
              submittedAt: threeIn,
              times: { ...times, submissionClosesAt: extended },
            }),
          }),
        }),
        at('2027-01-09T01:00:00Z'),
      )

      expect(find(due, 'submission_48h').occurrence).toBe(extended.toISOString())
    })
  })

  describe('a round that is not filling', () => {
    /**
     * The occurrence is the DERIVED extension index, never `rounds.extension_count` --
     * which records what has been announced and under-counts every missed tick.
     */
    it('announces each automatic extension as its own occurrence', () => {
      const first = dueNotifications(league(), at('2027-01-08T02:00:00Z'))
      expect(find(first, 'round_extended')).toMatchObject({ occurrence: '1', recipients: roster })

      const second = dueNotifications(league(), at('2027-01-11T02:00:00Z'))
      expect(find(second, 'round_extended').occurrence).toBe('2')
    })

    it('announces nothing while the round is still inside its original deadline', () => {
      expect(kindsOf(dueNotifications(league(), at('2027-01-07T02:00:00Z')))).not.toContain(
        'round_extended',
      )
    })

    /**
     * An expired round is terminal, and the replacement materialised against it is the
     * only durable record that it ever expired -- expiry is pure clock and stores
     * nothing. So the notice is keyed on the replacement's `replaces_round_id`, which
     * covers a commissioner's cancel too: `cancelRound` writes the replacement in the
     * same transaction.
     */
    it('tells everyone when a round has been replaced', () => {
      const due = dueNotifications(
        league({
          current: current({ roundId: 'round-2', state: state({ prompt: null }) }),
          latestReplacedRoundId: roundId,
        }),
        at('2027-02-08T01:00:00Z'),
      )

      expect(find(due, 'round_cancelled')).toMatchObject({
        subjectType: 'round',
        subjectId: roundId,
        occurrence: '',
        recipients: roster,
      })
    })

    /**
     * Read at the league level, not off the current round. `endSeasonEarly` leaves no
     * running season at all, so a commissioner who cancels a round and ends the season
     * two minutes later used to take the notice with them -- the same loss mode that
     * cost `results_published` its email across a season boundary.
     */
    it('still tells everyone when the season has ended and there is no current round', () => {
      const due = dueNotifications(
        league({ current: null, latestReplacedRoundId: roundId, endedSeasonId: seasonId }),
        at('2027-02-08T01:00:00Z'),
      )

      expect(kindsOf(due)).toEqual(['round_cancelled', 'season_ended'])
      expect(find(due, 'round_cancelled').subjectId).toBe(roundId)
    })
  })

  describe('a round being watched and voted on', () => {
    it('tells everyone the lineup is out', () => {
      const due = dueNotifications(league({ current: threeOfFour() }), at('2027-01-09T01:00:00Z'))

      expect(find(due, 'lineup_revealed')).toMatchObject({
        subjectId: roundId,
        occurrence: '',
        recipients: roster,
      })
      expect(kindsOf(due)).not.toContain('round_opened')
    })

    it('tells everyone when voting opens', () => {
      const due = dueNotifications(league({ current: threeOfFour() }), at('2027-01-29T02:00:00Z'))

      expect(find(due, 'voting_opened')).toMatchObject({ recipients: roster })
      expect(kindsOf(due)).not.toContain('lineup_revealed')
    })

    /**
     * An eligible voter is a member with a submission in this round -- a member who did
     * not submit cannot vote, and must not be nagged to. Dave is on the roster, is not
     * in this list, and is not warned.
     */
    it('warns only eligible voters who have not balloted, 48 hours out', () => {
      const due = dueNotifications(
        league({
          current: threeOfFour({
            state: state({ submittedAt: threeIn, ballotsCast: 1 }),
            submitterIds: [alice, bob, carol],
            voterIds: [alice],
          }),
        }),
        at('2027-01-31T01:00:00Z'),
      )

      expect(find(due, 'voting_48h')).toMatchObject({
        occurrence: cascade.votingCloses.toISOString(),
        recipients: [bob, carol],
      })
    })

    it('does not warn before the 48 hours begin', () => {
      const due = dueNotifications(
        league({
          current: threeOfFour({
            state: state({ submittedAt: threeIn, ballotsCast: 1 }),
            submitterIds: [alice, bob, carol],
            voterIds: [alice],
          }),
        }),
        at('2027-01-31T00:59:00Z'),
      )

      expect(kindsOf(due)).not.toContain('voting_48h')
    })
  })

  describe('a deadline the commissioner moved by hand', () => {
    /**
     * There is no flag and no log. SPEC.md § Data model forbids anything from
     * persisting into `voting_opens_at` or `voting_closes_at` except a manual
     * extension, and the tick persists into `submission_closes_at` only the value the
     * automatic rule already derived -- so a stored deadline strictly ABOVE its
     * automatic value can only have been put there by a human. That comparison is the
     * detection.
     *
     * League-wide visibility is the only check on that power, which is why this kind
     * exists at all: the derived extension index never moves for a manual extension, so
     * `round_extended` would stay silent.
     */
    it('tells everyone, naming the deadline that moved', () => {
      const pushed = at('2027-01-12T01:00:00Z')
      const due = dueNotifications(
        league({
          current: current({ state: state({ times: { ...times, submissionClosesAt: pushed } }) }),
        }),
        at('2027-01-08T15:00:00Z'),
      )

      expect(find(due, 'deadline_extended')).toMatchObject({
        subjectId: roundId,
        occurrence: `submissionCloses:${pushed.toISOString()}`,
        recipients: roster,
      })
    })

    it('tells everyone about a stuck voting round the commissioner extended', () => {
      const pushed = at('2027-02-09T01:00:00Z')
      const due = dueNotifications(
        league({
          current: threeOfFour({
            state: state({ submittedAt: threeIn, times: { ...times, votingClosesAt: pushed } }),
          }),
        }),
        at('2027-02-03T01:00:00Z'),
      )

      expect(find(due, 'deadline_extended').occurrence).toBe(`votingCloses:${pushed.toISOString()}`)
    })

    /**
     * A `scheduled` round has all five timestamps rebased the moment its prompt is
     * written, so a deadline on one is a placeholder rather than a decision. The
     * commissioner is being nagged for a prompt; they are not owed a bulletin about a
     * date that is about to be thrown away.
     */
    it('says nothing about a round that has not opened yet', () => {
      const due = dueNotifications(
        league({
          current: current({
            state: state({
              prompt: null,
              times: { ...times, submissionClosesAt: at('2027-01-12T01:00:00Z') },
            }),
          }),
        }),
        at('2027-01-05T13:00:00Z'),
      )

      expect(kindsOf(due)).toEqual(['prompt_needed'])
    })

    /**
     * The floors `planRound` writes sit BELOW the cascade by construction, and the
     * automatic extension persists exactly what it derived. Neither is a human, and
     * neither may produce this email -- which would otherwise fire on every round in
     * the league, every tick, forever.
     */
    it('is silent for the floors planRound writes and the extension the tick persists', () => {
      const waiting = dueNotifications(
        league({ current: threeOfFour() }),
        at('2027-01-09T01:00:00Z'),
      )
      expect(kindsOf(waiting)).not.toContain('deadline_extended')
      // The cascade really is above the stored floor here, which is the case that would
      // misfire if the comparison were made against the floor rather than the cascade.
      expect(cascade.votingOpens.getTime()).toBeGreaterThan(times.votingOpensAt.getTime())

      const persisted = dueNotifications(
        league({
          // What the tick stores after one automatic extension: the value it derived.
          current: current({
            state: state({ times: { ...times, submissionClosesAt: at('2027-01-11T01:00:00Z') } }),
          }),
        }),
        at('2027-01-09T01:00:00Z'),
      )
      expect(kindsOf(persisted)).not.toContain('deadline_extended')
    })
  })

  describe('results and the season', () => {
    /**
     * Keyed on the finalised round, NOT on a transition the tick witnessed. M8 made
     * finalisation lazy, so the common case is that a page load finalises the round and
     * the tick never sees it happen -- a kind that fired on "the tick finalised
     * something" would never fire at all for a league that is keeping up.
     */
    it('tells everyone when a round has results, however it got them', () => {
      const due = dueNotifications(
        league({ current: null, latestFinalisedRoundId: roundId }),
        at('2027-02-03T01:00:00Z'),
      )

      expect(find(due, 'results_published')).toMatchObject({
        subjectType: 'round',
        subjectId: roundId,
        occurrence: '',
        recipients: roster,
      })
    })

    it('tells everyone the season is over, keyed on the season', () => {
      const due = dueNotifications(
        league({ current: null, endedSeasonId: seasonId }),
        at('2027-02-03T01:00:00Z'),
      )

      expect(find(due, 'season_ended')).toMatchObject({
        subjectType: 'season',
        subjectId: seasonId,
        occurrence: '',
        recipients: roster,
      })
    })
  })

  describe('a season stalled for want of a prompt', () => {
    const stalled = league({ current: current({ state: state({ prompt: null }) }) })

    /**
     * SPEC.md § Edge cases: "Season stalls in `scheduled`; commissioner emailed daily
     * until a prompt is set." Daily, so the occurrence is the league-local DATE -- a
     * tick every five minutes must produce one row a day, not 288.
     */
    it('nags the commissioner, once per league-local day', () => {
      const morning = dueNotifications(stalled, at('2027-01-05T13:00:00Z'))
      expect(find(morning, 'prompt_needed')).toMatchObject({
        subjectType: 'round',
        subjectId: roundId,
        occurrence: '2027-01-05',
        recipients: [alice],
      })

      expect(
        find(dueNotifications(stalled, at('2027-01-05T13:05:00Z')), 'prompt_needed'),
      ).toMatchObject({ occurrence: '2027-01-05' })
      expect(
        find(dueNotifications(stalled, at('2027-01-06T13:00:00Z')), 'prompt_needed'),
      ).toMatchObject({ occurrence: '2027-01-06' })
    })

    /**
     * The date is the LEAGUE's, not UTC's. 2027-01-06 00:30 UTC is still the 5th in New
     * York, and a nag keyed on the UTC date would send a second one that evening.
     */
    it('uses the league-local date, not the UTC one', () => {
      expect(
        find(dueNotifications(stalled, at('2027-01-06T00:30:00Z')), 'prompt_needed'),
      ).toMatchObject({ occurrence: '2027-01-05' })
    })

    it('says nothing to a round that is merely waiting to open', () => {
      const due = dueNotifications(league(), at('2027-01-04T14:00:00Z'))

      expect(kindsOf(due)).not.toContain('prompt_needed')
    })
  })

  describe('what it refuses to send', () => {
    it('sends nothing for a league with no running season and no history', () => {
      expect(dueNotifications(league({ current: null }), at('2027-01-05T13:00:00Z'))).toEqual([])
    })

    /**
     * A notification with no recipients is a row that would be claimed and then sent to
     * nobody, and the claim is what makes the retry safe. Dropping it here keeps the
     * two in step.
     */
    it('never returns a notification with no recipients', () => {
      expect(dueNotifications(league({ activeMemberIds: [] }), at('2027-01-04T15:05:00Z'))).toEqual(
        [],
      )
    })

    it('sends nothing about a finalised round beyond its results', () => {
      const due = dueNotifications(
        league({
          current: threeOfFour({ state: state({ status: 'finalised', submittedAt: threeIn }) }),
          latestFinalisedRoundId: roundId,
        }),
        at('2027-02-03T01:00:00Z'),
      )

      expect(kindsOf(due)).toEqual(['results_published'])
    })

    it('sends nothing about a cancelled round beyond the notice that it is over', () => {
      const due = dueNotifications(
        league({ current: current({ state: state({ status: 'cancelled' }) }) }),
        at('2027-01-06T01:00:00Z'),
      )

      expect(due).toEqual([])
    })
  })

  /**
   * The order is fixed so that a tick's output, its logs and its tests read the same
   * way every run -- and it is the order a league experiences them in.
   */
  it('returns its kinds in a stable order', () => {
    const due = dueNotifications(
      league({
        current: current({
          state: state({ times: { ...times, submissionClosesAt: at('2027-01-12T01:00:00Z') } }),
        }),
        latestReplacedRoundId: 'round-0',
        latestFinalisedRoundId: 'round-minus-1',
        endedSeasonId: seasonId,
      }),
      at('2027-01-10T01:00:00Z'),
    )

    expect(kindsOf(due)).toEqual([
      'round_cancelled',
      'round_opened',
      'submission_48h',
      'deadline_extended',
      'results_published',
      'season_ended',
    ])
  })

  it('names every kind SPEC.md § Notifications lists', () => {
    expect([...notificationKinds].sort()).toEqual([
      'deadline_extended',
      'lineup_revealed',
      'prompt_needed',
      'results_published',
      'round_cancelled',
      'round_extended',
      'round_opened',
      'season_ended',
      'submission_48h',
      'voting_48h',
      'voting_opened',
    ])
  })
})
