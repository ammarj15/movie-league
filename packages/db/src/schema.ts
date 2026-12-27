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
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import { maxLeagueSize, minLeagueSize } from '@movie-league/core'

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

export const schema = { profiles, leagues, leagueMembers, memberRole, memberStatus }

export type ProfileRow = typeof profiles.$inferSelect
export type LeagueRow = typeof leagues.$inferSelect
export type LeagueMemberRow = typeof leagueMembers.$inferSelect
export type MemberRole = (typeof memberRole.enumValues)[number]
export type MemberStatus = (typeof memberStatus.enumValues)[number]
