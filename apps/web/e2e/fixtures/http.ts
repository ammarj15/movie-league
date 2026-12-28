/**
 * The bit of `node:http` every fixture server here repeats.
 *
 * Three of them stand in for somebody else's API -- Supabase, TMDB, Resend -- and all
 * three want the same four things: an ephemeral port, a JSON body in, a JSON body out,
 * and a close that resolves. Node's server is an event emitter and gives none of them
 * as promises.
 *
 * Deliberately not a framework. A dependency here would be a dependency in the lockfile
 * of an app whose whole point is that it has very few.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export interface FixtureServer {
  /** `http://127.0.0.1:<port>`, ready to hand to the web server as a base URL. */
  readonly url: string
  stop(): Promise<void>
}

export type Reply = (status: number, body: unknown) => void

export type Route = (
  request: IncomingMessage,
  url: URL,
  reply: Reply,
) => void | boolean | Promise<void | boolean>

/**
 * Start a fixture on a known port.
 *
 * **Known, not ephemeral**, which is the opposite of what it should be and is forced by
 * Next: `proxy.ts` reads `process.env.NEXT_PUBLIC_SUPABASE_URL` as a literal, so the
 * value is inlined at build time rather than read when the server runs. An ephemeral
 * port would therefore mean a full `next build` on every single run. Fixed ports let the
 * build be cached between runs, and `stack.ts` turns a port already in use into a
 * sentence that says which one and what to set instead.
 *
 * A route that answers nothing gets a 404, so a wrong path in a test shows up as a
 * refusal rather than as a request that hangs until Playwright's timeout.
 */
export async function listen(route: Route, port: number): Promise<FixtureServer> {
  const server = createServer((request, response) => {
    void dispatch(route, request, response)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })

  return {
    url: `http://127.0.0.1:${portOf(server)}`,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}

async function dispatch(route: Route, request: IncomingMessage, response: ServerResponse) {
  let answered = false
  const reply: Reply = (status, body) => {
    answered = true
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }

  const url = new URL(request.url ?? '/', 'http://127.0.0.1')

  try {
    await route(request, url, reply)
  } catch (error) {
    // A throw in a fixture is a bug in the fixture, and a 500 carrying its message is
    // far easier to read in a Playwright trace than a socket that simply closed.
    if (!answered) reply(500, { message: error instanceof Error ? error.message : String(error) })
    return
  }

  if (!answered) reply(404, { message: `no fixture route for ${request.method} ${url.pathname}` })
}

/** The request body as JSON, or `{}` for a body that is absent or not JSON. */
export async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)

  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function portOf(server: Server): number {
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('the fixture server is not listening on a TCP port')
  }
  return address.port
}
