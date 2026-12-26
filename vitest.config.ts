import { defineConfig } from 'vitest/config'

// Projects are added as packages gain tests, rather than carrying empty suites that
// need `passWithNoTests` to stay green. `apps/web` joins later in M1.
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
