/**
 * Everything the scheduler needs to know about one league, in one read.
 *
 * The tick is the only caller. It wants three things at once -- the materialisations
 * the derivation says are owed, the facts `dueNotifications` takes, and the handful of
 * labels an email names -- and it wants them over a `max: 1` connection pool, which is
 * why they are assembled here rather than fetched a query at a time from `apps/web`.
 *
 * **Nothing here decides anything, including what to send.** `resolveCurrentRound` and
 * `finaliseRound` are M8's functions, called from a second place: the tick is a trigger
 * for logic that already works when called directly, which is PLAN.md's sequencing
 * note made literal. What is due is `dueNotifications` in `@movie-league/core`.
 */

import { asc, desc, eq } from 'drizzle-orm'
import type { LeagueNotificationFacts, RoundSchedule } from '@movie-league/core'
import type { Db } from '../client'
import { leagues, rounds, seasons, type LeagueRow } from '../schema'
import { listActiveMemberIds } from './roster'
import { listSubmissionOwners } from './submissions'
import { listBallotedVoterIds } from './votes'
import { lastFinalisedRound } from './round-chain'
import { persistExtension, resolveCurrentRound } from './rounds'

/** What an email's subject line is allowed to call a round or a season. */
export interface SubjectLabel {
  readonly subjectType: 'round' | 'season'
  /** The round's play order, or the season's number. Both are 1-based and human. */
  readonly number: number
  /** The round's prompt, when it has one. Null for a season and for a bare round. */
  readonly prompt: string | null
}

export interface TickLeague {
  readonly leagueId: string
  readonly leagueName: string
  readonly timeZone: string
  readonly facts: LeagueNotificationFacts
  /**
   * The current round's effective deadlines -- the dates the copy prints.
   *
   * Effective, never the stored columns: a member reading "closes 7 January" beside a
   * round that extended to the 10th is the scheduler lag SPEC.md promises nobody ever
   * sees, and an email is the one place a stale date cannot be corrected by a refresh.
   */
  readonly schedule: RoundSchedule | null
  /** Every round and season a due notification could name, by subject id. */
  readonly labels: ReadonlyMap<string, SubjectLabel>
}

/**
 * Every league, oldest first.
 *
 * All of them, on every tick, with no "changed since" filter. At this scale -- leagues
 * of five, a round a month -- a filter would be a cache to get wrong, and the work for
 * a quiet league is a handful of indexed reads that write nothing. It is also what
 * keeps the free Supabase project from pausing after seven quiet days, which SETUP.md
 * § 3 lists as a reason the tick exists at all.
 */
export async function listLeaguesForTick(db: Db): Promise<LeagueRow[]> {
  return db.select().from(leagues).orderBy(asc(leagues.createdAt), asc(leagues.id))
}

/**
 * Resolve one league, perform what the derivation says is owed, and report what it is
 * owed in its inbox.
 *
 * The materialisations come first, because they change what the league IS on:
 * `resolveCurrentRound` finalises a round whose voting has closed and writes the
 * replacement an expired round needs, and a season whose last round finalises ends
 * inside that call. The extension is persisted after it, and the facts are read against
 * what is left.
 */
export async function readTickLeague(db: Db, league: LeagueRow, now: Date): Promise<TickLeague> {
  const resolved = await resolveCurrentRound(db, league.id, now)

  // Persisting the extension does not change what is read back, and that is not an
  // accident to work around -- it is the proof that this write is a persistence rather
  // than a decision. The column is set to the value `effectiveDeadlines` already
  // derived, and the derivation takes max(stored, derived), so the answer afterwards is
  // the one every page load has been showing since the extension became true.
  if (resolved) await persistExtension(db, resolved.round.id, now)

  const activeMemberIds = await listActiveMemberIds(db, league.id)
  const labels = new Map<string, SubjectLabel>()

  // The LATEST season, running or not -- not the running one. A season that has just
  // ended still owes its final round a "results are in", and `getRunningSeason` would
  // answer null for exactly the league that needs both emails most.
  const [latestSeason] = await db
    .select()
    .from(seasons)
    .where(eq(seasons.leagueId, league.id))
    .orderBy(desc(seasons.number))
    .limit(1)

  const finalised = latestSeason ? await lastFinalisedRound(db, latestSeason.id) : null
  if (finalised) {
    labels.set(finalised.id, {
      subjectType: 'round',
      number: finalised.index,
      prompt: finalised.prompt,
    })
  }

  const endedSeasonId = latestSeason && latestSeason.status !== null ? latestSeason.id : null
  if (latestSeason && endedSeasonId !== null) {
    labels.set(latestSeason.id, {
      subjectType: 'season',
      number: latestSeason.number,
      prompt: null,
    })
  }

  if (resolved) {
    labels.set(resolved.round.id, {
      subjectType: 'round',
      number: resolved.round.index,
      prompt: resolved.round.prompt,
    })

    // The round this one replaces is named by `round_cancelled`, and is the one round a
    // due notification can point at that nothing else above has read.
    if (resolved.round.replacesRoundId !== null) {
      const [replaced] = await db
        .select({ index: rounds.index, prompt: rounds.prompt })
        .from(rounds)
        .where(eq(rounds.id, resolved.round.replacesRoundId))
        .limit(1)
      if (replaced) {
        labels.set(resolved.round.replacesRoundId, {
          subjectType: 'round',
          number: replaced.index,
          prompt: replaced.prompt,
        })
      }
    }
  }

  return {
    leagueId: league.id,
    leagueName: league.name,
    timeZone: league.timeZone,
    schedule: resolved?.schedule ?? null,
    labels,
    facts: {
      commissionerId: league.commissionerId,
      activeMemberIds,
      latestFinalisedRoundId: finalised?.id ?? null,
      endedSeasonId,
      current: resolved
        ? {
            roundId: resolved.round.id,
            state: resolved.state,
            submitterIds: (await listSubmissionOwners(db, resolved.round.id)).map(
              (owner) => owner.userId,
            ),
            voterIds: await listBallotedVoterIds(db, resolved.round.id),
            replacesRoundId: resolved.round.replacesRoundId,
          }
        : null,
    },
  }
}
