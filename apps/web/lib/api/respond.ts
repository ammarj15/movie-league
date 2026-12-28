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

/**
 * The request itself is wrong. `reason` defaults to a generic code and is worth setting
 * whenever a client might need to branch rather than just print the message -- the
 * leave route's `successor_required` is the case. Nothing branches on it yet: the web
 * UI keeps its picker visible and prints the message. It is there so a mobile client,
 * or a later version of this one, does not have to match on English.
 */
export const badRequest = (message: string, reason = 'invalid_request'): Response =>
  json({ error: reason, message }, 400)

/**
 * The caller is a member and may see this league; they may not do this to it.
 *
 * Deliberately not 404. SPEC rule 1 hides a league from people who are not in it, and
 * `notFound` is what does that. Giving a member 404 for a commissioner-only action
 * would deny the existence of a league whose roster they are looking at -- a fiction
 * that protects nothing, because they already know it is there.
 */
export const forbidden = (message: string): Response => json({ error: 'forbidden', message }, 403)

/**
 * The request was well-formed and permitted; the league is in a state that refuses it.
 * `error` carries the reason as a stable string so a client can choose its own wording
 * rather than parsing ours.
 *
 * `extra` is for a refusal the caller has to act on rather than merely report -- the
 * overlap warning is the case, because the click-through has to say what it is warning
 * about. Anything put here is sent to the browser, so it is held to the same visibility
 * rules as a success body.
 */
export const conflict = (
  reason: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response => json({ error: reason, message, ...extra }, 409)

/** A field that must be a well-formed uuid, or null. */
export const uuidField = (body: Record<string, unknown>, field: string): string | null => {
  const value = stringField(body, field)
  return value !== null && isUuid(value) ? value : null
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Checked before a query rather than after one fails: Postgres rejects a malformed
 * uuid at parse time, and letting that become a 500 tells a caller their guess was at
 * least well-formed -- a smaller oracle than 403, but an oracle.
 */
export const isUuid = (value: string): boolean => uuidPattern.test(value)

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
