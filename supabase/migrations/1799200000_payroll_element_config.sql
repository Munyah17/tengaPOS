-- Per-element payroll parameters (the 'configurable' half of the
-- elements panel): allowance types, overtime multiplier, per-diem rate,
-- advance/EWA caps, pension rate. Lives next to the feature toggles in
-- the same tenant-scoped row.
ALTER TABLE public.payroll_settings
  ADD COLUMN IF NOT EXISTS config JSONB NOT NULL DEFAULT '{}'::jsonb;
