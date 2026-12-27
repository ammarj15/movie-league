-- Enforce `leagues.max_members` in the database, not in the route that happens to check.
--
-- SPEC.md caps a league at 5 and PLAN.md M3 requires joins above the cap to be rejected.
-- A route that counts members and then inserts cannot deliver that: two people redeeming
-- the last seat both read "4 of 5" and both insert, and the league ends up with 6. The
-- count and the insert have to be one serialised operation, which means a lock, which
-- means the database.
--
-- `FOR UPDATE` on the league row is what serialises them. The second transaction blocks
-- there until the first commits, then counts a roster that already includes the first
-- member and raises. Every caller locks the same single row in the same order, so there
-- is no deadlock to arrange.
--
-- AFTER rather than BEFORE, so the row being judged is already in the count -- the
-- condition is then plainly "more than max_members active members exist", with no
-- off-by-one to reason about. The return value of an AFTER row trigger is ignored.
--
-- UPDATE OF status matters as much as INSERT: a departed member rejoining is reactivated
-- with an UPDATE, so a trigger on INSERT alone would let anyone who had once left walk
-- past a full league.
--
-- Written by hand rather than generated: drizzle-kit models tables, not triggers, so a
-- regenerated schema would silently drop this. Same note as 0001.

CREATE OR REPLACE FUNCTION league_members_enforce_capacity() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cap integer;
  active_members integer;
BEGIN
  -- Departures and role changes can never breach a cap, and taking the league lock for
  -- them would serialise writes that have no reason to wait on each other.
  IF NEW.status <> 'active' THEN
    RETURN NULL;
  END IF;

  SELECT max_members INTO cap FROM leagues WHERE id = NEW.league_id FOR UPDATE;
  IF cap IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*) INTO active_members
  FROM league_members
  WHERE league_id = NEW.league_id AND status = 'active';

  IF active_members > cap THEN
    -- The constraint name leads the message because `isConstraintViolation` matches on
    -- it, exactly as it does for the unique indexes drizzle names.
    RAISE EXCEPTION 'league_members_capacity: league % is full at % of % members',
      NEW.league_id, cap, cap
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;

--> statement-breakpoint
CREATE TRIGGER league_members_capacity
AFTER INSERT OR UPDATE OF status ON league_members
FOR EACH ROW EXECUTE FUNCTION league_members_enforce_capacity();
