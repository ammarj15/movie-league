/**
 * The two writes the scheduler makes, and the facts it reads back.
 *
 * SPEC.md § "Phase is derived, not stored" sets the bar this file has to clear: *"a
 * missed or delayed scheduler run never changes any member's score, deadline or phase.
 * It delays email, nothing else."* So the interesting assertions here are not that the
 * tick does something -- they are that running it, not running it, and running it twice
 * all leave the same database.
 *
 * The fixture is a three-member New York league whose round 1 opens 2027-01-04 10:00
 * local, so submissions close 2027-01-07 at the 20:00 deadline hour and the backstop
 * falls thirty local days after that.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { dueNotifications, roundPhase } from '@movie-league/core'
import { createTestDb, type TestDb } from '../testing/pglite'
import { leagues, profiles, rounds, type LeagueRow, type RoundRow } from '../schema'
import { createLeague } from './leagues'
import { joinLeague } from './roster'
import { startSeason } from './seasons'
import {
  cancelRound,
  extendDeadline,
  persistExtension,
  resolveCurrentRound,
  setPrompt,
} from './rounds'
import { appendRoundRow } from './round-chain'
import { endSeasonEarly, finaliseRound } from './results'
import { cacheFilm, putSubmission, type FilmInput } from './submissions'
import { castBallot } from './votes'
import { readTickLeague, listLeaguesForTick } from './tick'

let harness: TestDb
let league: LeagueRow
let roundOne: RoundRow

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ada = id(1)
const grace = id(2)
const alan = id(3)
const members = [ada, grace, alan]

const timeZone = 'America/New_York'
const opensAt = new Date('2027-01-04T15:00:00Z')
/** 2027-01-07 20:00 local, three local days on at the deadline hour. */
const originalClose = new Date('2027-01-08T01:00:00Z')
/** One increment, then two. */
const oneExtension = new Date('2027-01-11T01:00:00Z')
const twoExtensions = new Date('2027-01-14T01:00:00Z')
/** Thirty local days past the original deadline, where the automatic extension stops. */
const backstop = new Date('2027-02-07T01:00:00Z')

const at = (iso: string) => new Date(iso)

const film = (tmdbId: number, title: string): FilmInput => ({
  title,
  releaseYear: 1995,
  runtime: 170,
  overview: 'A fixture.',
  posterPath: null,
  backdropPath: null,
  director: 'Michael Mann',
  leadActor: 'Al Pacino',
  topCast: ['Al Pacino'],
  collectionId: null,
  collectionName: null,
  trailerKey: null,
  tmdbId,
})

const pick = async (userId: string, movie: FilmInput, when: Date, roundId = roundOne.id) => {
  await cacheFilm(harness.db, movie, when)
  const row = await putSubmission(harness.db, { roundId, userId, tmdbId: movie.tmdbId, now: when })
  return row.id
}

const readRound = async (roundId: string): Promise<RoundRow> => {
  const [row] = await harness.db.select().from(rounds).where(eq(rounds.id, roundId))
  return row as RoundRow
}

const tick = (when: Date) => readTickLeague(harness.db, league, when)

const kindsAt = async (when: Date) =>
  dueNotifications((await tick(when)).facts, when).map((due) => due.kind)

beforeEach(async () => {
  harness = await createTestDb()
  for (const userId of members) {
    await harness.db.insert(profiles).values({ id: userId, displayName: `Member ${userId.at(-1)}` })
  }

  const created = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    commissionerId: ada,
    timeZone,
    inviteCode: 'ABC234',
  })
  for (const userId of members.slice(1)) {
    await joinLeague(harness.db, { leagueId: created.id, userId })
  }

  const started = await startSeason(harness.db, {
    leagueId: created.id,
    plannedRounds: 4,
    dropLowest: true,
    prompt: 'best heist movie',
    opensAt,
  })
  roundOne = started.round
  const [row] = await harness.db.select().from(leagues).where(eq(leagues.id, created.id))
  league = row as LeagueRow
})

afterEach(async () => {
  await harness.close()
})

describe('persisting an automatic extension', () => {
  it('writes the deadline the derivation already produced, and the index with it', async () => {
    const updated = await persistExtension(harness.db, roundOne.id, at('2027-01-08T02:00:00Z'))

    expect(updated?.submissionClosesAt).toEqual(oneExtension)
    expect(updated?.extensionCount).toBe(1)
    expect(updated?.originalSubmissionDeadline).toEqual(originalClose)
  })

  /**
   * Safe to call every five minutes forever. A round that is keeping up, a round whose
   * extension is already stored, and a round nobody is waiting on all take no write.
   */
  it('writes nothing the second time, and nothing at all before an extension is due', async () => {
    await persistExtension(harness.db, roundOne.id, at('2027-01-08T02:00:00Z'))

    expect(await persistExtension(harness.db, roundOne.id, at('2027-01-08T02:05:00Z'))).toBeNull()
    expect(await persistExtension(harness.db, roundOne.id, at('2027-01-05T12:00:00Z'))).toBeNull()
  })

  it('records the second extension as two, not as one more', async () => {
    await persistExtension(harness.db, roundOne.id, at('2027-01-08T02:00:00Z'))
    const updated = await persistExtension(harness.db, roundOne.id, at('2027-01-11T02:00:00Z'))

    expect(updated?.submissionClosesAt).toEqual(twoExtensions)
    expect(updated?.extensionCount).toBe(2)
  })

  /**
   * A tick that missed three extensions must report the derived index, not increment
   * from whatever it last wrote. SPEC.md § Data model: `extension_count` "under-counts
   * whenever a tick was missed", which is why nothing reads it back as an input.
   */
  it('reports the derived index even when every earlier tick was missed', async () => {
    const updated = await persistExtension(harness.db, roundOne.id, at('2027-01-17T02:00:00Z'))

    expect(updated?.extensionCount).toBe(4)
    expect(updated?.submissionClosesAt).toEqual(at('2027-01-20T01:00:00Z'))
  })

  /**
   * SPEC.md § Data model: "NOTHING may ever persist a value into `voting_opens_at` or
   * `voting_closes_at` except a commissioner's manual extension. A tick writing the
   * deadline chain into either would be indistinguishable from one." M9 depends on
   * exactly that, because it is how `deadline_extended` tells a human from a template.
   */
  it('never touches either voting deadline', async () => {
    await persistExtension(harness.db, roundOne.id, at('2027-01-17T02:00:00Z'))
    const after = await readRound(roundOne.id)

    expect(after.votingOpensAt).toEqual(roundOne.votingOpensAt)
    expect(after.votingClosesAt).toEqual(roundOne.votingClosesAt)
  })

  it('stops at the backstop rather than extending past it', async () => {
    const updated = await persistExtension(harness.db, roundOne.id, at('2027-03-01T02:00:00Z'))

    expect(updated?.submissionClosesAt).toEqual(backstop)
  })

  /**
   * A round with no prompt has not opened and cannot, but its planned deadline still
   * goes by -- so without a guard the derivation extends a round nobody is waiting on,
   * and `setPrompt` then opens it for real still carrying the count. Reproduced by
   * M9's pre-review.
   */
  it('leaves a round that has no prompt alone, however long it has sat there', async () => {
    const replacement = await appendRoundRow(harness.db, {
      seasonId: roundOne.seasonId,
      timeZone,
      now: opensAt,
      prompt: null,
    })

    expect(
      await persistExtension(harness.db, replacement.id, at('2027-03-20T02:00:00Z')),
    ).toBeNull()
    expect((await readRound(replacement.id)).extensionCount).toBe(0)

    // And the prompt starts it from zero, rather than from whatever was there before.
    const opened = await setPrompt(harness.db, replacement.id, {
      prompt: 'best western',
      now: at('2027-03-20T03:00:00Z'),
    })
    expect(opened.extensionCount).toBe(0)
    expect(opened.originalSubmissionDeadline.getTime()).toBeGreaterThan(
      at('2027-03-20T03:00:00Z').getTime(),
    )
  })

  /**
   * The commissioner can only ever push a deadline later, and a tick must not pull it
   * back to the automatic value. The write is conditional on the derived value being
   * strictly later, which is what makes that impossible rather than merely unlikely.
   */
  it('leaves a deadline the commissioner pushed out exactly where they put it', async () => {
    const pushed = at('2027-02-01T01:00:00Z')
    await extendDeadline(harness.db, roundOne.id, { deadline: 'submissionClosesAt', to: pushed })

    expect(await persistExtension(harness.db, roundOne.id, at('2027-01-17T02:00:00Z'))).toBeNull()
    expect((await readRound(roundOne.id)).submissionClosesAt).toEqual(pushed)
  })
})

describe('reading a league for the tick', () => {
  it('finds every league, so a quiet one is still touched', async () => {
    expect((await listLeaguesForTick(harness.db)).map((row) => row.id)).toEqual([league.id])
  })

  it('reports the round the league is on, and who has and has not submitted', async () => {
    await pick(ada, film(949, 'Heat'), at('2027-01-05T12:00:00Z'))
    const read = await tick(at('2027-01-05T13:00:00Z'))

    expect(read.facts.current?.roundId).toBe(roundOne.id)
    expect(read.facts.current?.submitterIds).toEqual([ada])
    expect(read.facts.activeMemberIds).toEqual(members)
    expect(read.facts.commissionerId).toBe(ada)
    expect(read.labels.get(roundOne.id)).toMatchObject({ number: 1, prompt: 'best heist movie' })
  })

  /**
   * The tick is a trigger for M8's logic, not a second implementation of it:
   * `resolveCurrentRound` finalises the closed round, opens the next one, and the facts
   * are read against what that left behind.
   */
  it('finalises a round whose voting has closed, and reports the results', async () => {
    const submitted = at('2027-01-05T14:00:00Z')
    const adasFilm = await pick(ada, film(949, 'Heat'), submitted)
    const gracesFilm = await pick(grace, film(7968, 'Ronin'), submitted)
    const alansFilm = await pick(alan, film(238, 'The Godfather'), submitted)

    const whileVoting = at('2027-01-28T12:00:00Z')
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: ada,
      ranking: [gracesFilm, alansFilm],
    })
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: grace,
      ranking: [adasFilm, alansFilm],
    })
    expect(roundPhase((await tick(whileVoting)).facts.current!.state, whileVoting)).toBe('voting')

    const afterVoting = at('2027-01-31T12:00:00Z')
    const read = await tick(afterVoting)

    expect((await readRound(roundOne.id)).status).toBe('finalised')
    expect(read.facts.latestFinalisedRoundId).toBe(roundOne.id)
    // And the league has moved on to the round that opened at that instant.
    expect(read.facts.current?.roundId).not.toBe(roundOne.id)
    expect(dueNotifications(read.facts, afterVoting).map((due) => due.kind)).toContain(
      'results_published',
    )
  })

  /**
   * Expiry stores nothing -- it is pure clock -- so the replacement materialised
   * against the expired round is the only durable record that it happened, and the
   * notice is keyed on exactly that.
   */
  it('replaces an expired round, and reports the one it replaced as over', async () => {
    const expired = at('2027-02-07T02:00:00Z')
    const read = await tick(expired)

    expect(read.facts.current?.roundId).not.toBe(roundOne.id)
    expect(read.facts.latestReplacedRoundId).toBe(roundOne.id)
    expect(read.labels.get(roundOne.id)).toMatchObject({ number: 1 })

    const due = dueNotifications(read.facts, expired)
    expect(due.map((notification) => notification.kind)).toEqual([
      'round_cancelled',
      'prompt_needed',
    ])
    expect(due[0]?.subjectId).toBe(roundOne.id)
  })

  /**
   * The loss M9's pre-review reproduced: `endSeasonEarly` leaves no running season, so
   * reading the replaced round off the CURRENT round meant a commissioner who cancelled
   * a round and ended the season two minutes later took the notice with them -- for a
   * kind SPEC.md, PLAN.md and DECISIONS.md all name as one that cannot be lost.
   */
  it('still reports a cancelled round after the season it belonged to has ended', async () => {
    const cancelledAt = at('2027-01-06T12:00:00Z')
    await cancelRound(harness.db, roundOne.id, cancelledAt)
    await endSeasonEarly(harness.db, roundOne.seasonId, at('2027-01-06T12:02:00Z'))

    const when = at('2027-01-06T12:05:00Z')
    const read = await tick(when)

    expect(read.facts.current).toBeNull()
    expect(read.facts.latestReplacedRoundId).toBe(roundOne.id)

    const kinds = dueNotifications(read.facts, when).map((due) => due.kind)
    expect(kinds).toContain('round_cancelled')
    expect(kinds).toContain('season_ended')
  })

  /**
   * A commissioner who reads the final results and immediately starts the next season
   * must not take the "results are in" email with them. Keying on the latest SEASON
   * rather than on the latest thing that has something to say is the mistake
   * DECISIONS.md already records making once, on the leaderboard.
   */
  it('still reports the last round of a season a new one has already replaced', async () => {
    const submitted = at('2027-01-05T14:00:00Z')
    const adasFilm = await pick(ada, film(949, 'Heat'), submitted)
    const gracesFilm = await pick(grace, film(7968, 'Ronin'), submitted)
    const alansFilm = await pick(alan, film(238, 'The Godfather'), submitted)
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: ada,
      ranking: [gracesFilm, alansFilm],
    })
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: grace,
      ranking: [adasFilm, alansFilm],
    })
    await castBallot(harness.db, {
      roundId: roundOne.id,
      voterId: alan,
      ranking: [adasFilm, gracesFilm],
    })

    const afterVoting = at('2027-01-31T12:00:00Z')
    await finaliseRound(harness.db, roundOne.id, afterVoting)
    await endSeasonEarly(harness.db, roundOne.seasonId, afterVoting)

    // The commissioner starts season 2 before any tick has run.
    await startSeason(harness.db, {
      leagueId: league.id,
      plannedRounds: 4,
      dropLowest: true,
      prompt: 'best western',
      opensAt: at('2027-02-01T01:00:00Z'),
    })

    const read = await tick(at('2027-02-01T02:00:00Z'))

    expect(read.facts.latestFinalisedRoundId).toBe(roundOne.id)
    expect(read.facts.endedSeasonId).toBe(roundOne.seasonId)
    expect(read.labels.get(roundOne.id)).toMatchObject({ subjectType: 'round', number: 1 })

    const kinds = dueNotifications(read.facts, at('2027-02-01T02:00:00Z')).map((due) => due.kind)
    expect(kinds).toContain('results_published')
    expect(kinds).toContain('season_ended')
  })

  /**
   * The verification PLAN.md asks for, from the database's side: skipping every tick
   * leaves the same phase, the same effective deadline and the same score. Only the
   * stored column lags, and the stored column is a floor nothing reads as authoritative.
   */
  it('leaves the same phase and the same effective deadline whether or not it ran', async () => {
    const late = at('2027-01-17T02:00:00Z')

    // One league is ticked at every increment; the other -- the same league, read
    // without the write -- is not ticked at all.
    const unticked = await resolveCurrentRound(harness.db, league.id, late)
    const phaseWithoutTicks = unticked?.phase
    const deadlineWithoutTicks = unticked?.schedule.submissionCloses

    for (const when of ['2027-01-08T02:00:00Z', '2027-01-11T02:00:00Z', '2027-01-14T02:00:00Z']) {
      await persistExtension(harness.db, roundOne.id, at(when))
    }
    const ticked = await resolveCurrentRound(harness.db, league.id, late)

    expect(ticked?.phase).toBe(phaseWithoutTicks)
    expect(ticked?.schedule.submissionCloses).toEqual(deadlineWithoutTicks)
    expect(ticked?.phase).toBe('submitting')
  })

  it('announces each extension once, and the next one as its own occurrence', async () => {
    expect(await kindsAt(at('2027-01-05T13:00:00Z'))).toEqual(['round_opened'])

    const first = await tick(at('2027-01-08T02:00:00Z'))
    const firstDue = dueNotifications(first.facts, at('2027-01-08T02:00:00Z'))
    expect(firstDue.find((due) => due.kind === 'round_extended')?.occurrence).toBe('1')

    const second = await tick(at('2027-01-11T02:00:00Z'))
    const secondDue = dueNotifications(second.facts, at('2027-01-11T02:00:00Z'))
    expect(secondDue.find((due) => due.kind === 'round_extended')?.occurrence).toBe('2')
  })
})
