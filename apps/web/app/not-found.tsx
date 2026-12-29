import Link from 'next/link'
import { PageShell } from '@/app/shell'

/**
 * Every `notFound()` in the app, and every URL that was never a page.
 *
 * **One wording for all of them, and that is the point.** The app calls `notFound()` for
 * a league you are not in, a round in a league you are not in, and a uuid nobody has
 * ever issued -- SPEC.md § Visibility rule 1, which is why those are a 404 and not a
 * 403. A page that distinguished "no such league" from "not your league" would hand
 * back exactly the fact the 404 exists to withhold, so this says neither.
 *
 * It is also why there is no "go back and try again" here. There is nothing to retry:
 * the answer will not change on a second request.
 */
export default function NotFound() {
  return (
    <PageShell width="narrow" centred>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Nothing here</h1>
        <p className="mt-2 text-sm opacity-70">
          This page does not exist, or it belongs to a league you are not in. If someone sent you a
          link to their league, ask them for the invite code instead — a league page only opens for
          its own members.
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <Link
          href="/leagues"
          className="border-ink/20 flex min-h-12 items-center justify-center rounded-lg border px-4 text-base font-medium"
        >
          Your leagues
        </Link>
        <Link href="/join" className="text-sm underline underline-offset-4 opacity-70">
          Enter an invite code
        </Link>
      </div>
    </PageShell>
  )
}
