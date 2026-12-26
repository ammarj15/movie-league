/**
 * The driver's message for a rejected query, never the SQL that caused it.
 *
 * Drizzle wraps a driver error as `Failed query: <the whole statement>` and hangs the
 * real one off `cause`. Asserting against the wrapper is worse than useless: the
 * statement text contains every column name involved, so `rejects.toThrow(/invite_code/)`
 * passes whether the unique constraint fired or the row inserted happily and something
 * else went wrong three lines later. Returning only the cause makes that impossible.
 */
export async function rejectionMessage(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause
    if (cause instanceof Error) return cause.message
    if (error instanceof Error) return error.message
    return String(error)
  }

  throw new Error('expected the query to be rejected, but it resolved')
}
