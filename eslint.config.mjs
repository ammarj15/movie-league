import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'
import next from '@next/eslint-plugin-next'
import reactHooks from 'eslint-plugin-react-hooks'

/**
 * `packages/core` holds the league rules and must stay pure: no React, no Next, no
 * database, and no reading the wall clock. CLAUDE.md states these as architecture rules;
 * enforcing them in lint is what stops them rotting between here and M4, when the Clock
 * port arrives.
 */
const coreIsPure = {
  files: ['packages/core/**/*.ts'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: ['react', 'react-dom', 'react/*'],
            message: 'packages/core must not depend on React.',
          },
          { group: ['next', 'next/*'], message: 'packages/core must not depend on Next.' },
          {
            group: [
              '@movie-league/db',
              'drizzle-orm',
              'drizzle-orm/*',
              'postgres',
              'pg',
              '@supabase/*',
            ],
            message: 'packages/core must not touch the database. Pass data in as arguments.',
          },
        ],
      },
    ],
    'no-restricted-syntax': [
      'error',
      {
        selector: "NewExpression[callee.name='Date'][arguments.length=0]",
        message: 'No wall clock in packages/core. Time arrives through the Clock port.',
      },
      {
        selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
        message: 'No wall clock in packages/core. Time arrives through the Clock port.',
      },
    ],
  },
}

/**
 * eslint-config-next is deliberately NOT used: it pulls in eslint-plugin-react,
 * jsx-a11y and import, none of which support ESLint 10 yet. The two plugins that do
 * are wired up directly. See DECISIONS.md.
 */
const webApp = {
  files: ['apps/web/**/*.{ts,tsx}'],
  plugins: { '@next/next': next, 'react-hooks': reactHooks },
  rules: {
    ...next.configs['core-web-vitals'].rules,
    ...reactHooks.configs['recommended-latest'].rules,
    // A legacy Pages Router rule. It hunts for `pages/` relative to where ESLint runs,
    // which in a monorepo is the repo root, so it warns forever. We use the App Router.
    '@next/next/no-html-link-for-pages': 'off',
  },
}

/**
 * TypeScript's `noUnusedParameters` exempts a leading underscore; ESLint's rule does
 * not, unless told to. Without this the two tools disagree about the same line -- which
 * surfaces on any handler whose signature is fixed by a framework and whose first
 * argument we genuinely do not need.
 */
const underscoreMeansDeliberate = {
  rules: {
    '@typescript-eslint/no-unused-vars': [
      'error',
      {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      },
    ],
  },
}

/**
 * A `scripts/` directory runs under Node directly, not through a bundler or Next, so
 * `process`, `console`, timers and the WHATWG globals are real and available. Everything
 * else lints as a browser-or-anywhere file by default, which is why they have to be
 * named.
 *
 * Matched anywhere rather than at the root alone: `packages/db/scripts/` holds the
 * pooler check, which has to live beside the driver it imports.
 */
const nodeScripts = {
  files: ['**/scripts/**/*.mjs'],
  languageOptions: {
    globals: {
      process: 'readonly',
      console: 'readonly',
      URL: 'readonly',
      setTimeout: 'readonly',
    },
  },
}

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/dist/**',
      '**/coverage/**',
      // Per-run output from the end-to-end suite: traces, screenshots, and the JSON
      // the running stack writes down for its workers.
      'apps/web/e2e/.stack/**',
      'apps/web/e2e/.results/**',
      '**/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  webApp,
  coreIsPure,
  nodeScripts,
  underscoreMeansDeliberate,
  prettier,
)
