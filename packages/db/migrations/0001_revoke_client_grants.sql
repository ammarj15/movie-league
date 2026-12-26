-- Take away the table privileges Supabase grants `anon` and `authenticated` by default.
--
-- CLAUDE.md: "The browser cannot reach the database." RLS with no policies already makes
-- that true, but on a fresh Supabase project both client roles hold SELECT, INSERT,
-- UPDATE, DELETE *and TRUNCATE* on every table in `public`. RLS is then the only thing
-- standing between a published anon key and the data -- so a single future table that
-- ships without ENABLE ROW LEVEL SECURITY is not merely world-readable through PostgREST,
-- it is world-truncatable.
--
-- Revoking makes the two protections independent: a table would have to lose RLS *and* be
-- re-granted before anything leaked. Nothing we run needs these grants, because all access
-- is server-side as the table owner and the browser never talks to PostgREST.
--
-- Guarded on the roles existing, because they are created by Supabase and not by Postgres.
-- The test database is PGlite -- plain Postgres, no Supabase -- where an unguarded REVOKE
-- fails with `role "anon" does not exist` and takes every database test down with it.
--
-- Written as a custom migration rather than generated: drizzle-kit models tables, not
-- privileges, so this would be silently dropped from any regenerated schema.

DO $$
DECLARE
  client_role text;
BEGIN
  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = client_role) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', client_role);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', client_role);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', client_role);

      -- The revokes above only cover tables that exist now. Default privileges are what
      -- hand the same grants to every table created later, so they go too -- otherwise
      -- M4's `rounds` and `votes` arrive with the grants back on.
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', client_role);
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', client_role);
      EXECUTE format(
        'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', client_role);
    END IF;
  END LOOP;
END $$;
