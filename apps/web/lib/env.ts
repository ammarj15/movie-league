/**
 * Environment variables, read once and named in one place.
 *
 * Read lazily rather than at module load: a route module gets imported by the test
 * suite and by `next build`, neither of which has the real values, and a top-level throw
 * would fail the build rather than the request.
 */

function required(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`${name} is not set. See SETUP.md for where its value comes from.`)
  }
  return value
}

/** The runtime connection: Supabase's TRANSACTION pooler, port 6543. See SETUP.md § 3. */
export const databaseUrl = () => required('DATABASE_URL')

export const supabaseUrl = () => required('NEXT_PUBLIC_SUPABASE_URL')

/**
 * Browser-safe by design -- it is the key the client bundle carries, and it can read
 * nothing, because every table has RLS on with no policies. The secret key is not read
 * anywhere in M1 and must never appear in a NEXT_PUBLIC_ variable.
 */
export const supabasePublishableKey = () => required('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')
