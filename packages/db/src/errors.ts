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
