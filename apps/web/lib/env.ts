/**
 * Environment variables, read once and named in one place.
 *
 * Read lazily rather than at module load: a route module gets imported by the test
 * suite and by `next build`, neither of which has the real values, and a top-level throw
 * would fail the build rather than the request.
 */

function required(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`${name} is not set. See SETUP.md for where its value comes from.`)
  }
  return value
}

/**
 * A base URL for a third-party API, which this app sends a credential to.
 *
 * **HTTPS, or loopback.** The two variables that use this exist so the end-to-end suite
 * can stand a fixture in front of TMDB and Resend, and a fixture runs on 127.0.0.1. Any
 * other plaintext host is a mistake -- a typo, a copied staging value, a stray
 * `http://` -- and the cost of that mistake is a bearer token crossing a network in
 * clear. It is refused rather than used.
 *
 * This is not a defence against an attacker who can already set environment variables:
 * that attacker has `DATABASE_URL` and every secret in this file. It is a guard against
 * the misconfiguration, which is the thing that actually happens.
 */
function outboundBase(name: string, fallback: string): string {
  const value = process.env[name]
  if (!value) return fallback

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} is not a URL: ${value}`)
  }

  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error(
      `${name} must be https, or http on 127.0.0.1. This app sends a bearer token there.`,
    )
  }

  // Trailing slashes are the other classic: callers append `/emails` and `/search/movie`.
  return value.replace(/\/+$/u, '')
}

/** The runtime connection: Supabase's TRANSACTION pooler, port 6543. See SETUP.md § 3. */
export const databaseUrl = () => required('DATABASE_URL')

export const supabaseUrl = () => required('NEXT_PUBLIC_SUPABASE_URL')

/**
 * Browser-safe by design -- it is the key the client bundle carries, and it can read
 * nothing, because every table has RLS on with no policies. The secret key is not read
 * anywhere in M1 and must never appear in a NEXT_PUBLIC_ variable.
 */
export const supabasePublishableKey = () => required('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')

/**
 * TMDB's v4 read access token. Server-side only, and deliberately NOT prefixed
 * `NEXT_PUBLIC_`: SPEC.md § Visibility rule 7 makes the proxy the point -- "the API key
 * is server-side only; the browser never sees it". Read by `lib/tmdb.ts` and nothing
 * else, so there is one place for a route to accidentally leak it from.
 */
export const tmdbReadAccessToken = () => required('TMDB_READ_ACCESS_TOKEN')

/**
 * Where TMDB lives.
 *
 * Overridable, and defaulted rather than `required`, because M10 points it at a local
 * fixture server: the end-to-end suite must run with no TMDB account, no rate limit and
 * no network, and a catalogue that returns the same films every time is the only way an
 * assertion about a lineup can be written down.
 *
 * Redirecting the base URL rather than stubbing `lib/tmdb.ts` is the whole point -- the
 * real client still builds the URL, sets the bearer header and parses the payload, so
 * the code under test is the code that ships.
 *
 * It is a place the token can be sent, so it is checked: `outboundBase` takes https or
 * loopback and refuses anything else. Setting it at all needs the same access that
 * already grants every other secret here, so this is a guard against a misconfiguration
 * rather than against an attacker.
 */
export const tmdbApiBase = () => outboundBase('TMDB_API_BASE', 'https://api.themoviedb.org/3')

/**
 * The bearer token on `POST /api/internal/tick`.
 *
 * The whole of that route's authentication. It has no session -- Supabase Cron is not a
 * member of anything -- so the secret is the only thing between a stranger and a
 * request that writes deadlines and sends mail. Server-side only, and compared in
 * constant time at the route.
 */
export const cronSecret = () => required('CRON_SECRET')

/** Resend's API key. Server-side only: it can send mail as our domain. */
export const resendApiKey = () => required('RESEND_API_KEY')

/**
 * Where Resend's send endpoint lives, for the same reason as `tmdbApiBase`.
 *
 * The end-to-end suite points it at a fixture that records what was sent instead of
 * delivering it. That keeps the real adapter -- its timeout, its 4xx/5xx split, its
 * logging -- in the path, which matters more here than anywhere else: the three
 * `SendOutcome` values are the whole retry contract, and a stub returning `'sent'`
 * would test nothing about them.
 *
 * Held to the same https-or-loopback rule as `tmdbApiBase`, and for a better reason:
 * the key this sends can mail anybody as our domain.
 */
export const resendApiBase = () => outboundBase('RESEND_API_BASE', 'https://api.resend.com')

/** `Movie League <league@yourdomain.com>`. Must be a verified Resend sender. */
export const emailFrom = () => required('EMAIL_FROM')

/**
 * Where an email's links point.
 *
 * `NEXT_PUBLIC_` and therefore in the browser bundle, which is correct -- it is the
 * address of this site, which every visitor already knows. It is read here so that an
 * email built on the server and a link rendered in a page cannot disagree about it.
 */
export const siteUrl = () => required('NEXT_PUBLIC_SITE_URL')
