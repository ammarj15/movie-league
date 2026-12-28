import { timingSafeEqual } from 'node:crypto'
import { cronSecret } from '@/lib/env'
import { ok, unauthorized } from '@/lib/api/respond'
import { runTick } from '@/lib/api/tick'

/**
 * The scheduler's one endpoint.
 *
 * Supabase Cron POSTs here every five minutes with a bearer token -- SETUP.md § 8, and
 * DECISIONS.md § "Supabase Cron, not Vercel Cron" for why it is not Vercel's: Hobby
 * caps cron at once a day and only promises to fire somewhere inside the scheduled
 * hour, which cannot drive a deadline.
 *
 * The handler is deliberately thin. Everything it does is `runTick`, and everything
 * `runTick` does is persist values that were already derivable and send mail about
 * them -- CLAUDE.md keeps league logic out of route handlers, and this is the route
 * where it would be most tempting to put some.
 *
 * **It is safe to call twice.** The second call sends nothing: a notification is
 * claimed by a unique constraint before it is sent, finalisation is a no-op on a round
 * already finalised, and the extension write is conditional on the derived deadline
 * being strictly later than the stored one.
 */

/**
 * Node, not the edge runtime.
 *
 * `node:crypto` below, and `postgres` underneath `getDb()`, are both Node APIs. The
 * other routes in this app get the Node runtime by default; naming it here is for the
 * one route whose caller is a cron job rather than a browser, and where a runtime
 * change would surface as a 500 in a log nobody is watching.
 */
export const runtime = 'nodejs'

/** Never cached, never prerendered. A tick is all side effect. */
export const dynamic = 'force-dynamic'

/**
 * Longer than the platform default, because this route's work is a loop.
 *
 * Sends are sequential with a five-second timeout each, so a slow Resend and a league
 * of five owed two kinds can exceed Vercel's ten-second default and be killed
 * mid-loop. Nothing is corrupted when that happens -- unclaimed notifications are
 * simply due again on the next tick -- but a message in flight at the kill keeps its
 * claim and is lost, and silently. Sixty seconds is the Hobby plan's ceiling.
 */
export const maxDuration = 60

/**
 * Constant-time comparison of the bearer token.
 *
 * `===` on a secret leaks its prefix through timing, which is a real attack against an
 * endpoint anybody may call as often as they like. `timingSafeEqual` throws on a length
 * mismatch, so the lengths are compared first -- and the length of a 32-byte hex secret
 * is not the part worth hiding.
 */
function presented(header: string | null, secret: string): boolean {
  const offered = header?.startsWith('Bearer ') === true ? header.slice('Bearer '.length) : ''
  const a = Buffer.from(offered)
  const b = Buffer.from(secret)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function POST(request: Request): Promise<Response> {
  // 401 rather than 404. SPEC.md § Visibility rule 1 hides a *league* from people who
  // are not in it; this route names no league and leaks nothing by existing -- it is
  // in SPEC's own API outline. Pretending it is absent would only make a misconfigured
  // cron job look like a routing bug.
  if (!presented(request.headers.get('authorization'), cronSecret())) {
    return unauthorized()
  }

  // The report is counts and league ids: nothing a member wrote, and nothing that
  // names a film, a ballot or a submitter. It is read in the cron job's run history,
  // which is the only place a scheduler failure would otherwise be invisible.
  return ok(await runTick())
}
