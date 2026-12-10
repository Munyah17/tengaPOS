-- ============================================================
-- PAID ADDITIONAL BRANCHES — $50 once-off setup + $10/branch/month
-- ============================================================
-- Rules (effective 2026-12-10):
--   * The first/main branch is always free.
--   * Every additional branch requires payment: $50 once-off setup
--     plus $10/month hosting, billed per branch.
--   * Grandfathering: branches that already existed before this rule
--     stay 'included' forever — the fee only hits branches created
--     after today, even for tenants who already had several.
--   * The old per-plan branch cap (tenants.features.branches via
--     enforce_branch_limit) is replaced by per-branch billing:
--     any number of branches, each one paid.
--
-- Enforcement sits in a BEFORE INSERT trigger on branches — the same
-- place the plan cap lived — so a hand-crafted client insert can't
-- create an unpaid branch. Paid branches arrive through:
--   1. Online checkout → webhook marks branch_request 'paid' →
--      inserts the branch (service role) → trigger links + bills it.
--   2. Cash request    → platform staff run approve_branch_request()
--      → marks 'approved' + inserts the branch → same trigger path.
-- Monthly hosting: branches.billing_paid_until drives
-- lock_lapsed_branch_hosting() (hourly pg_cron) — unpaid branches go
-- inactive after a 5-day grace (same convention as the ERP add-on
-- calendar lock); renewing reactivates them.

-- ─── 1. Billing columns on branches ──────────────────────────────

ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS billing_status     TEXT NOT NULL DEFAULT 'included',
  ADD COLUMN IF NOT EXISTS billing_paid_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS setup_paid_at      TIMESTAMPTZ;

ALTER TABLE public.branches DROP CONSTRAINT IF EXISTS branches_billing_status_check;
ALTER TABLE public.branches
  ADD CONSTRAINT branches_billing_status_check
  CHECK (billing_status IN ('included', 'active', 'lapsed'));

-- Grandfather every existing branch — extra branches tenants already
-- have stay free permanently. The trigger below forces any NEW row to
-- prove payment, so this backfill can't be used to dodge the fee.
UPDATE public.branches SET billing_status = 'included';

-- ─── 2. Branch requests (setup + renewal, cash or online) ────────

CREATE TABLE IF NOT EXISTS public.branch_requests (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL DEFAULT 'setup' CHECK (kind IN ('setup', 'renewal')),
  name       TEXT,
  address    TEXT,
  phone      TEXT,
  months     INT NOT NULL DEFAULT 1 CHECK (months BETWEEN 1 AND 12),
  amount     NUMERIC(10,2) NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('cash', 'stripe', 'paynow')),
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'approved', 'rejected', 'cancelled')),
  branch_id  UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  paid_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  decided_by UUID
);

ALTER TABLE public.branch_requests ENABLE ROW LEVEL SECURITY;

-- Tenants read their own requests and create pending ones — but can
-- never UPDATE them (status flips are service-role / platform staff
-- only, so a vendor can't mark their own request 'paid').
DROP POLICY IF EXISTS "tenant_read_branch_requests" ON public.branch_requests;
CREATE POLICY "tenant_read_branch_requests"
  ON public.branch_requests FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));

DROP POLICY IF EXISTS "tenant_insert_branch_requests" ON public.branch_requests;
CREATE POLICY "tenant_insert_branch_requests"
  ON public.branch_requests FOR INSERT
  WITH CHECK (
    tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid() AND role = 'vendor')
    AND status = 'pending'
  );

DROP POLICY IF EXISTS "app_users_manage_branch_requests" ON public.branch_requests;
CREATE POLICY "app_users_manage_branch_requests"
  ON public.branch_requests FOR ALL
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());

-- ─── 3. Billing trigger — replaces the old plan branch cap ───────

DROP TRIGGER IF EXISTS trg_enforce_branch_limit ON public.branches;
DROP FUNCTION IF EXISTS public.enforce_branch_limit();

CREATE OR REPLACE FUNCTION public.enforce_branch_billing()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req RECORD;
BEGIN
  -- The first (or main) branch is always free. Runs AFTER INSERT so
  -- the row exists before branch_requests.branch_id can point at it —
  -- a raised exception still rolls the whole INSERT back, so unpaid
  -- branches can never persist.
  IF NEW.is_main = true
     OR (SELECT count(*) FROM public.branches
         WHERE tenant_id = NEW.tenant_id AND deleted_at IS NULL) = 1 THEN
    UPDATE public.branches SET billing_status = 'included' WHERE id = NEW.id;
    RETURN NULL;
  END IF;

  -- Additional branch: must be backed by an unconsumed paid/approved
  -- branch_request. Name match first so two paid requests land on the
  -- right branches; the oldest request wins otherwise.
  SELECT id, paid_until INTO v_req
  FROM public.branch_requests
  WHERE tenant_id = NEW.tenant_id
    AND kind = 'setup'
    AND status IN ('paid', 'approved')
    AND branch_id IS NULL
  ORDER BY (name IS NOT NULL AND name = NEW.name) DESC, created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Additional branches cost $50 setup + $10/month hosting — pay from the Branches page first';
  END IF;

  UPDATE public.branch_requests SET branch_id = NEW.id WHERE id = v_req.id;
  UPDATE public.branches
  SET billing_status = 'active', billing_paid_until = v_req.paid_until, setup_paid_at = NOW()
  WHERE id = NEW.id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_branch_billing ON public.branches;
CREATE TRIGGER trg_enforce_branch_billing
  AFTER INSERT ON public.branches
  FOR EACH ROW EXECUTE FUNCTION public.enforce_branch_billing();

-- ─── 4. Platform-staff approval (cash requests) ──────────────────

CREATE OR REPLACE FUNCTION public.approve_branch_request(p_request_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req       RECORD;
  v_branch_id UUID;
  v_until     TIMESTAMPTZ;
BEGIN
  IF NOT public.is_active_app_user() THEN
    RAISE EXCEPTION 'Only platform staff can approve branch requests';
  END IF;

  SELECT * INTO v_req FROM public.branch_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Request not found';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Request already decided';
  END IF;

  IF v_req.kind = 'renewal' THEN
    SELECT GREATEST(COALESCE(billing_paid_until, NOW()), NOW()) + (v_req.months || ' months')::INTERVAL
    INTO v_until
    FROM public.branches
    WHERE id = v_req.branch_id AND tenant_id = v_req.tenant_id;

    IF v_until IS NULL THEN
      RAISE EXCEPTION 'Branch not found for this renewal';
    END IF;

    UPDATE public.branches
    SET billing_status = 'active', is_active = true,
        billing_paid_until = v_until, updated_at = NOW()
    WHERE id = v_req.branch_id;

    UPDATE public.branch_requests
    SET status = 'approved', paid_until = v_until, decided_at = NOW(), decided_by = auth.uid()
    WHERE id = p_request_id;

    RETURN v_req.branch_id;
  END IF;

  -- Setup: mark approved first — the billing trigger requires a
  -- consumable request at INSERT time — then create the branch; the
  -- trigger links them and stamps billing fields.
  UPDATE public.branch_requests
  SET status = 'approved',
      paid_until = NOW() + (v_req.months || ' months')::INTERVAL,
      decided_at = NOW(),
      decided_by = auth.uid()
  WHERE id = p_request_id;

  INSERT INTO public.branches (tenant_id, name, address, phone, is_main, is_active)
  VALUES (v_req.tenant_id, v_req.name, v_req.address, v_req.phone, false, true)
  RETURNING id INTO v_branch_id;

  RETURN v_branch_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.approve_branch_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_branch_request(UUID) TO authenticated;

-- ─── 5. Lapsed-hosting suspension (hourly, 5-day grace) ──────────

CREATE OR REPLACE FUNCTION public.lock_lapsed_branch_hosting()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.branches
  SET billing_status = 'lapsed', is_active = false, updated_at = NOW()
  WHERE billing_status = 'active'
    AND billing_paid_until IS NOT NULL
    AND billing_paid_until < NOW() - INTERVAL '5 days';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.lock_lapsed_branch_hosting() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_lapsed_branch_hosting() TO service_role;

CREATE EXTENSION IF NOT EXISTS pg_cron;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lock-lapsed-branch-hosting') THEN
    PERFORM cron.unschedule('lock-lapsed-branch-hosting');
  END IF;
  PERFORM cron.schedule('lock-lapsed-branch-hosting', '5 * * * *', 'SELECT public.lock_lapsed_branch_hosting()');
END $$;

-- ─── 6. Pricing (Super Admin editable) ───────────────────────────

INSERT INTO public.platform_settings (key, value) VALUES
  ('branch_pricing', '{"setup": 50, "monthly": 10}')
ON CONFLICT (key) DO NOTHING;

-- ─── 7. Checkout plumbing ────────────────────────────────────────

-- signup_checkouts.plan_type gained erp_*/ai_*/wa_*/hosting_* values
-- in production outside migrations; re-add the check with the full
-- current set plus the two new branch kinds.
ALTER TABLE public.signup_checkouts DROP CONSTRAINT IF EXISTS signup_checkouts_plan_type_check;
ALTER TABLE public.signup_checkouts
  ADD CONSTRAINT signup_checkouts_plan_type_check
  CHECK (plan_type IN (
    'byod_monthly', 'byod_yearly', 'standard_plan', 'pro_package', 'business', 'enterprise',
    'fiscal_monthly', 'fiscal_quarterly', 'fiscal_halfyear', 'fiscal_yearly',
    'erp_monthly', 'erp_quarterly', 'erp_halfyear', 'erp_yearly',
    'ai_monthly', 'ai_quarterly', 'ai_halfyear', 'ai_yearly',
    'wa_monthly', 'wa_yearly',
    'hosting_monthly', 'hosting_yearly',
    'branch_setup', 'branch_renewal'
  ));

-- Both webhooks resolve the request through the checkout row (Stripe
-- metadata is duplicated there too, but the row is authoritative —
-- Paynow callbacks carry no custom metadata at all).
ALTER TABLE public.signup_checkouts
  ADD COLUMN IF NOT EXISTS branch_request_id UUID REFERENCES public.branch_requests(id);
