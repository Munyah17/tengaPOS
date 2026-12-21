-- Accounting & ERP expansion:
--
-- 1. Asset register: fixed_assets grows from 'fixed'/'moving' to also carry
--    'immovable' (property), 'vehicle' (fleet) and 'productive' classes, with
--    per-class detail columns (reg/make/model/year/mileage for vehicles,
--    title_deed/stand number for property).
-- 2. Expenses gain cost_type ('overhead' | 'variable') so the P&L can split
--    fixed overheads from costs that move with turnover.
-- 3. other_liabilities grows real liability fields (type, creditor,
--    principal, interest, dates, status) for the Liabilities page; 'amount'
--    remains the current outstanding balance the Balance Sheet sums.
-- 4. demand_letters: litigation support — Letters of Demand register.

-- 1 ────────────────────────────────────────────────────────────────────────
ALTER TABLE public.fixed_assets DROP CONSTRAINT IF EXISTS fixed_assets_asset_type_check;
ALTER TABLE public.fixed_assets ADD CONSTRAINT fixed_assets_asset_type_check
  CHECK (asset_type IN ('fixed', 'moving', 'immovable', 'vehicle', 'productive'));
ALTER TABLE public.fixed_assets
  ADD COLUMN IF NOT EXISTS reg_number    TEXT,
  ADD COLUMN IF NOT EXISTS make          TEXT,
  ADD COLUMN IF NOT EXISTS model         TEXT,
  ADD COLUMN IF NOT EXISTS year          INT,
  ADD COLUMN IF NOT EXISTS mileage       NUMERIC,
  ADD COLUMN IF NOT EXISTS title_deed_no TEXT,
  ADD COLUMN IF NOT EXISTS stand_number  TEXT;

-- 2 ────────────────────────────────────────────────────────────────────────
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS cost_type TEXT NOT NULL DEFAULT 'overhead'
    CHECK (cost_type IN ('overhead', 'variable'));

-- 3 ────────────────────────────────────────────────────────────────────────
ALTER TABLE public.other_liabilities
  ADD COLUMN IF NOT EXISTS liability_type TEXT NOT NULL DEFAULT 'loan',
  ADD COLUMN IF NOT EXISTS creditor_name  TEXT,
  ADD COLUMN IF NOT EXISTS principal      NUMERIC,
  ADD COLUMN IF NOT EXISTS interest_rate  NUMERIC,
  ADD COLUMN IF NOT EXISTS start_date     DATE,
  ADD COLUMN IF NOT EXISTS due_date       DATE,
  ADD COLUMN IF NOT EXISTS status         TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'settled', 'defaulted')),
  ADD COLUMN IF NOT EXISTS notes          TEXT;

-- 4 ────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.demand_letters (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id      UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  letter_no      TEXT NOT NULL,
  debtor_name    TEXT NOT NULL,
  debtor_address TEXT,
  amount         NUMERIC NOT NULL CHECK (amount >= 0),
  particulars    TEXT NOT NULL,
  issue_date     DATE NOT NULL DEFAULT CURRENT_DATE,
  deadline_days  INT NOT NULL DEFAULT 14 CHECK (deadline_days > 0),
  status         TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'responded', 'settled', 'escalated')),
  order_id       UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  document_id    UUID REFERENCES public.documents(id) ON DELETE SET NULL,
  notes          TEXT,
  created_by     UUID REFERENCES public.users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, letter_no)
);
CREATE INDEX IF NOT EXISTS idx_demand_letters_tenant ON public.demand_letters(tenant_id, issue_date DESC);

ALTER TABLE public.demand_letters ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "demand_letters_tenant_access" ON public.demand_letters;
CREATE POLICY "demand_letters_tenant_access"
  ON public.demand_letters FOR ALL
  USING (tenant_id = public.get_user_tenant_id() AND public.get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']))
  WITH CHECK (tenant_id = public.get_user_tenant_id() AND public.get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']));
