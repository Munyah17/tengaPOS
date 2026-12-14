-- WhatsApp Receipts v2: metered add-on. The flat $5/mo unlimited model
-- had no fair-use ceiling (Meta bills us per conversation) and, worse,
-- the send itself never worked for business-initiated pushes -- Meta
-- rejects free-form document messages outside the 24h customer window,
-- so receipts need a pre-approved template with a document header (see
-- send-whatsapp-receipt). This migration adds the metering half:
--
--   tenants.whatsapp_receipts_tier    'starter'|'growth'|'business'
--   tenants.whatsapp_receipts_credits prepaid top-up balance, never
--                                   expires -- only spent once the
--                                   month's included quota is used up
--   whatsapp_receipt_sends            one row per send; it IS the meter
--                                   (count this month's 'sent'/'pending'
--                                   quota rows = usage), and the audit
--                                   trail / resend history
--
-- Pricing lives in platform_settings.whatsapp_receipts_pricing so the
-- Super Admin can retune tiers/quotas/top-up packs without a deploy:
--   { "tiers":  { "starter": {"monthly":5,"yearly":50,"quota":100}, ... },
--     "topups": { "topup_100": {"price":3,"credits":100}, ... } }
--
-- plan_type CHECK gains wa_{tier}_{period} + wa_topup_{pack}. Legacy
-- wa_monthly/wa_yearly checkouts grandfather onto 'starter'.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS whatsapp_receipts_tier TEXT,
  ADD COLUMN IF NOT EXISTS whatsapp_receipts_credits INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.whatsapp_receipt_sends (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  phone          TEXT NOT NULL,
  receipt_number TEXT,
  storage_path   TEXT,
  source         TEXT NOT NULL CHECK (source IN ('quota', 'credit')),
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  error          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS whatsapp_receipt_sends_tenant_month
  ON public.whatsapp_receipt_sends (tenant_id, created_at DESC);

ALTER TABLE public.whatsapp_receipt_sends ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_read_own_sends" ON public.whatsapp_receipt_sends;
CREATE POLICY "tenant_read_own_sends"
  ON public.whatsapp_receipt_sends FOR SELECT
  USING (tenant_id = get_user_tenant_id());

-- Inserts/updates go through the SECURITY DEFINER consume/record RPCs
-- only, same "RLS boundary is the function" pattern as usage metering
-- elsewhere in this codebase.

-- ─── consume_whatsapp_receipt ─────────────────────────────────────
-- Atomic: locks the tenant row so concurrent sends can't both slip
-- under the quota, stamps a 'pending' send row (a pending row occupies
-- its unit immediately, so the meter can't be raced), and returns the
-- send id + which pool paid for it. Caller marks the row sent/failed.
CREATE OR REPLACE FUNCTION public.consume_whatsapp_receipt(
  p_tenant_id      UUID,
  p_phone          TEXT,
  p_receipt_number TEXT,
  p_storage_path   TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant   RECORD;
  v_tier     TEXT;
  v_quota    INT;
  v_used     INT;
  v_source   TEXT;
  v_send_id  UUID;
  v_pricing  JSONB;
BEGIN
  SELECT id, features, whatsapp_receipts_expires_at, whatsapp_receipts_tier, whatsapp_receipts_credits
  INTO v_tenant
  FROM public.tenants
  WHERE id = p_tenant_id
  FOR UPDATE;

  IF v_tenant.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Tenant not found');
  END IF;

  IF COALESCE(v_tenant.features->>'whatsapp_receipts', 'false') <> 'true'
     OR (v_tenant.whatsapp_receipts_expires_at IS NOT NULL AND v_tenant.whatsapp_receipts_expires_at <= NOW()) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'whatsapp_receipts_inactive');
  END IF;

  v_tier := COALESCE(NULLIF(v_tenant.whatsapp_receipts_tier, ''), 'starter');

  SELECT value INTO v_pricing FROM public.platform_settings WHERE key = 'whatsapp_receipts_pricing';
  v_quota := COALESCE(
    (v_pricing #>> ARRAY['tiers', v_tier, 'quota'])::int,
    100 -- starter fallback if the settings row is missing/mangled
  );

  SELECT COUNT(*) INTO v_used
  FROM public.whatsapp_receipt_sends
  WHERE tenant_id = p_tenant_id
    AND source = 'quota'
    AND status IN ('pending', 'sent')
    AND created_at >= date_trunc('month', NOW());

  IF v_used < v_quota THEN
    v_source := 'quota';
  ELSIF v_tenant.whatsapp_receipts_credits > 0 THEN
    UPDATE public.tenants
    SET whatsapp_receipts_credits = whatsapp_receipts_credits - 1
    WHERE id = p_tenant_id;
    v_source := 'credit';
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'quota_exhausted',
      'quota', v_quota, 'used', v_used, 'credits', v_tenant.whatsapp_receipts_credits);
  END IF;

  INSERT INTO public.whatsapp_receipt_sends
    (tenant_id, phone, receipt_number, storage_path, source, status)
  VALUES (p_tenant_id, p_phone, p_receipt_number, p_storage_path, v_source, 'pending')
  RETURNING id INTO v_send_id;

  RETURN jsonb_build_object(
    'ok', true, 'send_id', v_send_id, 'source', v_source,
    'quota', v_quota, 'used', v_used + 1,
    'credits', CASE WHEN v_source = 'credit'
                    THEN v_tenant.whatsapp_receipts_credits - 1
                    ELSE v_tenant.whatsapp_receipts_credits END
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consume_whatsapp_receipt(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_whatsapp_receipt(UUID, TEXT, TEXT, TEXT) TO service_role;

-- ─── record_whatsapp_send ─────────────────────────────────────────
-- Function-side bookkeeping after the Meta call resolves: 'sent' just
-- timestamps the row; 'failed' also refunds the unit (credit goes back
-- to the balance, a quota row flips to failed so it stops counting).
CREATE OR REPLACE FUNCTION public.record_whatsapp_send(
  p_send_id UUID,
  p_status  TEXT,
  p_error   TEXT DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_send RECORD;
BEGIN
  SELECT * INTO v_send FROM public.whatsapp_receipt_sends WHERE id = p_send_id FOR UPDATE;
  IF v_send.id IS NULL OR v_send.status <> 'pending' THEN RETURN; END IF;
  IF p_status NOT IN ('sent', 'failed') THEN RETURN; END IF;

  UPDATE public.whatsapp_receipt_sends
  SET status = p_status,
      error  = p_error,
      sent_at = CASE WHEN p_status = 'sent' THEN NOW() ELSE NULL END
  WHERE id = p_send_id;

  IF p_status = 'failed' AND v_send.source = 'credit' THEN
    UPDATE public.tenants
    SET whatsapp_receipts_credits = whatsapp_receipts_credits + 1
    WHERE id = v_send.tenant_id;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_whatsapp_send(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_whatsapp_send(UUID, TEXT, TEXT) TO service_role;

-- ─── Usage view for the Settings UI ───────────────────────────────
CREATE OR REPLACE FUNCTION public.whatsapp_receipts_usage(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant  RECORD;
  v_tier    TEXT;
  v_quota   INT;
  v_used    INT;
  v_pricing JSONB;
BEGIN
  -- Caller may only read their own tenant's meter (SECURITY DEFINER
  -- bypasses RLS, so this check is what enforces the boundary).
  IF p_tenant_id IS DISTINCT FROM get_user_tenant_id()
     AND NOT COALESCE(public.is_active_app_user(), false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;

  SELECT whatsapp_receipts_tier, whatsapp_receipts_credits,
         whatsapp_receipts_expires_at, features
  INTO v_tenant FROM public.tenants WHERE id = p_tenant_id;
  IF v_tenant IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;

  v_tier := COALESCE(NULLIF(v_tenant.whatsapp_receipts_tier, ''), 'starter');
  SELECT value INTO v_pricing FROM public.platform_settings WHERE key = 'whatsapp_receipts_pricing';
  v_quota := COALESCE((v_pricing #>> ARRAY['tiers', v_tier, 'quota'])::int, 100);

  SELECT COUNT(*) INTO v_used
  FROM public.whatsapp_receipt_sends
  WHERE tenant_id = p_tenant_id
    AND source = 'quota'
    AND status IN ('pending', 'sent')
    AND created_at >= date_trunc('month', NOW());

  RETURN jsonb_build_object(
    'ok', true,
    'tier', v_tier,
    'quota', v_quota,
    'used', v_used,
    'credits', v_tenant.whatsapp_receipts_credits,
    'expires_at', v_tenant.whatsapp_receipts_expires_at,
    'active', COALESCE(v_tenant.features->>'whatsapp_receipts', 'false') = 'true'
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.whatsapp_receipts_usage(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.whatsapp_receipts_usage(UUID) TO authenticated, service_role;

-- ─── Pricing defaults + CHECK constraint rebuild ──────────────────

INSERT INTO public.platform_settings (key, value)
VALUES ('whatsapp_receipts_pricing', '{
  "tiers": {
    "starter":  { "monthly": 5,  "yearly": 50,  "quota": 100,  "label": "Starter" },
    "growth":   { "monthly": 12, "yearly": 120, "quota": 400,  "label": "Growth" },
    "business": { "monthly": 25, "yearly": 250, "quota": 1500, "label": "Business" }
  },
  "topups": {
    "topup_100": { "price": 3,  "credits": 100, "label": "100 receipts" },
    "topup_300": { "price": 8,  "credits": 300, "label": "300 receipts" },
    "topup_750": { "price": 15, "credits": 750, "label": "750 receipts" }
  }
}'::jsonb)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.signup_checkouts DROP CONSTRAINT IF EXISTS signup_checkouts_plan_type_check;
ALTER TABLE public.signup_checkouts ADD CONSTRAINT signup_checkouts_plan_type_check
  CHECK (plan_type = ANY (ARRAY[
    'byod_monthly','byod_yearly','standard_plan','pro_package','business','enterprise',
    'fiscal_monthly','fiscal_quarterly','fiscal_halfyear','fiscal_yearly',
    'erp_monthly','erp_quarterly','erp_halfyear','erp_yearly',
    'ai_monthly','ai_quarterly','ai_halfyear','ai_yearly',
    'wa_monthly','wa_yearly',
    'wa_starter_monthly','wa_starter_yearly',
    'wa_growth_monthly','wa_growth_yearly',
    'wa_business_monthly','wa_business_yearly',
    'wa_topup_100','wa_topup_300','wa_topup_750',
    'hosting_monthly','hosting_yearly',
    'branch_setup','branch_renewal','cloud_access','platform_invoice',
    'api_wallet_topup','backup'
  ]));
