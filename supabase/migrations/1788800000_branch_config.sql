-- Branch configuration (#4): config-driven branch management.
--
-- tenants.branch_template  the "global config" the vendor defines once;
--                          push it to every branch instead of configuring
--                          each one by hand.
-- branches.settings        per-branch overrides on top of the template.
--                          Effective config = template + overrides, so a
--                          branch only stores what's different.
--
-- Known keys (the UI drives these, the column itself is open):
--   tax_rate           number  override the tenant tax rate (%)
--   currency           text    override the tenant currency
--   receipt_footer     text    extra line printed on this branch's receipts
--   low_stock_threshold number default reorder point for branch stock
--   opens_at/closes_at text    operating hours, shown on reports/labels
--   manager_phone      text    branch contact line
--   accepts_cash       bool    till payment toggles
--   accepts_ecocash    bool
--   accepts_card       bool

ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS branch_template JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.branches.settings IS
  'Per-branch config overrides. Effective config = tenants.branch_template + this JSON; a branch only stores keys that differ.';
COMMENT ON COLUMN public.tenants.branch_template IS
  'Global branch configuration template — the vendor edits it once and pushes it to all branches.';
