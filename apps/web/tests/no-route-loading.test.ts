/**
 * No `loading.tsx` anywhere under `app/`.
 *
 * M11 added four of them and lost a security property doing it. A loading file wraps its
 * own segment **and every route beneath it** in a Suspense boundary, which makes those
 * responses stream — and a streamed response has already sent its status line by the time
 * `notFound()` runs. One file at `app/leagues/loading.tsx` turned every "a league you are
 * not in" from the 404 that SPEC.md § Visibility rule 1 requires into a 200 with our 404
 * page inside it. The page looked right. Only the status was wrong.
 *
 * `non-member.spec.ts` catches it, and that is the test that found it. But Playwright is
 * a separate command and a separate CI job: it needs browser binaries, a production build
 * and a real Postgres, and it runs after `pnpm verify` rather than inside it. So a file
 * that undoes rule 1 could be committed, reviewed and merged on a green `verify`.
 *
 * This is the cheap half of that pair, in the gate that runs on every commit. It walks the
 * source the way `client-boundary.test.ts` does, rather than naming the four routes that
 * exist today, so a route added next milestone is covered without anybody remembering.
 *
 * **If this test is failing, the fix is not to delete it.** Put the skeleton in a
 * `<Suspense>` inside the page, after the membership check — see `app/leagues/[id]/page.tsx`
 * and DECISIONS.md § "The app has no `loading.tsx`".
 */

import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const webDir = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(webDir, 'app')

function loadingFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return loadingFiles(path)
    // `loading.js` and `loading.jsx` are the same file to Next, and this repo is
    // TypeScript — but the convention is the framework's, not ours, so match all four.
    return /^loading\.(tsx?|jsx?)$/u.test(entry) ? [relative(webDir, path)] : []
  })
}

it('has no route-level loading file, because one of them would stream a 404 into a 200', () => {
  expect(loadingFiles(appDir)).toEqual([])
})
