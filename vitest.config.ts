import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Projects are added as packages gain tests, rather than carrying empty suites that
// need `passWithNoTests` to stay green.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'core',
          root: './packages/core',
          environment: 'node',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        resolve: {
          // Mirrors the `@/*` path in apps/web/tsconfig.json. Route modules import
          // their seams by alias, and the mocks in tests/support/harness.ts have to
          // name the same specifier for vitest to intercept them.
          alias: {
            '@': fileURLToPath(new URL('./apps/web', import.meta.url)),
          },
        },
        test: {
          name: 'web',
          root: './apps/web',
          // Route handlers are server code: they run in Node in production and are
          // tested in Node here. A jsdom environment would be lying about where the
          // session and the database live.
          environment: 'node',
          include: ['tests/**/*.test.ts'],
          setupFiles: ['./tests/support/setup.ts'],
          pool: 'threads',
        },
      },
      {
        test: {
          name: 'db',
          root: './packages/db',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          // Each test file gets its own PGlite instance in beforeEach. They are cheap
          // but not free, and they are WASM, so a thread per file beats a process.
          pool: 'threads',
        },
      },
    ],
  },
})
