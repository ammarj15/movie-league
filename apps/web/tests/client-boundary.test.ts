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

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const webDir = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(webDir, 'app')
const libDir = join(webDir, 'lib')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.tsx?$/u.test(entry) ? [path] : []
  })
}

const read = (path: string) => readFileSync(path, 'utf8')

/** The file this specifier names, if it is one of ours and it exists. */
function resolveLocal(specifier: string, from: string): string | null {
  const base = specifier.startsWith('@/')
    ? join(webDir, specifier.slice(2))
    : specifier.startsWith('.')
      ? join(dirname(from), specifier)
      : null
  if (base === null) return null

  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

const importPattern = /from\s+['"]([^'"]+)['"]/gu

const importsOf = (path: string): string[] =>
  [...read(path).matchAll(importPattern)].map((match) => match[1] ?? '')

/**
 * Every module that ships to the browser: the ones carrying `'use client'`, and
 * everything they import.
 *
 * The transitive part is the point. A client component importing one innocent helper
 * that imports `@/lib/env` publishes the environment just as surely as importing it
 * directly -- and an earlier version of this file claimed to follow imports while only
 * matching each file's own directive. That claim was a comment that lied, which is a
 * mistake DECISIONS.md already has an entry for.
 */
function clientModules(roots: readonly string[]): string[] {
  const reached = new Set<string>(roots)
  const queue = [...roots]

  while (queue.length > 0) {
    const path = queue.pop()
    if (path === undefined) continue
    for (const specifier of importsOf(path)) {
      const resolved = resolveLocal(specifier, path)
      if (resolved !== null && !reached.has(resolved)) {
        reached.add(resolved)
        queue.push(resolved)
      }
    }
  }

  return [...reached]
}

const declaresClient = (source: string) => /^\s*['"]use client['"]/mu.test(source)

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
  const clientFiles = clientModules(files.filter((path) => declaresClient(read(path))))

  it('finds the client components, so an empty sweep cannot pass', () => {
    expect(clientFiles.length).toBeGreaterThan(5)
  })

  it('follows imports, so a helper in the middle cannot hide one', () => {
    // Every client component reaches `lib/client/api.ts`, which declares no directive
    // of its own. If the sweep stopped at the directive it would not be in this list,
    // and a server-only import added to it would go unnoticed.
    expect(clientFiles.some((path) => path.endsWith('lib/client/api.ts'))).toBe(true)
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

  it('reads the revealing queries in exactly one place each', () => {
    // Not a client-boundary rule, but the same shape of rule and the same walker.
    //
    // `listRoundSubmitters` and `listRoundWatches` are the only two queries in the
    // app that put a member's NAME beside a film, and SPEC.md § Visibility rules 2
    // and 3 say neither may be answered before a round finalises. `buildLineup` asks
    // `submittersAreVisible` first; nothing else may ask at all. Both are exported
    // from `@movie-league/db`, and DECISIONS.md § "Pages read through the query
    // layer" lets a Server Component call that package directly -- so one future page
    // importing either is an unredacted reveal, with no type error and no test
    // failure. This is what makes the comment on those functions enforceable.
    //
    // `listSubmissionOwners` joined them in M7. It is the film-to-member mapping with
    // nothing else attached -- the most concentrated form of rule 2's secret in the
    // codebase -- and `validateBallot` is the only thing that needs it, to answer "is
    // this your own film" with a refusal code.
    const onlyIn: Record<string, string> = {
      listRoundSubmitters: 'lib/api/watching.ts',
      listRoundWatches: 'lib/api/watching.ts',
      listSubmissionOwners: 'lib/api/voting.ts',
    }

    for (const [query, module] of Object.entries(onlyIn)) {
      const readers = files
        .filter((path) => new RegExp(`\\b${query}\\b`, 'u').test(read(path)))
        .map((path) => path.replace(/^.*\/apps\/web\//u, ''))

      expect(readers, `${query} must be reached only through ${module}`).toEqual([module])
    }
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
