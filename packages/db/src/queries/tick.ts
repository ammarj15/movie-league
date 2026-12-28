/**
 * Everything the scheduler needs to know about one league, behind one call.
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

import { aliasedTable, and, asc, desc, eq, isNotNull } from 'drizzle-orm'
import type { LeagueNotificationFacts, RoundSchedule } from '@movie-league/core'
import type { Db } from '../client'
import { leagues, rounds, seasons, type LeagueRow } from '../schema'
import { listActiveMemberIds } from './roster'
import { listSubmissionOwners } from './submissions'
import { listBallotedVoterIds } from './votes'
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

  // The latest round in this league that HAS finalised, across every season -- not the
  // latest round of the latest season. The two differ for exactly as long as it takes a
  // commissioner to read the final results and press "start a season": the moment they
  // do, the newest season has no finalised round, and keying on it would lose the
  // "results are in" for the round that ended the last one.
  //
  // This is the shape DECISIONS.md § "The leaderboard shows the newest season that
  // *has* a table" already records getting wrong once, for the same reason -- a newest
  // season is not a season with anything to say.
  const [finalised] = await db
    .select({ id: rounds.id, index: rounds.index, prompt: rounds.prompt })
    .from(rounds)
    .innerJoin(seasons, eq(seasons.id, rounds.seasonId))
    .where(and(eq(seasons.leagueId, league.id), eq(rounds.status, 'finalised')))
    .orderBy(desc(seasons.number), desc(rounds.index))
    .limit(1)
  if (finalised) {
    labels.set(finalised.id, {
      subjectType: 'round',
      number: finalised.index,
      prompt: finalised.prompt,
    })
  }

  // And the latest season that has ENDED, for the same reason.
  const [endedSeason] = await db
    .select({ id: seasons.id, number: seasons.number })
    .from(seasons)
    .where(and(eq(seasons.leagueId, league.id), isNotNull(seasons.status)))
    .orderBy(desc(seasons.number))
    .limit(1)
  if (endedSeason) {
    labels.set(endedSeason.id, {
      subjectType: 'season',
      number: endedSeason.number,
      prompt: null,
    })
  }

  // The latest round in this league that something was materialised to replace --
  // cancelled by the commissioner, or expired. Read here rather than off the current
  // round, because `endSeasonEarly` leaves no current round at all and a commissioner
  // who cancels a round and then ends the season would take the notice with them.
  // Found by M9's pre-review, which reproduced the loss.
  const replacement = aliasedTable(rounds, 'replacement')
  const [replaced] = await db
    .select({ id: rounds.id, index: rounds.index, prompt: rounds.prompt })
    .from(replacement)
    .innerJoin(rounds, eq(rounds.id, replacement.replacesRoundId))
    .innerJoin(seasons, eq(seasons.id, replacement.seasonId))
    .where(eq(seasons.leagueId, league.id))
    .orderBy(desc(seasons.number), desc(replacement.index))
    .limit(1)
  if (replaced) {
    labels.set(replaced.id, {
      subjectType: 'round',
      number: replaced.index,
      prompt: replaced.prompt,
    })
  }

  if (resolved) {
    labels.set(resolved.round.id, {
      subjectType: 'round',
      number: resolved.round.index,
      prompt: resolved.round.prompt,
    })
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
      endedSeasonId: endedSeason?.id ?? null,
      latestReplacedRoundId: replaced?.id ?? null,
      current: resolved
        ? {
            roundId: resolved.round.id,
            state: resolved.state,
            submitterIds: (await listSubmissionOwners(db, resolved.round.id)).map(
              (owner) => owner.userId,
            ),
            voterIds: await listBallotedVoterIds(db, resolved.round.id),
          }
        : null,
    },
  }
}
