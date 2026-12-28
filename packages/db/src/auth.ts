/**
 * The one table we read from Supabase's `auth` schema, and never write.
 *
 * Email addresses live in `auth.users` and nowhere else. SPEC.md § Data model gives
 * `profiles` a display name and no address, and DECISIONS.md § "Profiles are created by
 * our API, not by a trigger on `auth.users`" states the line this file stays on: `auth`
 * is a schema Supabase owns, which "we read and never write", and keeping it that way
 * is what lets Drizzle own the whole migration story.
 *
 * **Deliberately not in `schema.ts`.** `drizzle.config.ts` points drizzle-kit at that
 * file alone, so a table declared here can never turn into DDL against a schema we do
 * not own -- which, on a Supabase project, is DDL that would either fail or quietly
 * damage authentication. The cost is that `createTestDb` has to supply a stand-in,
 * which it does, and which is the honest shape of the dependency: in production this
 * table is somebody else's.
 *
 * The alternative was copying the address onto `profiles` at sign-in. It is one more
 * place for a fact to go stale -- a member who changes their address in Supabase would
 * keep getting league mail at the old one -- for a join we make once per tick.
 */

import { pgSchema, text, uuid } from 'drizzle-orm/pg-core'

const auth = pgSchema('auth')

/**
 * Supabase's user table, declared with only the two columns we read.
 *
 * `email` is nullable because Supabase allows phone-only accounts. This app signs in
 * by emailed code, so in practice it is always there -- but a null here must skip a
 * recipient rather than throw, which is what `listEmailAddresses` does.
 */
export const authUsers = auth.table('users', {
  id: uuid('id').primaryKey(),
  email: text('email'),
})
