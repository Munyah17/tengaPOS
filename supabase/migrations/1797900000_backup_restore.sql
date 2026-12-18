-- Backups & Recovery: restore support.
--
-- The backup-export edge function's 'restore' action takes a fresh
-- safety snapshot of the tenant's data BEFORE overwriting anything, so
-- a mistaken restore is itself reversible. That snapshot needs its own
-- kind value -- extend the CHECK.

ALTER TABLE public.backup_snapshots
  DROP CONSTRAINT IF EXISTS backup_snapshots_kind_check;

ALTER TABLE public.backup_snapshots
  ADD CONSTRAINT backup_snapshots_kind_check
  CHECK (kind IN ('scheduled', 'manual', 'pre_restore'));
