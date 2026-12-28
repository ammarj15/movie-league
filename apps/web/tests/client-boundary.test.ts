/**
 * Nothing a browser downloads may reach a secret.
 *
 * SPEC.md § Visibility rules 6 and 7: the TMDB key is server-side only, the
 * service-role key never leaves the server, and the browser cannot reach the database.
 * `scripts/check-client-bundle.mjs` proves that against a real build and runs in CI;
 * this proves it against the source, which is where the mistake is actually made --
 * adding one import to a `'use client'` file is all it takes, and finding out at build
 * time is finding out late.
 *
 * It walks the source rather than naming files, so a component added next milestone is
 * covered without anybody remembering to add it here.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const appDir = fileURLToPath(new URL('../app', import.meta.url))
const libDir = fileURLToPath(new URL('../lib', import.meta.url))

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.tsx?$/u.test(entry) ? [path] : []
  })
}

const read = (path: string) => readFileSync(path, 'utf8')

/** A module that ships to the browser: it, or something it imports, says 'use client'. */
const isClientModule = (source: string) => /^\s*['"]use client['"]/mu.test(source)

/**
 * Modules a client component must never import, and what each one would hand over.
 *
 * `lib/client/api.ts` is the sanctioned way across the boundary: it speaks to our own
 * routes over fetch and holds nothing.
 */
const forbidden: readonly { specifier: string; because: string }[] = [
  { specifier: '@/lib/tmdb', because: 'it reads the TMDB token' },
  { specifier: '@/lib/env', because: 'it reads every secret the app has' },
  { specifier: '@/lib/db', because: 'it holds the database connection' },
  { specifier: '@/lib/auth', because: 'it resolves a session server-side' },
  { specifier: '@movie-league/db', because: 'it is the database layer' },
  { specifier: 'drizzle-orm', because: 'it is a database driver' },
]

describe('the client boundary', () => {
  const files = [...sourceFiles(appDir), ...sourceFiles(libDir)]
  const clientFiles = files.filter((path) => isClientModule(read(path)))

  it('finds the client components, so an empty sweep cannot pass', () => {
    expect(clientFiles.length).toBeGreaterThan(5)
  })

  it('keeps every server-only module out of every client component', () => {
    const offences = clientFiles.flatMap((path) => {
      const source = read(path)
      return forbidden
        .filter((entry) => source.includes(`from '${entry.specifier}'`))
        .map((entry) => `${path} imports ${entry.specifier}, and ${entry.because}`)
    })

    expect(offences).toEqual([])
  })

  it('reads the TMDB token in exactly one place', () => {
    // One place for it to leak from, and one place to look when it does.
    const readers = files.filter((path) => read(path).includes('TMDB_READ_ACCESS_TOKEN'))

    expect(readers.map((path) => path.replace(/^.*\/apps\/web\//u, ''))).toEqual(['lib/env.ts'])
  })

  it('never puts a secret behind a NEXT_PUBLIC_ name', () => {
    // NEXT_PUBLIC_ is the one prefix Next inlines into the bundle, so a secret given
    // one is published by definition, whatever else the code does.
    const secrets = ['TMDB_READ_ACCESS_TOKEN', 'SUPABASE_SECRET_KEY', 'DATABASE_URL', 'CRON_SECRET']

    for (const path of files) {
      for (const secret of secrets) {
        expect(read(path), `${path} must not publish ${secret}`).not.toContain(
          `NEXT_PUBLIC_${secret}`,
        )
      }
    }
  })
})
