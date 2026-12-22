-- Branch duplication fix: Siyaya Fit merge + systemic prevention.
--
-- Live incident, Dec 2026: Siyaya Fit (workshop mode, 2 physical branches)
-- had FOUR branch rows -- 'Mashwede Main Branch ', 'Geneva Branch' (empty),
-- 'C A Branch' (empty) and ' Geneva' (note leading space, the REAL Geneva:
-- 194 orders / 198 job cards). Staff homed on the empty duplicates could
-- switch into either "Geneva" from the branch switcher, so data landed in
-- two buckets that looked identical; one Geneva cashier's August sales are
-- booked under Main. The client experienced this as "branches inter-mixing".
--
-- Part 1 merges the empty 'Geneva Branch' duplicate into the real one and
-- normalizes the names. 'C A Branch' is left alone pending a business
-- decision -- it has zero operational data but deleting a branch is the
-- owner's call, not ours.
--
-- Part 2 makes the duplicate impossible everywhere: names are trimmed on
-- write and a per-tenant unique index on the normalized name means a second
-- 'geneva branch' can never be created again.

-- ─── Part 1: merge B2 'Geneva Branch' → B4 ' Geneva' for Siyaya Fit ───

DO $$
DECLARE
  src UUID := 'f0614cd2-74a5-48a3-864d-9add708f8dc6';  -- 'Geneva Branch' (empty dup)
  dst UUID := '129e5b91-e894-4ffc-8f5f-64b29338b6ee';  -- ' Geneva' (real operations)
  col RECORD;
BEGIN
  -- Both rows must still be the expected tenant's branches, or the whole
  -- migration is being applied somewhere unexpected -- refuse to guess.
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = src AND tenant_id = '613c0aad-141d-4aad-aa72-510c64987452')
     OR NOT EXISTS (SELECT 1 FROM public.branches WHERE id = dst AND tenant_id = '613c0aad-141d-4aad-aa72-510c64987452') THEN
    RAISE NOTICE 'Siyaya Fit branch rows not as expected -- skipping merge';
    RETURN;
  END IF;

  -- Grant collisions first: a user/product already granted on the target
  -- keeps one row, the duplicate's row is redundant.
  DELETE FROM public.user_branches ub
  WHERE ub.branch_id = src
    AND EXISTS (SELECT 1 FROM public.user_branches x WHERE x.user_id = ub.user_id AND x.branch_id = dst);
  DELETE FROM public.product_branches pb
  WHERE pb.branch_id = src
    AND EXISTS (SELECT 1 FROM public.product_branches x WHERE x.product_id = pb.product_id AND x.branch_id = dst);

  -- Every table with a branch reference re-points to the surviving branch.
  -- UUIDs are globally unique, so no tenant scoping is needed on these
  -- updates -- the source id can only exist inside this tenant's data.
  FOR col IN
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public'
      AND c.column_name IN ('branch_id', 'from_branch_id', 'to_branch_id', 'home_branch_id')
      AND c.table_name <> 'branches'
  LOOP
    EXECUTE format('UPDATE public.%I SET %I = $1 WHERE %I = $2', col.table_name, col.column_name, col.column_name)
    USING dst, src;
  END LOOP;

  -- The duplicate row itself goes; nothing references it any more.
  DELETE FROM public.branches WHERE id = src;

  -- The survivor takes the duplicate's cleaner name.
  UPDATE public.branches SET name = 'Geneva Branch' WHERE id = dst;
END $$;

-- ─── Part 2: systemic prevention ───

-- Normalize what's already there (trailing spaces like 'Mashwede Main Branch ').
UPDATE public.branches SET name = trim(name) WHERE name <> trim(name);

-- Names are always stored trimmed -- a leading/trailing space is how the
-- duplicate slipped past every human eye in the first place.
CREATE OR REPLACE FUNCTION public.branch_trim_name()
RETURNS trigger
LANGUAGE plpgsql
AS $trg$
BEGIN
  NEW.name := trim(NEW.name);
  IF NEW.name = '' THEN
    RAISE EXCEPTION 'Branch name cannot be empty';
  END IF;
  RETURN NEW;
END;
$trg$;

REVOKE EXECUTE ON FUNCTION public.branch_trim_name() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS branches_trim_name ON public.branches;
CREATE TRIGGER branches_trim_name
  BEFORE INSERT OR UPDATE OF name ON public.branches
  FOR EACH ROW EXECUTE FUNCTION public.branch_trim_name();

-- One branch of a given name per tenant, case-insensitive. Siyaya Fit was
-- the only tenant with duplicates (verified before this migration) and the
-- merge above cleared them, so this index builds clean.
CREATE UNIQUE INDEX IF NOT EXISTS branches_unique_name_per_tenant
  ON public.branches (tenant_id, lower(trim(name)));
