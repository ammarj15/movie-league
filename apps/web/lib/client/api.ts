/**
 * Calling our own API from the browser.
 *
 * Every write in the app goes through here rather than through a server action: the
 * routes are what a mobile client would call, and keeping the web app on the same path
 * is what stops a rule quietly growing a second implementation on the way to the
 * database.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The stable `error` code from the body, for callers that must branch on it. */
    readonly reason: string | null,
    /**
     * The rest of the refusal body, for the rare refusal that carries something to act
     * on. The overlap warning is the case: it is a question, and the click-through has
     * to be able to say what it is warning about.
     */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * `signal` is for the one caller that can outrun itself: film search fires on every
 * keystroke, so by the time "hea" comes back "heat" is already in flight and the older
 * request is not merely uninteresting but actively wrong to render. Aborting it frees
 * the socket as well as discarding the answer -- a phone on a slow connection has six
 * of these open otherwise.
 *
 * An abort surfaces as `fetch`'s own `AbortError`, deliberately not wrapped in
 * `ApiError`: it is not a refusal from our API, and a caller must be able to tell "I
 * cancelled this" from "the server said no" without matching on a string.
 */
export async function send<T>(
  url: string,
  method: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(signal ? { signal } : {}),
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })

  const payload: unknown = await response.json().catch(() => null)

  if (!response.ok) {
    const body = (payload ?? {}) as Record<string, unknown> & { message?: string; error?: string }
    throw new ApiError(
      body.message ?? messageForStatus(response.status),
      response.status,
      body.error ?? null,
      body,
    )
  }

  return payload as T
}

export const post = <T>(url: string, body?: unknown) => send<T>(url, 'POST', body)
export const patch = <T>(url: string, body?: unknown) => send<T>(url, 'PATCH', body)
export const del = <T>(url: string, body?: unknown) => send<T>(url, 'DELETE', body)

/**
 * Only reached when a route answers without a `message`. Routes are expected to carry
 * their own wording -- this exists so an unhandled status never shows the member a
 * blank alert, not as the place to write copy.
 */
const messageForStatus = (status: number): string => {
  if (status === 401) return 'You are signed out. Sign in and try again.'
  if (status === 403) return 'Only the commissioner can do that.'
  if (status === 404) return 'That is no longer there.'
  return 'Something went wrong.'
}
