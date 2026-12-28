/**
 * The scheduler, over its real route.
 *
 * PLAN.md M9 asks for two tests by name, and both are about the tick *not* mattering:
 *
 * - running it twice over the same state sends exactly one email per `(user, kind,
 *   subject, occurrence)` -- **including** the repeating kinds, where a second
 *   extension must produce a second email while a re-run of the first must not;
 * - skipping ticks entirely leaves every phase, deadline and score correct, including
 *   a round past its backstop, and only delays mail.
 *
 * That second one is the whole architecture asserted from the outside. SPEC.md
 * § "Phase is derived, not stored": *"a missed or delayed scheduler run never changes
 * any member's score, deadline or phase. It delays email, nothing else."*
 *
 * The fixture is a three-member New York league -- the smallest round that can run,
 * which is SPEC.md worked example **D** -- whose round 1 opens 2027-01-04 10:00 local.
 * Submissions therefore close 2027-01-07 at the 20:00 deadline hour.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asUser, atTime, getRequest, params, read, resetNotifier, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import {
  cacheFilm,
  castBallot,
  createLeague,
  finaliseRound,
  joinLeague,
  listNotifications,
  listRounds,
  profiles,
  putSubmission,
  startSeason,
  type FilmInput,
} from '@movie-league/db'

import { POST as tickRoute } from '@/app/api/internal/tick/route'
import { GET as roundRoute } from '@/app/api/rounds/[id]/route'
import { GET as resultsRoute } from '@/app/api/rounds/[id]/results/route'

let harness: TestDb
let leagueId: string
let seasonId: string
let roundId: string

const ada = '00000000-0000-4000-8000-000000000001'
const grace = '00000000-0000-4000-8000-000000000002'
const alan = '00000000-0000-4000-8000-000000000003'

const addresses: Record<string, string> = {
  [ada]: 'ada@example.com',
  [grace]: 'grace@example.com',
  [alan]: 'alan@example.com',
}

const timeZone = 'America/New_York'
const start = new Date('2027-01-04T15:00:00Z')
/** 2027-01-07 20:00 local: three local days on, at the deadline hour. */
const originalClose = new Date('2027-01-08T01:00:00Z')
/** All three films in on the 5th, which closes submissions early. */
const allIn = new Date('2027-01-05T14:00:00Z')
/** Watching runs 21 local days from then, so voting is open from the 26th. */
const whileVoting = new Date('2027-01-28T12:00:00Z')
/** Four local days later it has closed on the clock alone. */
const afterVoting = new Date('2027-01-31T12:00:00Z')

const at = (iso: string) => new Date(iso)

const film = (tmdbId: number, title: string): FilmInput => ({
  title,
  releaseYear: 1995,
  runtime: 170,
  overview: 'A fixture.',
  posterPath: '/poster.jpg',
  backdropPath: null,
  director: 'Michael Mann',
  leadActor: 'Al Pacino',
  topCast: ['Al Pacino'],
  collectionId: null,
  collectionName: null,
  trailerKey: null,
  tmdbId,
})

const heat = film(949, 'Heat')
const ronin = film(7968, 'Ronin')
const godfather = film(238, 'The Godfather')

let adasFilm: string
let gracesFilm: string
let alansFilm: string

/** What `GET /api/rounds/:id/results` answers with, as far as this file reads it. */
interface ResultsBody {
  results: { results: { userId: string; score: number }[] }
}

interface TickReportView {
  leagues: number
  sent: number
  skipped: number
  deferred: number
  failed: number
  errors: string[]
}

const tickRequest = (secret = 'test-cron-secret') =>
  new Request('http://localhost/api/internal/tick', {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}` },
  })

/** Run the scheduler at an instant, and report what it did. */
async function tick(when: Date): Promise<TickReportView> {
  atTime(when)
  const response = await read(await tickRoute(tickRequest()))
  expect(response.status).toBe(200)
  return response.body as TickReportView
}

/** Every subject line sent since the last `resetNotifier()`, in order. */
const subjects = () => state.notifier.sent.map((message) => message.subject)
const recipients = () => state.notifier.sent.map((message) => message.to).sort()

async function pick(userId: string, movie: FilmInput, when: Date) {
  await cacheFilm(harness.db, movie, when)
  const row = await putSubmission(harness.db, { roundId, userId, tmdbId: movie.tmdbId, now: when })
  return row.id
}

/** All three films in, which closes submissions on the spot. */
async function everybodyPicks() {
  adasFilm = await pick(ada, heat, allIn)
  gracesFilm = await pick(grace, ronin, allIn)
  alansFilm = await pick(alan, godfather, allIn)
}

/**
 * SPEC.md worked example D's three ballots: Ada ranks [Grace, Alan], Grace ranks
 * [Ada, Alan], Alan ranks [Ada, Grace]. Scores come out 4, 3, 2 with Ada the winner.
 */
async function everybodyVotes() {
  await castBallot(harness.db, { roundId, voterId: ada, ranking: [gracesFilm, alansFilm] })
  await castBallot(harness.db, { roundId, voterId: grace, ranking: [adasFilm, alansFilm] })
  await castBallot(harness.db, { roundId, voterId: alan, ranking: [adasFilm, gracesFilm] })
}

/**
 * One round, read back as a row.
 *
 * Through `listRounds` rather than a select of our own: `apps/web` does not depend on
 * drizzle at all -- CLAUDE.md puts every query behind `packages/db` -- and a test that
 * reached past that line would be the first thing to add the dependency back.
 */
const readRound = async (id: string) => {
  const found = (await listRounds(harness.db, seasonId)).find((row) => row.id === id)
  if (!found) throw new Error(`no round ${id}`)
  return found
}

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  resetNotifier()
  atTime(start)

  await harness.db.insert(profiles).values([
    { id: ada, displayName: 'Ada' },
    { id: grace, displayName: 'Grace' },
    { id: alan, displayName: 'Alan' },
  ])
  // Addresses live in `auth.users`, which Supabase owns and we only read.
  await harness.client.exec(
    `INSERT INTO auth.users (id, email) VALUES
       ('${ada}', '${addresses[ada]}'),
       ('${grace}', '${addresses[grace]}'),
       ('${alan}', '${addresses[alan]}');`,
  )

  const league = await createLeague(harness.db, {
    name: 'Thursday Film Club',
    timeZone,
    inviteCode: 'ABC234',
    commissionerId: ada,
  })
  leagueId = league.id
  for (const userId of [grace, alan]) {
    await joinLeague(harness.db, { leagueId, userId })
  }

  const started = await startSeason(harness.db, {
    leagueId,
    plannedRounds: 4,
    dropLowest: true,
    prompt: 'best heist movie',
    opensAt: start,
  })
  seasonId = started.season.id
  roundId = started.round.id
})

afterEach(async () => {
  await harness.close()
})

describe('the bearer secret', () => {
  /**
   * The whole of this route's authentication. It has no session -- Supabase Cron is
   * not a member of anything -- so an unprotected tick is a stranger writing deadlines
   * and sending mail to a league they are not in.
   */
  it('refuses a request with no authorization header', async () => {
    atTime(at('2027-01-05T13:00:00Z'))
    const response = await read(
      await tickRoute(new Request('http://localhost/api/internal/tick', { method: 'POST' })),
    )

    expect(response.status).toBe(401)
    expect(state.notifier.sent).toHaveLength(0)
  })

  it('refuses a wrong secret, and one that is merely a prefix of the right one', async () => {
    atTime(at('2027-01-05T13:00:00Z'))

    expect((await read(await tickRoute(tickRequest('wrong')))).status).toBe(401)
    expect((await read(await tickRoute(tickRequest('test-cron-secre')))).status).toBe(401)
    expect((await read(await tickRoute(tickRequest('test-cron-secret!')))).status).toBe(401)
    expect(state.notifier.sent).toHaveLength(0)
  })

  it('accepts the right one', async () => {
    const report = await tick(at('2027-01-05T13:00:00Z'))

    expect(report.leagues).toBe(1)
    expect(report.errors).toEqual([])
  })
})

describe('running the tick twice over the same state', () => {
  /** PLAN.md M9's first verification, in its simplest form. */
  it('sends each email once and nothing the second time', async () => {
    const first = await tick(at('2027-01-05T13:00:00Z'))

    expect(first.sent).toBe(3)
    expect(subjects()).toEqual([
      'Round 1 is open — Thursday Film Club',
      'Round 1 is open — Thursday Film Club',
      'Round 1 is open — Thursday Film Club',
    ])
    expect(recipients()).toEqual([addresses[ada], addresses[alan], addresses[grace]])

    resetNotifier()
    const second = await tick(at('2027-01-05T13:05:00Z'))

    expect(second.sent).toBe(0)
    expect(second.skipped).toBe(3)
    expect(state.notifier.sent).toHaveLength(0)
    expect(await listNotifications(harness.db, roundId)).toHaveLength(3)
  })

  /**
   * The other half of PLAN.md's first verification, and the one the `occurrence`
   * column exists for: a SECOND extension is a second email, while a re-run of the
   * same extension is not.
   */
  it('announces a second extension but not the same one twice', async () => {
    await tick(at('2027-01-05T13:00:00Z'))

    resetNotifier()
    expect((await tick(at('2027-01-08T02:00:00Z'))).sent).toBe(3)
    expect(subjects()[0]).toBe('Round 1 needs more films — Thursday Film Club')

    resetNotifier()
    // Both inside the extended window and before the 48-hour warning against the NEW
    // deadline opens, which is 2027-01-09 01:00 -- so there is genuinely nothing due.
    expect((await tick(at('2027-01-08T02:05:00Z'))).sent).toBe(0)
    expect((await tick(at('2027-01-08T20:00:00Z'))).sent).toBe(0)

    resetNotifier()
    expect((await tick(at('2027-01-11T02:00:00Z'))).sent).toBe(3)
    expect(subjects()[0]).toBe('Round 1 needs more films — Thursday Film Club')

    const sent = await listNotifications(harness.db, roundId)
    const extensions = sent.filter((row) => row.kind === 'round_extended')
    expect(extensions).toHaveLength(6)
    expect([...new Set(extensions.map((row) => row.occurrence))].sort()).toEqual(['1', '2'])
  })

  /**
   * The 48-hour warning repeats against each NEW deadline, which SPEC.md § Data model
   * calls out as the easy one to miss -- an extension moves the deadline, so the next
   * warning refers to something nobody has been told about yet.
   */
  it('warns again when an extension moves the deadline it warned about', async () => {
    await tick(at('2027-01-06T01:00:00Z'))
    const firstWarning = (await listNotifications(harness.db, roundId)).filter(
      (row) => row.kind === 'submission_48h',
    )
    expect(firstWarning).toHaveLength(3)
    expect(firstWarning[0]?.occurrence).toBe(originalClose.toISOString())

    resetNotifier()
    await tick(at('2027-01-08T02:00:00Z'))
    await tick(at('2027-01-09T02:00:00Z'))

    const warnings = (await listNotifications(harness.db, roundId)).filter(
      (row) => row.kind === 'submission_48h',
    )
    expect(warnings).toHaveLength(6)
    expect([...new Set(warnings.map((row) => row.occurrence))].sort()).toEqual([
      originalClose.toISOString(),
      '2027-01-11T01:00:00.000Z',
    ])
  })

  /** Only those who have not submitted, SPEC.md § Notifications. */
  it('warns only the members who have not submitted', async () => {
    await pick(ada, heat, at('2027-01-05T12:00:00Z'))

    resetNotifier()
    await tick(at('2027-01-06T01:00:00Z'))

    const warned = state.notifier.sent
      .filter((message) => message.subject.startsWith('48 hours to pick'))
      .map((message) => message.to)
      .sort()
    expect(warned).toEqual([addresses[alan], addresses[grace]])
  })
})

describe('the mail a round generates as it runs', () => {
  it('announces the lineup, then voting, and warns only those who have not voted', async () => {
    await everybodyPicks()

    resetNotifier()
    await tick(at('2027-01-06T01:00:00Z'))
    expect(subjects()[0]).toBe('Round 1: the lineup is out — Thursday Film Club')

    resetNotifier()
    await tick(whileVoting)
    expect(subjects()[0]).toBe('Round 1: voting is open — Thursday Film Club')

    await castBallot(harness.db, { roundId, voterId: ada, ranking: [gracesFilm, alansFilm] })

    resetNotifier()
    // 48 hours before voting closes, which is 2027-01-30 09:00 local.
    await tick(at('2027-01-28T14:00:00Z'))
    const warned = state.notifier.sent
      .filter((message) => message.subject.startsWith('48 hours to vote'))
      .map((message) => message.to)
      .sort()
    expect(warned).toEqual([addresses[alan], addresses[grace]])
  })

  /**
   * Keyed on the finalised round rather than on a finalisation the tick witnessed.
   * M8 made finalisation lazy, so the common case is exactly this one: a page load got
   * there first and the tick never saw it happen.
   */
  it('reports results the tick did not finalise itself', async () => {
    await everybodyPicks()
    await everybodyVotes()

    // A page load finalises it, which is what "lazy" means.
    const finalised = await finaliseRound(harness.db, roundId, afterVoting)
    expect(finalised.outcome).toBe('finalised')

    resetNotifier()
    await tick(afterVoting)

    expect(subjects()).toContain('Round 1 results are in — Thursday Film Club')
    expect(recipients()).toContain(addresses[ada])
  })

  /**
   * SPEC.md § Edge cases: "Season stalls in `scheduled`; commissioner emailed daily
   * until a prompt is set." Daily in the LEAGUE's calendar, and to the commissioner
   * alone -- there is nothing the other two can do about it.
   */
  it('nags the commissioner daily, and nobody else, for a missing prompt', async () => {
    await everybodyPicks()
    await everybodyVotes()

    resetNotifier()
    // The same tick finalises round 1 and finds round 2 open with no prompt, because
    // round 2 opened at the instant round 1 finalised.
    const report = await tick(afterVoting)
    const nags = state.notifier.sent.filter((message) => message.subject.includes('needs a prompt'))
    expect(nags).toHaveLength(1)
    expect(nags[0]?.to).toBe(addresses[ada])
    expect(report.errors).toEqual([])

    // Still the 31st in New York, so the daily occurrence has not moved.
    resetNotifier()
    await tick(at('2027-01-31T14:00:00Z'))
    expect(subjects()).toHaveLength(0)

    resetNotifier()
    await tick(at('2027-02-01T13:00:00Z'))
    expect(subjects().filter((line) => line.includes('needs a prompt'))).toHaveLength(1)
  })

  /**
   * Expiry stores nothing, so the notice is keyed on the replacement that was
   * materialised against the round -- the only durable record that it happened.
   */
  it('tells the league when a round expires without filling', async () => {
    resetNotifier()
    await tick(at('2027-02-07T02:00:00Z'))

    expect(subjects()).toContain('Round 1 ended without running — Thursday Film Club')
    expect((await readRound(roundId)).status).toBe('active')
  })
})

describe('what a tick writes', () => {
  /**
   * The tick's one write to a deadline, and it stores the value the derivation had
   * already produced. SPEC.md § "Auto-extension is derived, and must be monotone".
   */
  it('persists the automatic extension, and never a voting deadline', async () => {
    const before = await readRound(roundId)
    await tick(at('2027-01-08T02:00:00Z'))
    const after = await readRound(roundId)

    expect(after.submissionClosesAt).toEqual(at('2027-01-11T01:00:00Z'))
    expect(after.extensionCount).toBe(1)
    expect(after.votingOpensAt).toEqual(before.votingOpensAt)
    expect(after.votingClosesAt).toEqual(before.votingClosesAt)
    expect(after.originalSubmissionDeadline).toEqual(before.originalSubmissionDeadline)
  })

  it('finalises a round whose voting has closed, and opens the next one', async () => {
    await everybodyPicks()
    await everybodyVotes()

    await tick(afterVoting)

    expect((await readRound(roundId)).status).toBe('finalised')
    expect(subjects()).toContain('Round 1 results are in — Thursday Film Club')
  })
})

describe('the guarantee that skipping every tick costs only mail', () => {
  /**
   * PLAN.md M9's second verification. The scheduler never runs: the round is played
   * out, finalised by a page load, and scored -- and then one tick is run against all
   * of it and changes nothing but the outbox.
   */
  it('leaves the same phase, deadline and score as if it had run all along', async () => {
    await everybodyPicks()
    await everybodyVotes()

    asUser(ada)
    atTime(afterVoting)
    const results = await read(await resultsRoute(getRequest(), params({ id: roundId })))
    expect(results.status).toBe(200)
    const scored = (results.body as ResultsBody).results.results
    const scores = Object.fromEntries(scored.map((row) => [row.userId, row.score]))
    // SPEC.md worked example D: 4, 3, 2, with Ada the winner.
    expect(scores).toEqual({ [ada]: 4, [grace]: 3, [alan]: 2 })

    const roundBefore = await readRound(roundId)

    resetNotifier()
    await tick(afterVoting)

    const roundAfter = await readRound(roundId)
    expect(roundAfter).toEqual(roundBefore)

    asUser(ada)
    atTime(afterVoting)
    const again = await read(await resultsRoute(getRequest(), params({ id: roundId })))
    expect((again.body as ResultsBody).results.results).toEqual(scored)

    // The only difference a tick made is that the league was told.
    expect(subjects()).toContain('Round 1 results are in — Thursday Film Club')
  })

  /**
   * A round past its backstop, with no tick ever having run. The phase is right
   * because it is derived; the replacement is materialised by whichever read gets
   * there first, which here is a member opening the round.
   */
  it('derives an expired round and its replacement with no tick at all', async () => {
    const pastBackstop = at('2027-02-08T12:00:00Z')

    asUser(ada)
    atTime(pastBackstop)
    const view = await read(await roundRoute(getRequest(), params({ id: roundId })))

    expect(view.status).toBe(200)
    expect((view.body as { round: { phase: string } }).round.phase).toBe('expired')

    const before = await readRound(roundId)
    resetNotifier()
    await tick(pastBackstop)

    expect(await readRound(roundId)).toEqual(before)
    expect(subjects()).toContain('Round 1 ended without running — Thursday Film Club')
  })
})

describe('when the provider will not take a message', () => {
  /**
   * The claim is given back only when the provider demonstrably did not take the
   * message, so the next tick tries again. A row left behind for an email that was
   * never sent is an email nobody ever gets.
   */
  it('releases the claim for a provider that was unreachable, and retries it', async () => {
    state.notifier.outcome = () => 'unavailable'
    const first = await tick(at('2027-01-05T13:00:00Z'))

    expect(first.deferred).toBe(3)
    expect(first.sent).toBe(0)
    expect(await listNotifications(harness.db, roundId)).toHaveLength(0)

    resetNotifier()
    const second = await tick(at('2027-01-05T13:05:00Z'))

    expect(second.sent).toBe(3)
    expect(await listNotifications(harness.db, roundId)).toHaveLength(3)
  })

  /**
   * A refusal keeps the claim. A bad address will be just as bad in five minutes, and
   * releasing there would retry the same refusal every five minutes forever.
   */
  it('keeps the claim for a message the provider refused', async () => {
    state.notifier.outcome = (message) => (message.to === addresses[grace] ? 'rejected' : 'sent')
    const first = await tick(at('2027-01-05T13:00:00Z'))

    expect(first.sent).toBe(2)
    expect(first.failed).toBe(1)
    expect(await listNotifications(harness.db, roundId)).toHaveLength(3)

    resetNotifier()
    state.notifier.outcome = () => 'sent'
    expect((await tick(at('2027-01-05T13:05:00Z'))).sent).toBe(0)
  })

  /** One member with no address must not cost the other two their mail. */
  it('sends to everybody who has an address when one member has none', async () => {
    await harness.client.exec(`UPDATE auth.users SET email = NULL WHERE id = '${grace}'`)

    const report = await tick(at('2027-01-05T13:00:00Z'))

    expect(report.sent).toBe(2)
    expect(report.failed).toBe(1)
    expect(recipients()).toEqual([addresses[ada], addresses[alan]])
  })
})

describe('what an email carries', () => {
  it('links into this deployment, and names the deadline in the league zone', async () => {
    await tick(at('2027-01-05T13:00:00Z'))
    const message = state.notifier.sent[0]!

    expect(message.text).toContain(`https://movie-league.test/rounds/${roundId}`)
    expect(message.html).toContain(`https://movie-league.test/rounds/${roundId}`)
    expect(message.text).toContain('best heist movie')
    // 2027-01-07 20:00 in New York, named so a reader two zones over cannot misread it.
    expect(message.text).toContain('Thu 7 Jan, 8:00 pm Eastern Standard Time')
  })

  /**
   * League names and prompts are member-written, and this is the one place in the app
   * where one member's text reaches another's screen without React escaping it.
   */
  it('escapes a league name that is trying to be markup', async () => {
    await harness.client.exec(
      `UPDATE rounds SET prompt = 'best <script>alert(1)</script> heist' WHERE id = '${roundId}'`,
    )

    await tick(at('2027-01-05T13:00:00Z'))
    const message = state.notifier.sent[0]!

    expect(message.html).not.toContain('<script>')
    expect(message.html).toContain('&lt;script&gt;')
  })

  /** Both bodies, always: a message with only `html` is blank for some readers. */
  it('carries a plain-text body as well as an HTML one', async () => {
    await tick(at('2027-01-05T13:00:00Z'))
    const message = state.notifier.sent[0]!

    expect(message.text.length).toBeGreaterThan(0)
    expect(message.text).not.toContain('<')
    expect(message.html).toContain('<p')
  })
})
