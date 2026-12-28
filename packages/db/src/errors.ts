/**
 * Recognising a constraint the database rejected.
 *
 * Drizzle wraps a driver error as `Failed query: <the whole statement>` and puts the real
 * one on `cause`. Matching the wrapper would match the constraint name wherever it appears
 * in the quoted SQL, which is almost always -- so this reads the cause and only the cause.
 */
export function isConstraintViolation(error: unknown, constraint: string): boolean {
  const cause = (error as { cause?: unknown } | null)?.cause
  const message =
    cause instanceof Error ? cause.message : error instanceof Error ? error.message : ''

  return message.includes(constraint)
}

/** Named so a retry loop cannot drift from the constraint it is retrying. */
export const inviteCodeUniqueConstraint = 'leagues_invite_code_unique'

/**
 * Raised by the trigger in migration 0002, not by a named constraint -- capacity needs
 * a count and a lock, which a CHECK cannot express. The name leads the exception
 * message so this matches exactly as the unique indexes do.
 */
export const leagueCapacityConstraint = 'league_members_capacity'

/**
 * The two constraints a losing racer hits when two requests both try to materialise the
 * replacement for the same expired round. Either is the same outcome -- somebody else
 * created it -- so both are retried by re-reading rather than failing.
 */
export const roundReplacedOnceConstraint = 'rounds_replaces_at_most_once'
export const roundIndexPerSeasonConstraint = 'rounds_index_per_season'

/**
 * Raised by the trigger in migration 0006. SPEC.md § Data model asks for the rule "in
 * core + trigger" -- `validateBallot` refuses it first and writes the sentence a member
 * reads; this is what every other path hits. Like the capacity trigger, the name leads
 * the exception message so it matches as a named constraint would.
 */
export const voteOwnFilmConstraint = 'votes_not_your_own_film'
