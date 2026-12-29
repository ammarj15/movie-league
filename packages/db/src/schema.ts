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
  foreignKey,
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
  notificationKinds,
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
    /**
     * Prompts for the rounds that do not exist yet, oldest first.
     *
     * **A queue, not a column on each round, and that is the whole design.** Rounds
     * materialise one at a time -- round N+1 is written when N finalises -- so there is
     * nowhere to put round 4's prompt in January. Beta asked to word the whole season
     * up front; the obvious answer, inserting all N rounds at once, does not survive
     * contact with `roundPhase`, which returns `scheduled` only while `now <
     * opens_at`. Rounds 3..N would sit on placeholder timestamps that `openNextRound`
     * never rebases (it rebases the next round only), and one extension to round 1
     * pushes the chain past them -- at which point round 3 derives as `submitting`
     * alongside round 2. See DECISIONS.md.
     *
     * So the prompts wait here instead, and `openNextRound` takes the head of the
     * queue as it writes each round. Phase derivation is untouched.
     *
     * Empty is the ordinary state: a commissioner who wants to decide month to month
     * writes nothing here and gets SPEC.md's `prompt_needed` nudge, exactly as before.
     */
    plannedPrompts: text('planned_prompts').array().notNull().default([]),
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
    /** Top-billed: TMDB's first cast entry. The overlap warning compares this one. */
    leadActor: text('lead_actor'),
    /**
     * The first few names of TMDB's cast, in its billing order, for the film card.
     *
     * SPEC.md § Watch asks a card to show "director, cast", and `lead_actor` alone is
     * not a cast. Capped at `castCachedPerFilm` rather than stored whole: a card shows
     * four names, and caching a hundred would be caching a page of credits.
     */
    topCast: text('top_cast').array().notNull().default([]),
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
    // `lead_actor` is a rule's input and `top_cast` is a card's content, and they are
    // the same fact: TMDB's first cast entry. Two columns holding one fact stay honest
    // about each other here, as above -- otherwise a refreshed cache could warn a
    // member that a film "also stars" somebody the card beside it does not list.
    // IS NOT DISTINCT FROM, because both sides are null on a film TMDB credits nobody
    // for, and `= NULL` is not a comparison that holds.
    check(
      'films_lead_actor_is_top_billed',
      sql`${table.leadActor} IS NOT DISTINCT FROM ${table.topCast}[1]`,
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
    // Not a rule of its own: it is what `watches_submission_in_round` references. A
    // foreign key can only point at a unique constraint, and the guarantee being
    // bought is that a watch cannot name one round and a film from another.
    unique('submissions_id_with_round').on(table.id, table.roundId),
    // "When did each film in this round arrive" is asked on every page load of a live
    // round, because the phase is derived from exactly that.
    index('submissions_round_created_idx').on(table.roundId, table.createdAt),
    // "Has this league played this film before" walks every submission of every round
    // of every season, through `rounds`.
    index('submissions_tmdb_id_idx').on(table.tmdbId),
  ],
).enableRLS()

/**
 * "I watched this, and here is my one line about it."
 *
 * A row exists only when a member really has watched a film. SPEC.md § Watch step 3:
 * "leaving it blank simply means no watch is recorded, i.e. you haven't seen it" --
 * so the absence of a row is the meaningful state, and an empty `reaction` would be a
 * third state that means neither thing. The CHECK is what stops it ever existing; the
 * API refuses a blank before it gets this far, and `validateReaction` in core owns the
 * sentence a member reads.
 *
 * `round_id` is stored as well as `submission_id`, which names a round of its own.
 * It is the uniqueness key -- one reaction per member per film per round -- and it is
 * what "every watch in this round" is read by on results night, without a join. The
 * two cannot disagree: `watches_submission_in_round` is a composite foreign key
 * against `(id, round_id)` on submissions, so a row naming one round and a submission
 * from another will not insert.
 */
export const watches = pgTable(
  'watches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roundId: uuid('round_id')
      .notNull()
      .references(() => rounds.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.id),
    /**
     * The film watched. Its foreign key is the composite one below rather than a
     * second key on this column alone: one key, and it carries the extra guarantee.
     * A withdrawn submission takes its watches with it -- the film is no longer in
     * the round, so a reaction to it has nothing left to attach to.
     */
    submissionId: uuid('submission_id').notNull(),
    reaction: text('reaction').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique('watches_one_per_member_per_film').on(table.roundId, table.userId, table.submissionId),
    check('watches_reaction_not_blank', sql`btrim(${table.reaction}) <> ''`),
    foreignKey({
      name: 'watches_submission_in_round',
      columns: [table.submissionId, table.roundId],
      foreignColumns: [submissions.id, submissions.roundId],
    }).onDelete('cascade'),
    // No index beyond the unique above. "Every watch in this round" and "this
    // member's watches in this round" are both prefixes of
    // (round_id, user_id, submission_id), so the unique's own btree serves them;
    // a second one on (round_id, user_id) is a strict prefix of it and buys
    // nothing but a write. M6 added one, M7's review found it. See 0007.
  ],
).enableRLS()

/**
 * One line of one ballot: "this film, in this place".
 *
 * A row per ranked film rather than an array column, because the two uniques below are
 * the rules -- one place per film and one film per place -- and an array cannot carry
 * either. SPEC.md § Data model.
 *
 * **There is no `created_at`, and no update.** A ballot is final the moment it is
 * submitted (SPEC.md § Vote step 4), so every row of one is written in a single
 * transaction and never touched again. Nothing is measured from when a ballot arrived:
 * the submission close needs its timestamps because the 21-day watching window is
 * measured from the last film, while voting's early close only has to answer "has
 * everyone voted", and finalisation records its own `finalised_at`.
 *
 * `round_id` is stored as well as `submission_id` for exactly the reason `watches` does:
 * it is half of both uniqueness rules, it is what a round's ballots are counted by
 * without a join, and `votes_submission_in_round` is a composite foreign key against
 * `(id, round_id)` on submissions, so a vote naming one round and a film from another
 * will not insert.
 *
 * "A voter may not rank their own film" is a trigger rather than a CHECK: the rule spans
 * two tables and a CHECK cannot see one. SPEC.md calls for it "in core + trigger", and
 * `validateBallot` is the half that produces the sentence a member reads.
 */
export const votes = pgTable(
  'votes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    roundId: uuid('round_id')
      .notNull()
      .references(() => rounds.id, { onDelete: 'cascade' }),
    voterId: uuid('voter_id')
      .notNull()
      .references(() => profiles.id),
    /** The film ranked. Its foreign key is the composite one below, as `watches` is. */
    submissionId: uuid('submission_id').notNull(),
    /** 1 is best. A ballot's ranks are exactly 1..k, which the API checks before this. */
    rank: integer('rank').notNull(),
  },
  (table) => [
    unique('votes_one_place_per_film').on(table.roundId, table.voterId, table.submissionId),
    unique('votes_one_film_per_place').on(table.roundId, table.voterId, table.rank),
    // The floor only. Contiguity is a property of the ballot as a whole and cannot be
    // expressed row by row; `validateBallot` is where it is decided, and a gapped
    // ballot is refused rather than renumbered.
    check('votes_rank_is_a_place', sql`${table.rank} >= 1`),
    foreignKey({
      name: 'votes_submission_in_round',
      columns: [table.submissionId, table.roundId],
      foreignColumns: [submissions.id, submissions.roundId],
    }).onDelete('cascade'),
    // No index beyond the uniques above, for the same reason `watches` has none.
    // "Who has voted in this round" and "what did this voter rank" are both prefixes
    // of votes_one_place_per_film's (round_id, voter_id, submission_id).
  ],
).enableRLS()

/**
 * One member's score in one round, frozen.
 *
 * SPEC.md § Data model: *"Materialised once at finalisation; history is immutable."*
 * Every other table here records something a member did; this one records what the
 * league decided about it, which is why it is the only table with a trigger refusing
 * `UPDATE`. "Recomputing a finalised round is a bug, not a feature -- it is how
 * retroactive scoring changes would sneak in" is a sentence, and
 * `round_results_is_immutable` in migration 0008 is the guarantee behind it.
 *
 * **A row for every active member**, including one who never submitted: SPEC.md is
 * explicit that they get real zeroes rather than a missing row, because drop-lowest and
 * the leaderboard both need a 0 to work with and an absent row makes "your lowest round"
 * ambiguous. `seasonStandings` in core refuses a round that is missing one.
 *
 * `points_received` and `films_skipped` are stored alongside `score` rather than being
 * recoverable from it, because they are not: SPEC.md worked examples C and F have a
 * member whose film genuinely received points while their score is forced to 0 for
 * having ranked nothing. The results page shows the arithmetic, and the arithmetic is
 * these three columns.
 */
export const roundResults = pgTable(
  'round_results',
  {
    roundId: uuid('round_id')
      .notNull()
      .references(() => rounds.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.id),
    /** What this member's film was awarded, before their own skip penalty. */
    pointsReceived: integer('points_received').notNull(),
    /** Films they were eligible to rank and did not. E for a member who never voted. */
    filmsSkipped: integer('films_skipped').notNull(),
    /** `films_skipped x config.skipPenalty`, stored so a config change cannot rewrite history. */
    penalty: integer('penalty').notNull(),
    /** The floored score. 0 for no submission and for "ranked nothing", before the floor. */
    score: integer('score').notNull(),
    isRoundWinner: boolean('is_round_winner').notNull(),
    finalisedAt: timestamp('finalised_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.roundId, table.userId] }),
    // Every one of the four is a count or a tally of points, and SPEC.md § Scoring
    // floors the score at 0. None can be negative, and a negative one would mean the
    // scorer had gone wrong in a way the leaderboard would silently total up.
    check(
      'round_results_values_are_not_negative',
      sql`${table.pointsReceived} >= 0 AND ${table.filmsSkipped} >= 0 AND ${table.penalty} >= 0 AND ${table.score} >= 0`,
    ),
    // "A round where everyone scores 0 has no winner" -- SPEC.md worked example F. The
    // converse is what is checkable row by row: a winner scored something.
    check('round_results_a_winner_scored', sql`NOT ${table.isRoundWinner} OR ${table.score} > 0`),
    // No index beyond the primary key. Every read of this table filters on
    // `round_id`, which is the key's own prefix: `listRoundResults` drives off it and
    // joins INTO `league_members`, and `listFinalisedRounds` does the same across a
    // season. Nothing asks for "this member's rounds". 0008 added an index on
    // `user_id` with a comment arguing for a query that does not exist; 0009 drops it.
    // Third of its kind after the two M7's review found -- see 0007.
  ],
).enableRLS()

/**
 * The kinds are `packages/core`'s list, as an enum rather than free text.
 *
 * SPEC.md § Notifications is a closed table of eleven triggers, and every other closed
 * set in this schema is an enum for the same reason: a typo in a `kind` would create a
 * dedup key that collides with nothing and mail the league on every tick, forever.
 * The cost is that adding a kind needs a migration, which is the correct amount of
 * friction for a new email a hundred people cannot unsubscribe from.
 */
export const notificationKind = pgEnum('notification_kind', notificationKinds)

/** Polymorphic: `season_ended` has no round to key on. */
export const notificationSubject = pgEnum('notification_subject', ['round', 'season'])

/**
 * One email, written **before** it is sent.
 *
 * SPEC.md § Notifications: "Each notification is written to `notifications` before
 * sending, under the unique key `(user_id, kind, subject_type, subject_id,
 * occurrence)`, so a scheduler retry cannot double-send." The unique IS the dedup --
 * the tick inserts and reads back whether it was the one that got the row, and only
 * the winner sends. A tick that crashes between the insert and the send loses that one
 * email rather than sending it twice, which is the trade SPEC picks by saying "before".
 *
 * `occurrence` is what lets a kind legitimately repeat. Each repeating kind derives it
 * from the thing that changed -- the derived extension index, the new deadline, the
 * league-local date -- and `dueNotifications` in core is where that derivation lives.
 * Everything else leaves it `''` and is therefore once-only, which is why the column is
 * NOT NULL with an empty default: a nullable column would make the unique key useless,
 * since in Postgres two NULLs do not collide.
 *
 * **`subject_id` carries no foreign key**, which is the price of one table serving both
 * a round and a season. The alternative -- two nullable columns and a CHECK -- buys
 * referential integrity for rows nothing ever reads back: this table is written and
 * tested for collisions, never joined. A round deleted in a test fixture leaves a row
 * behind, and a row behind is a notification correctly not sent twice.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.id),
    kind: notificationKind('kind').notNull(),
    subjectType: notificationSubject('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    occurrence: text('occurrence').notNull().default(''),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique('notifications_once_per_occurrence').on(
      table.userId,
      table.kind,
      table.subjectType,
      table.subjectId,
      table.occurrence,
    ),
    // No index beyond that unique. The only statement this table ever takes is an
    // INSERT ... ON CONFLICT DO NOTHING against exactly those five columns, which is
    // the unique's own btree. Nothing lists a member's notifications, and an index for
    // a query that does not exist is the mistake 0007 and 0009 both exist to undo.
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
  watches,
  votes,
  roundResults,
  notifications,
  memberRole,
  memberStatus,
  seasonStatus,
  roundStatus,
  notificationKind,
  notificationSubject,
}

export type ProfileRow = typeof profiles.$inferSelect
export type LeagueRow = typeof leagues.$inferSelect
export type LeagueMemberRow = typeof leagueMembers.$inferSelect
export type SeasonRow = typeof seasons.$inferSelect
export type RoundRow = typeof rounds.$inferSelect
export type FilmRow = typeof films.$inferSelect
export type SubmissionRow = typeof submissions.$inferSelect
export type WatchRow = typeof watches.$inferSelect
export type VoteRow = typeof votes.$inferSelect
export type RoundResultRow = typeof roundResults.$inferSelect
export type NotificationRow = typeof notifications.$inferSelect
export type MemberRole = (typeof memberRole.enumValues)[number]
export type MemberStatus = (typeof memberStatus.enumValues)[number]
export type SeasonStatus = (typeof seasonStatus.enumValues)[number]
export type RoundStatus = (typeof roundStatus.enumValues)[number]
export type NotificationSubject = (typeof notificationSubject.enumValues)[number]
