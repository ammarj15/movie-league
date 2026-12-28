/**
 * Reading the current round, and the writes that move it.
 *
 * The phase is never asserted against a column here -- there is no column. Each test
 * moves a fake clock and asks what the derivation says, which is the same thing a page
 * load does.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { mutableClock, toWallTime } from '@movie-league/core'
import { createTestDb, type TestDb } from '../testing/pglite'
import { profiles, rounds, seasons, type RoundRow } from '../schema'
import { createLeague } from './leagues'
import { joinLeague, kickMember } from './roster'
import { startSeason } from './seasons'
import { cacheFilm, putSubmission } from './submissions'
import {
  appendRound,
  cancelRound,
  countCountingRounds,
  extendDeadline,
  getSubmissionTimes,
  listRounds,
  resolveCurrentRound,
  RoundError,
  setPrompt,
} from './rounds'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundOne: RoundRow

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const timeZone = 'America/New_York'
const opensAt = new Date('2027-01-04T15:00:00Z')

/** 30 local days past round 1's deadline of 2027-01-07 20:00 local. */
const backstop = new Date('2027-02-07T01:00:00Z')

const at = (iso: string) => new Date(iso)

/** The three films the early-close tests put in a round. Only the ids matter here. */
const catalogue = [
  {
    tmdbId: 949,
    title: 'Heat',
    director: 'Michael Mann',
    leadActor: 'Al Pacino',
    topCast: ['Al Pacino', 'Robert De Niro'],
  },
  {
    tmdbId: 238,
    title: 'The Godfather',
    director: 'Francis Ford Coppola',
    leadActor: 'Marlon Brando',
    topCast: ['Marlon Brando', 'Al Pacino'],
  },
  {
    tmdbId: 7968,
    title: 'Ronin',
    director: 'John Frankenheimer',
    leadActor: 'Robert De Niro',
    topCast: ['Robert De Niro', 'Jean Reno'],
  },
]

/** One member's pick, cached film and all, at a given instant. */
const pick = async (userId: string, tmdbId: number, iso: string) => {
  const film = catalogue.find((entry) => entry.tmdbId === tmdbId)
  if (!film) throw new Error(`no fixture for ${tmdbId}`)

  await cacheFilm(
    harness.db,
    {
      ...film,
      releaseYear: 1995,
      runtime: 170,
      overview: 'A fixture.',
      posterPath: null,
      backdropPath: null,
      collectionId: null,
      collectionName: null,
      trailerKey: null,
    },
    at(iso),
  )
  await putSubmission(harness.db, { roundId: roundOne.id, userId, tmdbId, now: at(iso) })
}

beforeEach(async () => {
  harness = await createTestDb()

  for (const n of [1, 2, 3]) {
    await harness.db.insert(profiles).values({ id: id(n), displayName: `Member ${n}` })
  }

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    commissionerId: id(1),
    timeZone,
    inviteCode: 'ABC234',
  })
  leagueId = league.id
  await joinLeague(harness.db, { leagueId, userId: id(2) })
  await joinLeague(harness.db, { leagueId, userId: id(3) })

  const started = await startSeason(harness.db, {
    leagueId,
    plannedRounds: 6,
    dropLowest: true,
    prompt: 'best heist movie',
    opensAt,
  })
  seasonId = started.season.id
  roundOne = started.round
})

afterEach(async () => {
  await harness.close()
})

describe('the submission times the phase function reads', () => {
  // This replaces M4's placeholder, which asserted the seam returned [] and said in a
  // comment that M5 would have to come back here. It has.
  it('is empty for a round nobody has submitted to', async () => {
    expect(await getSubmissionTimes(harness.db, roundOne.id)).toEqual([])
  })

  it('is every submission in the order it arrived', async () => {
    await pick(id(1), 949, '2027-01-05T12:00:00Z')
    await pick(id(2), 238, '2027-01-05T09:00:00Z')

    expect((await getSubmissionTimes(harness.db, roundOne.id)).map((d) => d.toISOString())).toEqual(
      ['2027-01-05T09:00:00.000Z', '2027-01-05T12:00:00.000Z'],
    )
  })
})

describe('resolveCurrentRound', () => {
  it('is null for a league with no running season', async () => {
    const other = await createLeague(harness.db, {
      name: 'Sunday Matinee',
      commissionerId: id(1),
      timeZone: 'Europe/London',
      inviteCode: 'XYZ789',
    })

    expect(await resolveCurrentRound(harness.db, other.id, opensAt)).toBeNull()
  })

  it('walks round 1 through its phases as the clock moves', async () => {
    const clock = mutableClock(new Date('2027-01-04T14:00:00Z'))
    const phaseNow = async () =>
      (await resolveCurrentRound(harness.db, leagueId, clock.now()))?.phase

    expect(await phaseNow()).toBe('scheduled')

    clock.set(opensAt)
    expect(await phaseNow()).toBe('submitting')

    // An empty round keeps extending rather than running thin, exactly as before.
    clock.set(new Date('2027-01-20T00:00:00Z'))
    expect(await phaseNow()).toBe('submitting')
  })

  it('closes the round as soon as every active member has submitted', async () => {
    // The seam M4 left returning [] now answers, and this is what it buys: a league
    // of three that keeps up starts watching on the first evening. No tick has run.
    await pick(id(1), 949, '2027-01-05T12:00:00Z')
    await pick(id(2), 238, '2027-01-05T13:00:00Z')
    expect(
      (await resolveCurrentRound(harness.db, leagueId, at('2027-01-05T13:30:00Z')))?.phase,
    ).toBe('submitting')

    await pick(id(3), 7968, '2027-01-05T14:00:00Z')
    const current = await resolveCurrentRound(harness.db, leagueId, at('2027-01-05T14:00:00Z'))

    expect(current?.phase).toBe('watching')
    expect(current?.schedule.submissionsClosedAt.toISOString()).toBe('2027-01-05T14:00:00.000Z')
    // The deadline itself has not moved -- only the phase ended early.
    expect(current?.schedule.submissionCloses.toISOString()).toBe(
      roundOne.submissionClosesAt.toISOString(),
    )
  })

  it('counts active members only, so a departed one cannot hold a round open', async () => {
    // "Every active member", not every member who ever joined. A league of four waits;
    // the same league with one departure closes on the same three films.
    //
    // The departure is written straight to the roster, because the API refuses a kick
    // mid-season and this is not a state the running app can reach -- roster.test.ts
    // owns that rule. What is being proved is narrower and still worth proving: the
    // roster size the phase function reads filters on `status = 'active'`. The retro-
    // active close it produces (the round derives as having closed at 14:00, an hour
    // ago) is an artefact of the shortcut, not a behaviour anybody can trigger.
    await harness.db.insert(profiles).values({ id: id(4), displayName: 'Member 4' })
    await joinLeague(harness.db, { leagueId, userId: id(4) })

    await pick(id(1), 949, '2027-01-05T12:00:00Z')
    await pick(id(2), 238, '2027-01-05T13:00:00Z')
    await pick(id(3), 7968, '2027-01-05T14:00:00Z')
    expect(
      (await resolveCurrentRound(harness.db, leagueId, at('2027-01-05T14:00:00Z')))?.phase,
    ).toBe('submitting')

    await kickMember(harness.db, { leagueId, userId: id(4) })
    expect(
      (await resolveCurrentRound(harness.db, leagueId, at('2027-01-05T15:00:00Z')))?.phase,
    ).toBe('watching')
  })

  it('reports the effective deadlines, not merely the stored ones', async () => {
    const current = await resolveCurrentRound(
      harness.db,
      leagueId,
      new Date('2027-01-20T00:00:00Z'),
    )

    // Nobody has submitted, so the deadline has been extending ever since the
    // original passed -- without a single tick having run.
    expect(current?.schedule.submissionCloses.getTime()).toBeGreaterThan(
      roundOne.submissionClosesAt.getTime(),
    )
    expect(current?.schedule.extensionIndex).toBeGreaterThan(0)
    expect(current?.schedule.backstop.toISOString()).toBe(backstop.toISOString())
    expect(toWallTime(current!.schedule.submissionCloses, timeZone).hour).toBe(20)
  })

  it('materialises a replacement the first time it finds an expired round', async () => {
    const current = await resolveCurrentRound(harness.db, leagueId, backstop)

    expect(current?.round.id).not.toBe(roundOne.id)
    expect(current?.round.index).toBe(2)
    expect(current?.round.replacesRoundId).toBe(roundOne.id)
    // The replacement needs its own prompt, so it is scheduled and cannot itself expire.
    expect(current?.round.prompt).toBeNull()
    expect(current?.phase).toBe('scheduled')
  })

  it('leaves the expired round alone rather than marking it cancelled', async () => {
    // Expiry is derived from the clock; `cancelled` means a commissioner decided.
    // Writing one to record the other would lose that distinction.
    await resolveCurrentRound(harness.db, leagueId, backstop)
    const [original] = await harness.db.select().from(rounds).where(eq(rounds.id, roundOne.id))

    expect(original?.status).toBe('active')
    expect(original?.cancelledAt).toBeNull()
  })

  it('materialises the replacement only once, however often it is asked', async () => {
    await resolveCurrentRound(harness.db, leagueId, backstop)
    await resolveCurrentRound(harness.db, leagueId, backstop)
    await resolveCurrentRound(harness.db, leagueId, new Date('2027-03-01T00:00:00Z'))

    expect(await listRounds(harness.db, seasonId)).toHaveLength(2)
  })

  it('survives two page loads racing to materialise the same replacement', async () => {
    // The unique index on replaces_round_id decides it; the loser re-reads, because
    // from its caller's point of view the replacement does now exist.
    const [a, b] = await Promise.all([
      resolveCurrentRound(harness.db, leagueId, backstop),
      resolveCurrentRound(harness.db, leagueId, backstop),
    ])

    expect(a?.round.id).toBe(b?.round.id)
    expect(await listRounds(harness.db, seasonId)).toHaveLength(2)
  })
})

describe('setPrompt', () => {
  it('rebases every timestamp from the moment the prompt is written', async () => {
    // SPEC.md: "A round stalled for a week must not open with a week already burnt
    // off its submission window."
    const { round: replacement } = (await resolveCurrentRound(harness.db, leagueId, backstop))!
    const writtenAt = new Date('2027-02-20T15:00:00Z')

    const updated = await setPrompt(harness.db, replacement.id, {
      prompt: 'best film about a heist that goes wrong',
      now: writtenAt,
    })

    expect(updated.prompt).toBe('best film about a heist that goes wrong')
    expect(updated.opensAt.toISOString()).toBe(writtenAt.toISOString())
    expect(updated.submissionClosesAt.getTime()).toBeGreaterThan(writtenAt.getTime())
    expect(toWallTime(updated.submissionClosesAt, timeZone).hour).toBe(20)
  })

  it('rebases the backstop anchor too, so a stalled round does not open expired', async () => {
    const { round: replacement } = (await resolveCurrentRound(harness.db, leagueId, backstop))!
    const writtenAt = new Date('2027-04-01T15:00:00Z')

    const updated = await setPrompt(harness.db, replacement.id, {
      prompt: 'best road movie',
      now: writtenAt,
    })

    expect(updated.originalSubmissionDeadline.toISOString()).toBe(
      updated.submissionClosesAt.toISOString(),
    )

    // And the round it produced really is open, not instantly expired.
    const current = await resolveCurrentRound(harness.db, leagueId, writtenAt)
    expect(current?.phase).toBe('submitting')
  })

  it('refuses a round that does not exist', async () => {
    await expect(
      setPrompt(harness.db, id(99), { prompt: 'anything', now: opensAt }),
    ).rejects.toThrow(RoundError)
  })
})

describe('extendDeadline', () => {
  it('pushes a deadline later', async () => {
    const to = new Date('2027-02-20T01:00:00Z')
    const updated = await extendDeadline(harness.db, roundOne.id, {
      deadline: 'votingClosesAt',
      to,
    })

    expect(updated.votingClosesAt.toISOString()).toBe(to.toISOString())
  })

  it('refuses to pull one earlier', async () => {
    await expect(
      extendDeadline(harness.db, roundOne.id, {
        deadline: 'votingClosesAt',
        to: new Date('2027-01-20T01:00:00Z'),
      }),
    ).rejects.toThrow(RoundError)
  })

  it('refuses one that does not move', async () => {
    await expect(
      extendDeadline(harness.db, roundOne.id, {
        deadline: 'submissionClosesAt',
        to: roundOne.submissionClosesAt,
      }),
    ).rejects.toThrow(RoundError)
  })

  it('defers expiry when the commissioner extends past the backstop', async () => {
    // SPEC.md: the backstop caps the AUTOMATIC extension; it does not override a
    // human decision. Expiry keys off the effective close, not the raw backstop.
    await extendDeadline(harness.db, roundOne.id, {
      deadline: 'submissionClosesAt',
      to: new Date('2027-03-02T01:00:00Z'),
    })

    const current = await resolveCurrentRound(harness.db, leagueId, backstop)
    expect(current?.phase).toBe('submitting')
    expect(current?.round.id).toBe(roundOne.id)
  })
})

describe('appendRound', () => {
  it('adds a round and counts it toward the season length', async () => {
    const added = await appendRound(harness.db, seasonId, { prompt: 'best sequel', now: opensAt })

    expect(added.index).toBe(2)
    expect(added.replacesRoundId).toBeNull()

    const [season] = await harness.db.select().from(seasons).where(eq(seasons.id, seasonId))
    expect(season?.plannedRounds).toBe(7)
  })

  it('refuses to take planned_rounds past the hard maximum of eight', async () => {
    // The season was planned at 6, so there are exactly two rounds to add.
    await appendRound(harness.db, seasonId, { prompt: 'round 7', now: opensAt })
    await appendRound(harness.db, seasonId, { prompt: 'round 8', now: opensAt })

    const [season] = await harness.db.select().from(seasons).where(eq(seasons.id, seasonId))
    expect(season?.plannedRounds).toBe(8)

    await expect(
      appendRound(harness.db, seasonId, { prompt: 'round 9', now: opensAt }),
    ).rejects.toThrow(RoundError)
  })

  it('does not become the current round', async () => {
    // Rounds are chained and never overlap. Appending one while round 1 is still
    // submitting must not abandon round 1 and open two at once -- which is what
    // picking the highest index as "current" does.
    await appendRound(harness.db, seasonId, { prompt: 'best sequel', now: opensAt })

    const current = await resolveCurrentRound(harness.db, leagueId, opensAt)
    expect(current?.round.id).toBe(roundOne.id)
    expect(current?.phase).toBe('submitting')
  })

  it('is planned from the end of the chain, not from today', async () => {
    // A round appended in January and reached in April must not carry January's
    // deadlines: it would derive as `expired` the instant it became current, with no
    // submission window at all. M8 rewrites these when the round before it finalises.
    const added = await appendRound(harness.db, seasonId, {
      prompt: 'best sequel',
      now: opensAt,
    })

    expect(added.opensAt.getTime()).toBeGreaterThan(roundOne.votingClosesAt.getTime())
    expect(added.submissionClosesAt.getTime()).toBeGreaterThan(added.opensAt.getTime())
    expect(toWallTime(added.submissionClosesAt, timeZone).hour).toBe(20)
  })

  it('opens the appended round only once the one before it has finished', async () => {
    // SPEC.md § Round lifecycle opens with "Rounds are chained and never overlap… A
    // league has at most one active round at any time."
    //
    // This asserts the PHASE of round 1 at the instant round 2 opens, and not the
    // column it was planned from. The version that compared against
    // `roundOne.votingClosesAt` passed on both sides of a real regression: when M5 made
    // the stored voting timestamps a floor rather than a prediction, that column moved
    // three days earlier than the round's effective close, and the appended round
    // started taking films while round 1 was still voting.
    await pick(id(1), 949, '2027-01-05T12:00:00Z')
    await pick(id(2), 238, '2027-01-05T13:00:00Z')
    await pick(id(3), 7968, '2027-01-05T14:00:00Z')

    const added = await appendRound(harness.db, seasonId, {
      prompt: 'best sequel',
      now: opensAt,
    })

    // Round 1 closed early, so its chain is measured from the third film. Round 2 must
    // still not open before that chain runs out.
    const aMinuteEarlier = new Date(added.opensAt.getTime() - 60_000)
    const during = await resolveCurrentRound(harness.db, leagueId, aMinuteEarlier)
    expect(during?.round.id).toBe(roundOne.id)
    expect(during?.phase).toBe('voting')

    // And at the instant it does run out, round 1 is finalised and round 2 takes over
    // in the same read. M8 made this read a finalisation trigger -- SPEC.md
    // § "Finalisation is lazy and idempotent" -- so `awaiting_finalisation` is no
    // longer observable here: the request that would show it is the request that ends
    // it. Through M7 this asserted that phase, which was the whole truth at the time.
    const after = await resolveCurrentRound(harness.db, leagueId, added.opensAt)
    expect(after?.round.id).toBe(added.id)
    expect(after?.phase).toBe('submitting')
    expect((await listRounds(harness.db, seasonId)).map((round) => round.status)).toEqual([
      'finalised',
      'active',
    ])
  })

  it('refuses a season that does not exist', async () => {
    await expect(
      appendRound(harness.db, id(99), { prompt: 'anything', now: opensAt }),
    ).rejects.toThrow(RoundError)
  })
})

describe('cancelRound', () => {
  it('cancels the round and appends its replacement in one go', async () => {
    const { cancelled, replacement } = await cancelRound(harness.db, roundOne.id, opensAt)

    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.cancelledAt?.toISOString()).toBe(opensAt.toISOString())
    expect(replacement.index).toBe(2)
    expect(replacement.replacesRoundId).toBe(roundOne.id)
    expect(replacement.prompt).toBeNull()
  })

  it("offers the cancelled round's prompt as a default for the replacement", async () => {
    // SPEC.md § Edge cases. Offered, not copied: the column stays null so the round
    // cannot open until a human has written one.
    await cancelRound(harness.db, roundOne.id, opensAt)
    const current = await resolveCurrentRound(harness.db, leagueId, opensAt)

    expect(current?.round.prompt).toBeNull()
    expect(current?.suggestedPrompt).toBe('best heist movie')
  })

  it('makes the replacement the current round', async () => {
    const { replacement } = await cancelRound(harness.db, roundOne.id, opensAt)
    const current = await resolveCurrentRound(harness.db, leagueId, opensAt)

    expect(current?.round.id).toBe(replacement.id)
    expect(current?.phase).toBe('scheduled')
  })

  it('does not count a cancelled round toward the season length', async () => {
    // SPEC.md: "A cancelled round does not count toward season length. A replacement
    // round is appended to the end of the season." Two rows, one counting round.
    await cancelRound(harness.db, roundOne.id, opensAt)

    expect(await listRounds(harness.db, seasonId)).toHaveLength(2)
    expect(await countCountingRounds(harness.db, seasonId)).toBe(1)
  })

  it('leaves planned_rounds alone', async () => {
    await cancelRound(harness.db, roundOne.id, opensAt)

    const [season] = await harness.db.select().from(seasons).where(eq(seasons.id, seasonId))
    expect(season?.plannedRounds).toBe(6)
  })

  it('does not spend any of the eight on a cancellation', async () => {
    // SPEC.md: "Cancelled rounds don't count against the maximum. The 8-round cap
    // counts *counting* rounds, not `rounds` rows." A cancellation adds a row and a
    // round index without consuming one of the eight, so a season that loses a round
    // can still be taken all the way to eight -- and `index` passes 8 doing it.
    await cancelRound(harness.db, roundOne.id, opensAt)
    await appendRound(harness.db, seasonId, { prompt: 'round 7', now: opensAt })
    await appendRound(harness.db, seasonId, { prompt: 'round 8', now: opensAt })

    const [season] = await harness.db.select().from(seasons).where(eq(seasons.id, seasonId))
    expect(season?.plannedRounds).toBe(8)

    const all = await listRounds(harness.db, seasonId)
    expect(all).toHaveLength(4)
    expect(all.at(-1)?.index).toBe(4)
    // One cancelled row, three that still stand.
    expect(await countCountingRounds(harness.db, seasonId)).toBe(3)
  })

  it('refuses a round that is already over', async () => {
    await cancelRound(harness.db, roundOne.id, opensAt)
    await expect(cancelRound(harness.db, roundOne.id, opensAt)).rejects.toThrow(RoundError)
  })
})
