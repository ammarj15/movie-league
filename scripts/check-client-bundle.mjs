#!/usr/bin/env node
/**
 * Build the web app and prove no secret is in anything a browser downloads.
 *
 * PLAN.md M5 asks for exactly this -- "a test asserting no TMDB key appears in any
 * client bundle (grep the built output)" -- and it cannot live in the vitest suite,
 * because the suite does not build. A test that skipped itself when `.next` was absent
 * would be green in CI for the one reason that matters, so this is a separate step CI
 * runs after `pnpm verify`.
 *
 * It greps for the VALUES, not for variable names. A build inlines values, so a name
 * search finds nothing either way and would pass against a bundle with the key in it.
 *
 * **Scope: `.next/static`** -- the JavaScript a browser downloads. Deliberately not
 * `.next/server`, which is server code and contains the secrets by design, so grepping
 * it would fail every run. The gap that leaves is a secret passed as a PROP from a
 * server component to a client one: that is serialised into the RSC payload at request
 * time and appears in no build artifact. `tests/client-boundary.test.ts` is what covers
 * it, by refusing to let a client module reach a secret in the first place.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const webDir = fileURLToPath(new URL('../apps/web', import.meta.url))
const staticDir = join(webDir, '.next', 'static')

/**
 * `.env.local`, as `next build` will read it.
 *
 * Reading it here too is the whole difference between this script working and quietly
 * passing. Next loads that file by itself, so a build run locally inlines the REAL
 * values -- and a check searching for its own placeholders would find nothing and
 * report success against a bundle with the key in it. That is not a hypothetical: it
 * is what the first version of this script did, and a planted leak walked straight
 * past it.
 */
function dotEnvLocal() {
  const path = join(webDir, '.env.local')
  if (!existsSync(path)) return {}

  const values = {}
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^\s*(?!#)([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line)
    if (!match) continue
    // Everything after the first `=`, minus surrounding quotes. SETUP.md warns against
    // trailing comments on a value line precisely because this is how they are read.
    const value = match[2].trim().replace(/^(['"])(.*)\1$/u, '$2')
    if (value.length > 0) values[match[1]] = value
  }
  return values
}

/**
 * Every variable that must never appear in the bundle, and a placeholder to build with
 * when it is unset. The placeholder is what gets searched for in CI, where there is no
 * `.env.local` -- an unset variable searched for as the empty string matches every file.
 */
const secrets = {
  TMDB_READ_ACCESS_TOKEN: 'tmdb-placeholder-9f3a71c2',
  SUPABASE_SECRET_KEY: 'supabase-secret-placeholder-4d81ba05',
  DATABASE_URL: 'postgresql://placeholder:6b22f9e7@example.invalid:6543/postgres',
  MIGRATION_DATABASE_URL: 'postgresql://placeholder:1c74ea30@example.invalid:5432/postgres',
  CRON_SECRET: 'cron-placeholder-77e1c4da',
  RESEND_API_KEY: 're_placeholder_2a98d3f1',
  // Not a credential, but one of the seven non-public variables SETUP.md lists, and a
  // sender address in a bundle is an address a scraper gets for free.
  EMAIL_FROM: 'placeholder-sender-5a9c31e7@example.invalid',
}

/** Things that should never be in a browser bundle whatever the environment holds. */
const neverPresent = ['api.themoviedb.org', 'api.resend.com', 'service_role', 'sb_secret_']

// `.env.local` first, because that is what the build will use. Anything already in the
// process environment wins over it, matching Next's own precedence.
const env = { ...dotEnvLocal(), ...process.env }
for (const [name, placeholder] of Object.entries(secrets)) {
  if (!env[name]) env[name] = placeholder
}
// A build needs these to exist; neither is a secret, and both are in the bundle by design.
env.NEXT_PUBLIC_SUPABASE_URL ??= 'https://placeholder.supabase.co'
env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??= 'sb_publishable_placeholder'
env.NEXT_PUBLIC_SITE_URL ??= 'http://localhost:3000'

console.log('building apps/web …')
execFileSync('npx', ['next', 'build'], { cwd: webDir, env, stdio: 'inherit' })

function filesIn(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    return statSync(path).isDirectory() ? filesIn(path) : [path]
  })
}

const files = filesIn(staticDir)
if (files.length === 0) {
  console.error(`no files under ${staticDir} -- the build produced nothing to check`)
  process.exit(1)
}

// Every NEXT_PUBLIC_ variable is inlined by design, so one of them holding a secret is
// the realistic way this goes wrong -- somebody names it NEXT_PUBLIC_TMDB_TOKEN and the
// build publishes it. Searching for the VALUES catches that whatever it was called.
const needles = [
  ...Object.entries(secrets).map(([name, placeholder]) => ({
    label: name,
    value: env[name] ?? placeholder,
  })),
  ...neverPresent.map((value) => ({ label: value, value })),
]

const found = []
for (const path of files) {
  const contents = readFileSync(path, 'utf8')
  for (const needle of needles) {
    if (needle.value && contents.includes(needle.value)) {
      found.push(`${needle.label} appears in ${path.replace(webDir, 'apps/web')}`)
    }
  }
}

if (found.length > 0) {
  console.error('\nSECRET IN THE CLIENT BUNDLE:')
  for (const line of found) console.error(`  ${line}`)
  console.error('\nTreat every value named above as leaked and rotate it.')
  process.exit(1)
}

console.log(`\nchecked ${files.length} client files for ${needles.length} secrets: none present`)
