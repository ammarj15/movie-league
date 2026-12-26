import { defineConfig } from 'drizzle-kit'

/**
 * `drizzle-kit generate` needs only `schema` and `out`. `dbCredentials` is for
 * `drizzle-kit migrate`/`push`, which talk to the live database.
 *
 * MIGRATION_DATABASE_URL, not DATABASE_URL: migrations need a real session, and
 * DATABASE_URL points at Supabase's transaction-mode pooler, which cannot give them one.
 * See SETUP.md § 3.
 *
 * No `casing` option on purpose: schema.ts names every column explicitly. Setting a
 * convention here and forgetting it in the runtime `drizzle()` call generates correct DDL
 * and then queries a camelCase column that the DDL never created.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  dbCredentials: { url: process.env.MIGRATION_DATABASE_URL ?? '' },
  strict: true,
  verbose: true,
})
