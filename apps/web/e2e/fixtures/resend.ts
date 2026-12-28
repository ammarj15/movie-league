/**
 * Resend, as an outbox rather than a postman.
 *
 * `RESEND_API_BASE` points here, so `lib/notifier.ts` -- the real adapter, with its
 * timeout, its 4xx/5xx split and its logging -- is what builds and sends the request.
 * Nothing leaves the machine, which is the first requirement: a suite that could mail
 * a real address on a bad day is a suite nobody will run.
 *
 * **The outbox is served over HTTP, not written to a file.** Playwright runs its specs
 * in worker processes of their own, so a spec cannot reach a variable this fixture
 * holds; an endpoint it can `GET` is the shortest path between the two that does not
 * invent a file format and a locking scheme to go with it.
 *
 * `POST /outbox/refuse` makes the next sends fail, which is how a spec gets at the one
 * branch that never happens on a good day: SendOutcome's split between `rejected` (4xx,
 * the claim stays taken) and `unavailable` (5xx, the claim is released and the tick
 * retries).
 */

import { listen, readJson, type FixtureServer } from './http'

export interface SentEmail {
  readonly to: string
  readonly from: string
  readonly subject: string
  readonly text: string
  readonly html: string
}

export interface FakeResend extends FixtureServer {
  /** Everything accepted so far, oldest first. In-process; see `outboxUrl` for specs. */
  readonly sent: readonly SentEmail[]
  /** `GET` it for the outbox as JSON; `DELETE` it to empty the outbox. */
  readonly outboxUrl: string
  /** Answer the next `n` sends with this status instead of accepting them. */
  refuseNext(status: number, times: number): void
}

export async function startResend(apiKey: string, port: number): Promise<FakeResend> {
  const sent: SentEmail[] = []
  let refusals = { status: 0, remaining: 0 }

  const server = await listen(async (request, url, reply) => {
    if (url.pathname === '/outbox') {
      if (request.method === 'DELETE') {
        sent.length = 0
        refusals = { status: 0, remaining: 0 }
        return reply(200, { sent: [] })
      }
      return reply(200, { sent })
    }

    if (url.pathname === '/outbox/refuse') {
      const body = await readJson(request)
      refusals = {
        status: typeof body.status === 'number' ? body.status : 422,
        remaining: typeof body.times === 'number' ? body.times : 1,
      }
      return reply(200, refusals)
    }

    if (url.pathname !== '/emails') return

    // Resend answers 401 for a bad key, and the adapter maps that to `rejected` -- a
    // permanent failure that must not be retried. Checking it here is what stops a
    // misconfigured suite from looking like a working one.
    if (request.headers.authorization !== `Bearer ${apiKey}`) {
      return reply(401, { name: 'validation_error', message: 'API key is invalid' })
    }

    if (refusals.remaining > 0) {
      refusals = { ...refusals, remaining: refusals.remaining - 1 }
      return reply(refusals.status, {
        name: 'application_error',
        message: 'the fixture was asked to refuse this one',
      })
    }

    const body = await readJson(request)
    sent.push({
      // Resend takes `to` as a string or an array; the adapter sends an array of one.
      to: Array.isArray(body.to) ? String(body.to[0]) : String(body.to),
      from: String(body.from),
      subject: String(body.subject),
      text: String(body.text),
      html: String(body.html),
    })

    reply(200, { id: `fixture-${sent.length}` })
  }, port)

  return {
    ...server,
    sent,
    outboxUrl: `${server.url}/outbox`,
    refuseNext: (status, times) => {
      refusals = { status, remaining: times }
    },
  }
}
