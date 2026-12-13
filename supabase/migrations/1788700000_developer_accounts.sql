-- Developer Accounts (#11): self-serve API developers with a free
-- sandbox and a prepaid wallet for live calls.
--
--   developer_accounts        one row per developer (auth user)
--   developer_api_keys        sandbox + live keys, hash-only like api_keys
--   developer_wallet_txns     top-ups and per-call deductions (ledger)
--   bill_api_call()           atomic per-call deduction, returns balance
--
-- Billing rules (platform_settings.developer_billing):
--   { "cost_per_call_cents": 0.2, "min_balance_cents": 500 }
--   live calls need balance >= min_balance_cents ($5 default); sandbox
--   calls are always free. Top-up payments reuse the signup-checkout /
--   webhook plumbing with plan_type 'api_wallet_topup'.

CREATE TABLE IF NOT EXISTS public.developer_accounts (
  id                  UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  organisation        TEXT NOT NULL,
  contact_name        TEXT,
  status              TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended')),
  wallet_balance_cents NUMERIC(12,2) NOT NULL DEFAULT 0
    CHECK (wallet_balance_cents >= 0),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.developer_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "developer_read_own" ON public.developer_accounts;
CREATE POLICY "developer_read_own"
  ON public.developer_accounts FOR SELECT TO authenticated
  USING (id = auth.uid());

DROP POLICY IF EXISTS "developer_insert_own" ON public.developer_accounts;
CREATE POLICY "developer_insert_own"
  ON public.developer_accounts FOR INSERT TO authenticated
  WITH CHECK (id = auth.uid());

DROP POLICY IF EXISTS "app_users_read_developer_accounts" ON public.developer_accounts;
CREATE POLICY "app_users_read_developer_accounts"
  ON public.developer_accounts FOR SELECT TO authenticated
  USING (public.is_active_app_user());

CREATE TABLE IF NOT EXISTS public.developer_api_keys (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id   UUID NOT NULL REFERENCES public.developer_accounts(id) ON DELETE CASCADE,
  label          TEXT NOT NULL DEFAULT '',
  environment    TEXT NOT NULL DEFAULT 'sandbox'
    CHECK (environment IN ('sandbox', 'live')),
  -- Live keys must be bound to a tenant: the business whose data this
  -- integration may touch. Sandbox keys ignore it and get fixtures.
  tenant_id      UUID REFERENCES public.tenants(id) ON DELETE CASCADE,
  public_id      TEXT NOT NULL UNIQUE,
  key_hash       TEXT NOT NULL UNIQUE,
  last4          TEXT NOT NULL,
  scopes         TEXT[] NOT NULL DEFAULT '{}',
  status         TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  last_used_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_developer_api_keys_dev ON public.developer_api_keys(developer_id);
CREATE INDEX IF NOT EXISTS idx_developer_api_keys_hash ON public.developer_api_keys(key_hash);

ALTER TABLE public.developer_api_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "developer_manage_own_keys" ON public.developer_api_keys;
CREATE POLICY "developer_manage_own_keys"
  ON public.developer_api_keys FOR ALL TO authenticated
  USING (developer_id = auth.uid())
  WITH CHECK (developer_id = auth.uid());

DROP POLICY IF EXISTS "app_users_read_developer_api_keys" ON public.developer_api_keys;
CREATE POLICY "app_users_read_developer_api_keys"
  ON public.developer_api_keys FOR SELECT TO authenticated
  USING (public.is_active_app_user());

CREATE TABLE IF NOT EXISTS public.developer_wallet_txns (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  developer_id  UUID NOT NULL REFERENCES public.developer_accounts(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('topup', 'api_call', 'adjustment')),
  amount_cents  NUMERIC(12,2) NOT NULL,          -- + topup, - deduction
  balance_after NUMERIC(12,2) NOT NULL,
  reference     TEXT,                            -- checkout id / api endpoint
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dev_wallet_dev ON public.developer_wallet_txns(developer_id, created_at DESC);

ALTER TABLE public.developer_wallet_txns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "developer_read_own_wallet" ON public.developer_wallet_txns;
CREATE POLICY "developer_read_own_wallet"
  ON public.developer_wallet_txns FOR SELECT TO authenticated
  USING (developer_id = auth.uid());

DROP POLICY IF EXISTS "app_users_read_developer_wallet" ON public.developer_wallet_txns;
CREATE POLICY "app_users_read_developer_wallet"
  ON public.developer_wallet_txns FOR SELECT TO authenticated
  USING (public.is_active_app_user());

-- Top-up requests so the paynow/stripe webhooks can credit the wallet.
CREATE TABLE IF NOT EXISTS public.developer_wallet_topups (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id UUID NOT NULL REFERENCES public.developer_accounts(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 500),  -- $5 minimum
  status       TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'failed')),
  checkout_id  UUID,                            -- signup_checkouts row
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at      TIMESTAMPTZ
);

ALTER TABLE public.developer_wallet_topups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "developer_manage_own_topups" ON public.developer_wallet_topups;
CREATE POLICY "developer_manage_own_topups"
  ON public.developer_wallet_topups FOR ALL TO authenticated
  USING (developer_id = auth.uid())
  WITH CHECK (developer_id = auth.uid());

DROP POLICY IF EXISTS "app_users_read_developer_topups" ON public.developer_wallet_topups;
CREATE POLICY "app_users_read_developer_topups"
  ON public.developer_wallet_topups FOR SELECT TO authenticated
  USING (public.is_active_app_user());

-- Wallet top-ups ride the signup_checkouts ledger like every other
-- payment; the plan_type check needs the new kind (+ cloud_access,
-- added in prod outside the earlier constraint rebuild).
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
    'branch_setup', 'branch_renewal',
    'cloud_access', 'platform_invoice', 'api_wallet_topup'
  ));

ALTER TABLE public.signup_checkouts
  ADD COLUMN IF NOT EXISTS developer_wallet_topup_id UUID REFERENCES public.developer_wallet_topups(id);

-- Usage log gets a developer-key column so dev calls are tracked
-- alongside integration-key calls (api_key_id stays NULL for these).
ALTER TABLE public.api_request_logs
  ADD COLUMN IF NOT EXISTS developer_key_id UUID REFERENCES public.developer_api_keys(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_api_request_logs_devkey_time
  ON public.api_request_logs(developer_key_id, created_at DESC);

-- ─── Atomic per-call billing (service role only) ───
-- Deducts cost from the developer's wallet and logs the ledger row.
-- Returns the new balance in cents, or -1 when balance < min_balance
-- (caller maps that to HTTP 402 before serving the response).
CREATE OR REPLACE FUNCTION public.bill_api_call(p_developer_id UUID, p_reference TEXT DEFAULT NULL)
RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cost_c   NUMERIC;
  min_c    NUMERIC;
  bal      NUMERIC;
BEGIN
  SELECT
    COALESCE((value->>'cost_per_call_cents')::numeric, 0.2),
    COALESCE((value->>'min_balance_cents')::numeric, 500)
  INTO cost_c, min_c
  FROM public.platform_settings WHERE key = 'developer_billing';
  cost_c := COALESCE(cost_c, 0.2);
  min_c  := COALESCE(min_c, 500);

  -- Refuse first: balance must clear the $5 threshold before we touch it.
  SELECT wallet_balance_cents INTO bal
  FROM public.developer_accounts
  WHERE id = p_developer_id AND status = 'active'
  FOR UPDATE;
  IF bal IS NULL OR bal < min_c THEN
    RETURN -1;
  END IF;

  UPDATE public.developer_accounts
  SET wallet_balance_cents = wallet_balance_cents - cost_c,
      updated_at = NOW()
  WHERE id = p_developer_id
    AND wallet_balance_cents - cost_c >= 0
  RETURNING wallet_balance_cents INTO bal;

  IF NOT FOUND THEN
    RETURN -1;
  END IF;

  INSERT INTO public.developer_wallet_txns (developer_id, kind, amount_cents, balance_after, reference)
  VALUES (p_developer_id, 'api_call', -cost_c, bal, p_reference);
  RETURN bal;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.bill_api_call(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- Credit the wallet after a confirmed top-up payment (webhook path).
CREATE OR REPLACE FUNCTION public.credit_developer_wallet(p_topup_id UUID)
RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t   public.developer_wallet_topups;
  bal NUMERIC;
BEGIN
  UPDATE public.developer_wallet_topups
  SET status = 'paid', paid_at = NOW()
  WHERE id = p_topup_id AND status = 'pending'
  RETURNING * INTO t;

  IF NOT FOUND THEN
    -- already credited or unknown; idempotent
    RETURN NULL;
  END IF;

  UPDATE public.developer_accounts
  SET wallet_balance_cents = wallet_balance_cents + t.amount_cents,
      updated_at = NOW()
  WHERE id = t.developer_id
  RETURNING wallet_balance_cents INTO bal;

  INSERT INTO public.developer_wallet_txns (developer_id, kind, amount_cents, balance_after, reference)
  VALUES (t.developer_id, 'topup', t.amount_cents, bal, 'topup:' || p_topup_id::text);
  RETURN bal;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.credit_developer_wallet(UUID) FROM PUBLIC, anon, authenticated;

-- Default billing knobs, editable from System Settings later.
INSERT INTO public.platform_settings (key, value)
VALUES ('developer_billing', '{"cost_per_call_cents": 0.2, "min_balance_cents": 500, "min_topup_cents": 500}'::jsonb)
ON CONFLICT (key) DO NOTHING;
