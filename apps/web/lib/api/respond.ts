/**
 * Every response any route sends. One place, so the shapes cannot drift apart -- and so
 * that "a non-member is told nothing" is a property of a function rather than a habit.
 */

import { LeagueError } from '@movie-league/core'

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

export const ok = (body: unknown): Response => json(body)
export const created = (body: unknown): Response => json(body, 201)

/**
 * No session, or one that did not survive revalidation.
 *
 * Distinct from `notFound` on purpose: 401 says nothing about whether the thing exists,
 * only that the caller has not identified themselves.
 */
export const unauthorized = (): Response => json({ error: 'unauthorized' }, 401)

/**
 * The only answer a non-member ever gets, for anything.
 *
 * SPEC.md § Visibility rule 1: 404, never 403, because 403 confirms the league exists.
 * The body is a constant, so a league's name, code or roster cannot ride along in an
 * error message -- and so this response is byte-identical whether the league is real
 * and hidden or simply absent.
 */
export const notFound = (): Response => json({ error: 'not_found' }, 404)

export const badRequest = (message: string): Response =>
  json({ error: 'invalid_request', message }, 400)

/** The request was fine; we could not serve it. Retrying later is the right response. */
export const serviceUnavailable = (message: string): Response =>
  json({ error: 'unavailable', message }, 503)

/**
 * Parse a JSON body, or answer 400.
 *
 * A malformed body is a client mistake, not a server fault: letting `request.json()`
 * reject would surface as a 500 and put a stack trace in the logs for every bored
 * passer-by with a curl command.
 */
export async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
    return body as Record<string, unknown>
  } catch {
    return null
  }
}

export const stringField = (body: Record<string, unknown>, field: string): string | null => {
  const value = body[field]
  return typeof value === 'string' ? value : null
}

/**
 * Turn a core validation failure into a 400 with its message, and anything else into a
 * thrown error. A `LeagueError` is a statement about the caller's input and is safe to
 * repeat back; an unexpected error is not.
 */
export function badRequestFrom(error: unknown): Response {
  if (error instanceof LeagueError) return badRequest(error.message)
  throw error
}
