import { defineConfig } from 'drizzle-kit'

/**
 * Generation only. Applying migrations is `src/migrate.ts` (`pnpm db:migrate`), which
 * reads MIGRATION_DATABASE_URL and names it when it is missing -- `dbCredentials` here
 * would accept an empty string and fail with an opaque connection error instead.
 *
 * No `casing` option on purpose: schema.ts names every column explicitly. Setting a
 * convention here and forgetting it in the runtime `drizzle()` call generates correct DDL
 * and then queries a camelCase column that the DDL never created.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  strict: true,
  verbose: true,
})
