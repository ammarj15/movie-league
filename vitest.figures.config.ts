import { defineConfig } from 'vitest/config'

// The figure regeneration is deliberately NOT a project in vitest.config.ts: it measures
// penalties and floors the league does not use, which exist to justify the choice rather
// than to describe the system, and which would add ~40s to every `pnpm verify`. What
// verify pins is the shipped config. Run this one by hand with `pnpm figures`.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'figures',
          root: './packages/core',
          environment: 'node',
          include: ['src/**/*.figures.ts'],
          testTimeout: 600_000,
          hookTimeout: 600_000,
        },
      },
    ],
  },
})
