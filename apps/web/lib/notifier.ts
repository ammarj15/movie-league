/**
 * Resend, reached only from the server. The adapter behind `@movie-league/core`'s
 * `Notifier` port.
 *
 * Over `fetch` rather than Resend's SDK, for the reason `lib/tmdb.ts` talks to TMDB the
 * same way: it is one POST with a JSON body and a bearer header, and a dependency added
 * for that is a dependency to audit, update and bundle. The key never leaves this
 * module -- nothing it returns carries it, and `tests/client-boundary.test.ts` refuses
 * to let a `'use client'` module import anything that reaches `@/lib/env`.
 *
 * This is also the seam the tick's tests replace, the same way they replace the clock
 * and the database: `getNotifier()`, never a constructed client.
 */

import type { EmailMessage, Notifier, SendOutcome } from '@movie-league/core'
import { emailFrom, resendApiKey } from '@/lib/env'

const endpoint = 'https://api.resend.com/emails'

/**
 * How long we will wait for Resend before giving up on one message.
 *
 * Shorter than the TMDB proxy's eight seconds, because the tick sends in a loop and a
 * cron job is not a member waiting on a page. A league of five owed four kinds is
 * twenty messages, and a provider going slow must not turn that into a request that
 * outlives its own schedule.
 */
const timeoutMs = 5_000

/**
 * One message.
 *
 * The three outcomes map straight onto what a retry would mean -- see `SendOutcome`.
 * **5xx and a dead socket release the claim; 4xx keeps it.** A 4xx is Resend saying
 * the address or the payload is wrong, which it will say again in five minutes and
 * every five minutes after that.
 *
 * Nothing about the failure is thrown. The tick sends on behalf of a whole league, and
 * one member with a bad address must not cost the other four their mail.
 *
 * **The reason is logged, and only logged.** The first live run of this adapter came
 * back `rejected` and said nothing more, and finding out why -- `EMAIL_FROM` was on an
 * unverifiable domain -- took a hand-written `curl`. An operator reading `failed: 1` in
 * a cron job's history has to be able to tell a bad address from a misconfigured
 * sender. It goes to the server log rather than into the response, because Resend's
 * body is somebody else's text and the response is read over HTTP.
 */
async function sendWithResend(message: EmailMessage): Promise<SendOutcome> {
  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${resendApiKey()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: emailFrom(),
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    // Never reached, timed out, or aborted: Resend did not take the message.
    console.error('resend: unreachable', error instanceof Error ? error.message : error)
    return 'unavailable'
  }

  if (response.ok) return 'sent'

  // Read with a fallback: a gateway in front of Resend can answer with no body at all,
  // and a logger that threw would turn a failed send into a failed tick.
  const detail = await response.text().catch(() => '')
  console.error(`resend: ${response.status} ${detail.slice(0, 500)}`)

  return response.status >= 500 ? 'unavailable' : 'rejected'
}

const resendNotifier: Notifier = { send: sendWithResend }

/**
 * The notifier a route resolves, the way it resolves `getDb()` and `getClock()`.
 *
 * Module-level rather than per-request: there is nothing to construct, and a function
 * is what keeps the environment unread until something actually sends.
 */
export function getNotifier(): Notifier {
  return resendNotifier
}
