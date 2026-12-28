/**
 * The M1 tables from SPEC.md § Data model: profiles, leagues, league_members. Later
 * milestones add the rest; nothing is declared here before the milestone that uses it.
 *
 * Every table has RLS enabled and **no policies**, which is the whole access-control
 * design, not an oversight. Clients hold a publishable key that can read nothing; all
 * access is server-side through our API over a role that bypasses RLS. A policy added
 * here would be a permission granted to the browser.
 *
 * Constraints are treated as correctness guarantees rather than belt-and-braces -- see
 * DECISIONS.md § "Database tests run on PGlite". If a rule can be expressed as a
 * constraint, it is, and a test proves the database actually rejects the violation.
 */

import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import {
  defaultSeasonRounds,
  maxLeagueSize,
  maxSeasonRounds,
  minLeagueSize,
  minSeasonRounds,
} from '@movie-league/core'

// Every column is named explicitly rather than relying on a casing convention. The
// convention has to be configured in two places -- drizzle-kit for the DDL and drizzle()
// for the queries -- and when only one of them has it the schema builds fine and every
// query fails at runtime against a column that does not exist.
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()

/**
 * `id` is `auth.users.id`. There is deliberately no foreign key to it: `auth` is
 * Supabase's schema, not ours, and Drizzle neither owns nor migrates it. The id is
 * written from a verified session, so the only way to get a bad one here is a bug in our
 * own auth code, which a foreign key would turn into a 500 rather than prevent.
 */
export const profiles = pgTable('profiles', {
  id: uuid('id').primaryKey(),
  displayName: text('display_name').notNull(),
  createdAt: createdAt(),
}).enableRLS()

export const leagues = pgTable(
  'leagues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    commissionerId: uuid('commissioner_id')
      .notNull()
      .references(() => profiles.id),
    /** IANA zone. Validated by `validateTimeZone` in core before it reaches here. */
    timeZone: text('time_zone').notNull(),
    inviteCode: text('invite_code').notNull().unique(),
    /**
     * Capacity is per-league rather than global so a commissioner could be given a
     * smaller cap later. There is no `min_members` column: the 3-member minimum is a
     * precondition for *starting a season*, not a property of a league, and a league of
     * 1 or 2 is a valid joinable state (SPEC.md § Glossary).
     */
    maxMembers: integer('max_members').notNull().default(maxLeagueSize),
    createdAt: createdAt(),
  },
  (table) => [
    check(
      'leagues_max_members_in_bounds',
      sql`${table.maxMembers} BETWEEN ${sql.raw(String(minLeagueSize))} AND ${sql.raw(String(maxLeagueSize))}`,
    ),
  ],
).enableRLS()

export const memberRole = pgEnum('member_role', ['commissioner', 'member'])
export const memberStatus = pgEnum('member_status', ['active', 'departed'])

/**
 * A departed member keeps their row so past-season standings stay attributable. They do
 * not count toward `max_members` or toward the 3 needed to start a season.
 *
 * Departure is **not** permanent: given a current invite code and a free seat, they
 * rejoin and this row is reactivated rather than duplicated -- the primary key is
 * (league_id, user_id), so there is exactly one row per person per league, ever. See
 * DECISIONS.md § "Departure is not permanent". Because the roster locks at round 1,
 * `status` only ever changes before round 1 or between seasons.
 */
export const leagueMembers = pgTable(
  'league_members',
  {
    leagueId: uuid('league_id')
      .notNull()
      .references(() => leagues.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.id),
    role: memberRole('role').notNull().default('member'),
    status: memberStatus('status').notNull().default('active'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    departedAt: timestamp('departed_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.leagueId, table.userId] }),
    // "Which leagues am I in" is the first query every page makes, and the primary key
    // is the wrong way round to serve it.
    index('league_members_user_id_idx').on(table.userId),
    // A departed member must carry the timestamp that says when, and an active one must
    // not look departed. Keeping the two columns honest about each other in the database
    // means no query has to defend against the impossible third state.
    check(
      'league_members_departed_at_matches_status',
      sql`(${table.status} = 'departed') = (${table.departedAt} IS NOT NULL)`,
    ),
  ],
).enableRLS()

/**
 * `complete` and `abandoned` are the only two values stored, and both are terminal.
 * NULL means the season is running. Whether a running season is in setup or under way
 * is **derived** from whether round 1 has opened -- see `isSeasonInProgress`.
 */
export const seasonStatus = pgEnum('season_status', ['complete', 'abandoned'])

export const seasons = pgTable(
  'seasons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leagueId: uuid('league_id')
      .notNull()
      .references(() => leagues.id, { onDelete: 'cascade' }),
    /** 1 for a league's first season, counting up. */
    number: integer('number').notNull(),
    /**
     * A **minimum**, not a ceiling: the commissioner may add rounds up to the hard
     * maximum of 8. Counts COUNTING rounds only -- an auto-appended replacement for a
     * cancelled or expired round does not increment it.
     */
    plannedRounds: integer('planned_rounds').notNull().default(defaultSeasonRounds),
    dropLowest: boolean('drop_lowest').notNull().default(true),
    status: seasonStatus('status'),
    /**
     * Descriptive only, never an input. It can only ever equal round 1's `opens_at`,
     * which is what the derivation actually reads.
     */
    settingsLockedAt: timestamp('settings_locked_at', { withTimezone: true }),
    /** An array because a title can be shared -- SPEC.md § Season lifecycle. */
    championIds: uuid('champion_ids').array().notNull().default([]),
    // Not the shared `createdAt()` helper: SPEC.md § Data model names this column
    // `started_at`, and the helper hardcodes `created_at` for every other table.
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    unique('seasons_number_per_league').on(table.leagueId, table.number),
    check(
      'seasons_planned_rounds_in_bounds',
      sql`${table.plannedRounds} BETWEEN ${sql.raw(String(minSeasonRounds))} AND ${sql.raw(String(maxSeasonRounds))}`,
    ),
    // A terminal status and an end time are the same fact recorded twice, so the
    // database keeps them honest about each other -- the same discipline as
    // league_members' departed_at.
    check(
      'seasons_ended_at_matches_status',
      sql`(${table.status} IS NULL) = (${table.endedAt} IS NULL)`,
    ),
    // "Multiple concurrent seasons in one league" is out of scope for v1. A partial
    // unique index makes it unrepresentable rather than merely unimplemented: at most
    // one season per league may be running at a time.
    uniqueIndex('seasons_one_running_per_league')
      .on(table.leagueId)
      .where(sql`${table.status} IS NULL`),
  ],
).enableRLS()

/**
 * Only the states that are NOT derivable. `scheduled`, `submitting`, `watching`,
 * `voting` and `awaiting finalisation` are computed from the timestamps -- storing one
 * would let a stale column disagree with the clock. See `roundPhase` in core.
 */
export const roundStatus = pgEnum('round_status', ['active', 'cancelled', 'finalised'])

export const rounds = pgTable(
  'rounds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seasonId: uuid('season_id')
      .notNull()
      .references(() => seasons.id, { onDelete: 'cascade' }),
    /**
     * Play order, from 1. Can exceed `planned_rounds` and even the hard maximum of 8:
     * a cancelled round keeps its index and its replacement takes the next one.
     */
    index: integer('index').notNull(),
    /** Null until the commissioner writes one. A round with no prompt cannot open. */
    prompt: text('prompt'),
    /**
     * An INPUT. The phase function reads it as given, and it is the instant the roster
     * and drop-lowest lock when it belongs to round 1.
     */
    opensAt: timestamp('opens_at', { withTimezone: true }).notNull(),
    /**
     * These three are a FLOOR, not a schedule. Every effective deadline is
     * `max(stored, derived)`, so a stored value can only ever push a deadline LATER.
     * That is how a commissioner's manual extension survives the cascade, and why a
     * lagging tick can never shorten anyone's window.
     */
    submissionClosesAt: timestamp('submission_closes_at', { withTimezone: true }).notNull(),
    votingOpensAt: timestamp('voting_opens_at', { withTimezone: true }).notNull(),
    votingClosesAt: timestamp('voting_closes_at', { withTimezone: true }).notNull(),
    /** Anchors the 30-day backstop. Rebased with the rest when a prompt is set. */
    originalSubmissionDeadline: timestamp('original_submission_deadline', {
      withTimezone: true,
    }).notNull(),
    /**
     * RECORDS how many extensions have been announced; never an input to phase,
     * scoring or the notification occurrence key. It under-counts whenever a tick was
     * missed, which is exactly why the authoritative value is derived instead.
     */
    extensionCount: integer('extension_count').notNull().default(0),
    status: roundStatus('status').notNull().default('active'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    replacesRoundId: uuid('replaces_round_id').references((): AnyPgColumn => rounds.id, {
      onDelete: 'set null',
    }),
  },
  (table) => [
    unique('rounds_index_per_season').on(table.seasonId, table.index),
    check('rounds_index_is_positive', sql`${table.index} >= 1`),
    check(
      'rounds_cancelled_at_matches_status',
      sql`(${table.status} = 'cancelled') = (${table.cancelledAt} IS NOT NULL)`,
    ),
    // A round is replaced at most once. Without this, two concurrent requests both
    // finding an expired round with no replacement would each append one, and the
    // season would silently grow a duplicate.
    uniqueIndex('rounds_replaces_at_most_once')
      .on(table.replacesRoundId)
      .where(sql`${table.replacesRoundId} IS NOT NULL`),
    // "Which round is this league on" is asked on every page load.
    index('rounds_season_id_idx').on(table.seasonId),
  ],
  // NOTE: there is deliberately NO check that the four timestamps are in order. They
  // are floors, not a sequence: a commissioner extending submissions by ten days
  // legally pushes submission_closes_at past the stored voting_opens_at, because the
  // derivation takes max() at every link and the cascade moves the rest. A constraint
  // here would reject a state SPEC.md requires to be reachable.
).enableRLS()

/**
 * The server-side TMDB cache. SPEC.md § Data model: "never fetched from the browser".
 *
 * `tmdb_id` is the primary key rather than a surrogate, because TMDB's id is the
 * identity of a film everywhere else in this schema -- a submission names one, the
 * duplicate rules compare them, and a second id would only create a way for the two to
 * disagree. Every column but the ids is TMDB's data, refreshed whenever a film is
 * picked again.
 */
export const films = pgTable(
  'films',
  {
    tmdbId: integer('tmdb_id').primaryKey(),
    title: text('title').notNull(),
    /** Null for a film TMDB has no release date for, which happens on the unreleased. */
    releaseYear: integer('release_year'),
    runtime: integer('runtime'),
    overview: text('overview').notNull().default(''),
    posterPath: text('poster_path'),
    backdropPath: text('backdrop_path'),
    /** Null when TMDB credits nobody, which is common on older and smaller films. */
    director: text('director'),
    /** Top-billed: TMDB's first cast entry. */
    leadActor: text('lead_actor'),
    collectionId: integer('collection_id'),
    collectionName: text('collection_name'),
    /** A YouTube key, not a URL. Null when TMDB has no trailer. */
    trailerKey: text('trailer_key'),
    cachedAt: timestamp('cached_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // The overlap warning NAMES the collection -- SPEC.md § Edge cases: "Click-through
    // warning naming the overlap" -- so a row carrying an id without a name would
    // produce a warning with nothing to say. The same discipline as league_members'
    // departed_at and seasons' ended_at: two columns that are one fact stay honest
    // about each other in the database, so no caller has to defend against the third
    // state.
    check(
      'films_collection_id_matches_name',
      sql`(${table.collectionId} IS NULL) = (${table.collectionName} IS NULL)`,
    ),
  ],
).enableRLS()

/**
 * One member's film for one round.
 *
 * Both uniques are rules from SPEC.md, expressed where they cannot be forgotten: one
 * film each, and no two members on the same film in a round. The second is the
 * "Two people pick the same film" edge case -- the API refuses it with a sentence, and
 * this makes it impossible when two members press submit in the same instant.
 *
 * `created_at` is load-bearing, not bookkeeping. The phase function orders by it: the
 * auto-extension keys on when the THIRD film arrived, and the early close on when the
 * LAST one did. Changing a pick therefore updates `updated_at` and leaves `created_at`
 * alone -- a member swapping films is not a new arrival, and treating it as one would
 * push the round's close out every time somebody changed their mind.
 */
export const submissions = pgTable(
  'submissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roundId: uuid('round_id')
      .notNull()
      .references(() => rounds.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.id),
    tmdbId: integer('tmdb_id')
      .notNull()
      .references(() => films.tmdbId),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('submissions_one_per_member_per_round').on(table.roundId, table.userId),
    unique('submissions_one_film_per_round').on(table.roundId, table.tmdbId),
    // "When did each film in this round arrive" is asked on every page load of a live
    // round, because the phase is derived from exactly that.
    index('submissions_round_created_idx').on(table.roundId, table.createdAt),
    // "Has this league played this film before" walks every submission of every round
    // of every season, through `rounds`.
    index('submissions_tmdb_id_idx').on(table.tmdbId),
  ],
).enableRLS()

export const schema = {
  profiles,
  leagues,
  leagueMembers,
  seasons,
  rounds,
  films,
  submissions,
  memberRole,
  memberStatus,
  seasonStatus,
  roundStatus,
}

export type ProfileRow = typeof profiles.$inferSelect
export type LeagueRow = typeof leagues.$inferSelect
export type LeagueMemberRow = typeof leagueMembers.$inferSelect
export type SeasonRow = typeof seasons.$inferSelect
export type RoundRow = typeof rounds.$inferSelect
export type FilmRow = typeof films.$inferSelect
export type SubmissionRow = typeof submissions.$inferSelect
export type MemberRole = (typeof memberRole.enumValues)[number]
export type MemberStatus = (typeof memberStatus.enumValues)[number]
export type SeasonStatus = (typeof seasonStatus.enumValues)[number]
export type RoundStatus = (typeof roundStatus.enumValues)[number]
