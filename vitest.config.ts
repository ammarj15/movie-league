import { defineConfig } from 'vitest/config'

// Projects are added as packages gain tests, rather than carrying empty suites that
// need `passWithNoTests` to stay green. `packages/db` and `apps/web` join at M1.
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
    ],
  },
})
