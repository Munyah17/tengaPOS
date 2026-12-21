-- Payroll expansion: vendor-managed pay elements.
--
-- 1) payroll_settings: per-tenant feature toggles the vendor controls --
--    which pay elements (overtime, bonuses, allowances, per diems,
--    claims, advances, earned-wage access, hourly) their payroll uses.
--    JSONB bag so new toggles don't need columns; missing key = default.
--
-- 2) staff_allowances: recurring per-employee pay elements (housing,
--    food, transport, welfare, custom). Seeded into every new run's
--    earnings lines; flip is_active to pause without deleting.
--
-- 3) payroll_advances: salary advances and earned-wage-access draws.
--    kind='ewa' rows are only creatable when the EWA feature is on
--    (enforced in the UI; the table carries both so recovery is one
--    register). amount_repaid tracks partial recovery across runs.
--
-- 4) payroll_entries.hours: structured hours for hourly-paid staff so
--    "40h × rate" isn't buried in a free-text earnings line.

-- 1 ────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payroll_settings (
  tenant_id  UUID PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  features   JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES public.users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.payroll_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payroll_settings_tenant_access" ON public.payroll_settings;
CREATE POLICY "payroll_settings_tenant_access"
  ON public.payroll_settings FOR ALL
  USING (tenant_id = public.get_user_tenant_id() AND public.get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']))
  WITH CHECK (tenant_id = public.get_user_tenant_id() AND public.get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']));

-- 2 ────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.staff_allowances (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  amount     NUMERIC NOT NULL CHECK (amount >= 0),
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_staff_allowances_user ON public.staff_allowances(user_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_staff_allowances_tenant ON public.staff_allowances(tenant_id);

ALTER TABLE public.staff_allowances ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "staff_allowances_tenant_access" ON public.staff_allowances;
CREATE POLICY "staff_allowances_tenant_access"
  ON public.staff_allowances FOR ALL
  USING (tenant_id = public.get_user_tenant_id() AND public.get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']))
  WITH CHECK (tenant_id = public.get_user_tenant_id() AND public.get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']));

-- 3 ────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.payroll_advances (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL DEFAULT 'advance' CHECK (kind IN ('advance', 'ewa')),
  amount           NUMERIC NOT NULL CHECK (amount > 0),
  amount_repaid    NUMERIC NOT NULL DEFAULT 0 CHECK (amount_repaid >= 0),
  status           TEXT NOT NULL DEFAULT 'outstanding'
    CHECK (status IN ('outstanding', 'repaid', 'cancelled')),
  given_date       DATE NOT NULL DEFAULT CURRENT_DATE,
  reason           TEXT,
  recovered_run_id UUID REFERENCES public.payroll_runs(id) ON DELETE SET NULL,
  approved_by      UUID REFERENCES public.users(id),
  created_by       UUID REFERENCES public.users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payroll_advances_tenant ON public.payroll_advances(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_payroll_advances_user ON public.payroll_advances(user_id) WHERE status = 'outstanding';

ALTER TABLE public.payroll_advances ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payroll_advances_tenant_access" ON public.payroll_advances;
CREATE POLICY "payroll_advances_tenant_access"
  ON public.payroll_advances FOR ALL
  USING (tenant_id = public.get_user_tenant_id() AND public.get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']))
  WITH CHECK (tenant_id = public.get_user_tenant_id() AND public.get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']));

-- 4 ────────────────────────────────────────────────────────────────────────
ALTER TABLE public.payroll_entries
  ADD COLUMN IF NOT EXISTS hours NUMERIC;
