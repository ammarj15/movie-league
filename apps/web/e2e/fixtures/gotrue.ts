/**
 * Supabase's auth server, as much of it as this app actually uses.
 *
 * **No part of the app knows this exists.** The real `@supabase/ssr` client talks to
 * whatever `NEXT_PUBLIC_SUPABASE_URL` names, so pointing that at a fixture buys the
 * whole sign-in path -- the two-attempt `verifyOtp`, the cookie chunking, the session
 * refresh in `proxy.ts`, the `getUser()` call every visibility rule stands on -- with
 * zero test-only code in anything that ships. That was worth more than it cost: the
 * alternative was an env-gated bypass inside `getSessionUserId`, which is the one
 * function in the codebase that must never be able to give a second answer.
 *
 * Four endpoints, which is all the client was observed to reach for:
 *
 * - `POST /auth/v1/otp`    -- "send me a code". Answers `{}` and remembers nothing; the
 *                             code is fixed, because an inbox is not something a browser
 *                             test can read.
 * - `POST /auth/v1/verify` -- code for session.
 * - `GET  /auth/v1/user`   -- bearer token for user. This is `getUser()`.
 * - `POST /auth/v1/token`  -- refresh.
 *
 * **It refuses the wrong token type on purpose.** Real GoTrue issues a *signup* token
 * for an address it has never seen and an *email* token for one it has, and rejects each
 * in the other's place -- which is the entire reason `app/api/auth/verify/route.ts`
 * tries both. A fixture that took either would let that route hardcode the wrong one
 * forever, and the half it would break is everybody's first ever sign-in.
 */

import { createHash, createHmac } from 'node:crypto'
import type postgres from 'postgres'
import { listen, readJson, type FixtureServer, type Reply } from './http'

/**
 * The code every address signs in with.
 *
 * Six digits because SPEC.md § Sign in says six and `lib/otp.ts` accepts six to ten. A
 * constant rather than something a test reads back out of the fixture, because the test
 * has to type it into a form either way.
 */
export const signInCode = '424242'

export interface FakeGoTrue extends FixtureServer {
  /** The id this fixture will give an address, before it has ever signed in. */
  userIdFor(email: string): string
}

export async function startGoTrue(
  sql: ReturnType<typeof postgres>,
  port: number,
): Promise<FakeGoTrue> {
  /** Addresses that have signed in at least once -- i.e. that GoTrue would now know. */
  const known = new Set<string>()

  const server = await listen(async (request, url, reply) => {
    if (url.pathname === '/auth/v1/otp') return reply(200, {})
    if (url.pathname === '/auth/v1/verify') return verify(await readJson(request), reply)

    if (url.pathname === '/auth/v1/user') {
      const email = emailFromAccessToken(request.headers.authorization)
      return email
        ? reply(200, userFor(email))
        : reply(401, { code: 401, msg: 'invalid claim', message: 'invalid claim' })
    }

    if (url.pathname === '/auth/v1/token') {
      const email = emailFromRefreshToken((await readJson(request)).refresh_token)
      return email
        ? reply(200, sessionFor(email))
        : reply(400, {
            code: 400,
            error_code: 'refresh_token_not_found',
            msg: 'Invalid Refresh Token',
            message: 'Invalid Refresh Token',
          })
    }
  }, port)

  async function verify(body: Record<string, unknown>, reply: Reply) {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!email) return refuse(reply, 'email is required')
    if (body.token !== signInCode) return refuse(reply, 'Token has expired or is invalid')

    // The whole reason this fixture is not a rubber stamp. See the header comment.
    const firstTime = !known.has(email)
    if (firstTime !== (body.type === 'signup')) {
      return refuse(reply, `a ${String(body.type)} token is not valid for this address`)
    }

    if (firstTime) {
      known.add(email)
      // What Supabase would have done. `profiles` carries no address -- the tick joins
      // to `auth.users` for it -- so a row left unwritten here is a league whose mail
      // silently never sends, which is a baffling way for a test to fail.
      await sql`insert into auth.users (id, email) values (${userIdFor(email)}, ${email})`
    }

    reply(200, sessionFor(email))
  }

  return { ...server, userIdFor }
}

/** GoTrue's shape for a bad code, which supabase-js turns into an `AuthApiError`. */
const refuse = (reply: Reply, message: string) =>
  reply(400, { code: 400, error_code: 'otp_expired', msg: message, message })

/**
 * The same address always gets the same id, within a run and between runs.
 *
 * Derived rather than random so a failing test can be read: `alice@...` is one
 * particular uuid in the database, in a log line and in an assertion. The version and
 * variant nibbles are set because `packages/core`'s `isUuid` checks them -- Postgres
 * would store a malformed one happily, and the API would then reject it as a bad id for
 * reasons having nothing to do with the test.
 */
function userIdFor(email: string): string {
  const digest = createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
  const variant = ((parseInt(digest.slice(16, 17), 16) & 0x3) | 0x8).toString(16)

  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `4${digest.slice(13, 16)}`,
    `${variant}${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join('-')
}

/**
 * An hour, in seconds.
 *
 * Long enough that `proxy.ts` never refreshes mid-test, short enough that the refresh
 * endpoint is not dead code if it ever does. Measured against the **real** clock, not
 * the one in `E2E_CLOCK_FILE`: supabase-js reads `Date.now()`, so a season test that
 * jumps the league three months forward must not thereby expire its own session. The
 * two clocks staying separate is what makes that true.
 */
const sessionSeconds = 3600

const sessionFor = (email: string) => {
  const issued = Math.floor(Date.now() / 1000)
  return {
    access_token: accessToken(email, issued),
    token_type: 'bearer',
    expires_in: sessionSeconds,
    expires_at: issued + sessionSeconds,
    refresh_token: `refresh.${Buffer.from(email).toString('base64url')}`,
    user: userFor(email),
  }
}

const userFor = (email: string) => ({
  id: userIdFor(email),
  aud: 'authenticated',
  role: 'authenticated',
  email,
  email_confirmed_at: new Date(0).toISOString(),
  created_at: new Date(0).toISOString(),
  updated_at: new Date(0).toISOString(),
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  identities: [],
})

/**
 * A real JWT, signed with a throwaway secret.
 *
 * Nothing verifies the signature: this fixture is the only thing that ever reads the
 * token back, and it reads the payload. It is a JWT rather than an opaque string
 * because supabase-js is entitled to decode a token it is holding, and a client that
 * quietly discarded an unparseable session would sign every test out in a way that
 * looked like a bug in the app.
 */
function accessToken(email: string, issued: number): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({
    sub: userIdFor(email),
    email,
    aud: 'authenticated',
    role: 'authenticated',
    iss: 'movie-league-e2e',
    iat: issued,
    exp: issued + sessionSeconds,
  })}`

  return `${body}.${createHmac('sha256', 'movie-league-e2e').update(body).digest('base64url')}`
}

const emailFromAccessToken = (header: string | undefined): string | null => {
  const payload = header?.startsWith('Bearer ') ? header.slice(7).split('.')[1] : undefined
  if (!payload) return null

  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      email?: unknown
      exp?: unknown
    }
    if (typeof claims.exp === 'number' && claims.exp * 1000 < Date.now()) return null
    return typeof claims.email === 'string' ? claims.email : null
  } catch {
    return null
  }
}

const emailFromRefreshToken = (token: unknown): string | null => {
  if (typeof token !== 'string' || !token.startsWith('refresh.')) return null
  const email = Buffer.from(token.slice('refresh.'.length), 'base64url').toString('utf8')
  return email.includes('@') ? email : null
}
