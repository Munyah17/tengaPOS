-- ZIMRA FDMS integration (real Fiscal Device Gateway API) + fiscalisation
-- billing anchored to the 1st of the month. Idempotent — safe to re-run.

-- ── Fiscal device state ─────────────────────────────────────────────────────
ALTER TABLE public.tenant_fiscal_configs
  ADD COLUMN IF NOT EXISTS fdms_environment      TEXT    NOT NULL DEFAULT 'production',
  ADD COLUMN IF NOT EXISTS taxpayer_name         TEXT,
  ADD COLUMN IF NOT EXISTS applicable_taxes      JSONB   NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS device_operating_mode TEXT,
  ADD COLUMN IF NOT EXISTS taxpayer_day_max_hrs  INTEGER,
  ADD COLUMN IF NOT EXISTS receipt_counter       INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fiscal_day_counters   JSONB   NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS fiscal_lock_until     TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_fiscal_configs_fdms_environment_check') THEN
    ALTER TABLE public.tenant_fiscal_configs
      ADD CONSTRAINT tenant_fiscal_configs_fdms_environment_check CHECK (fdms_environment IN ('production', 'test'));
  END IF;
END;
$$;

ALTER TABLE public.tenant_fiscal_configs ALTER COLUMN qr_url SET DEFAULT 'https://fdms.zimra.co.zw';

-- Nothing registered before this migration holds a certificate ZIMRA issued
-- (the old code never reached the real API), so those devices must register again.
UPDATE public.tenant_fiscal_configs
SET is_registered = FALSE, fiscal_day_status = 'closed', fiscal_day_opened_at = NULL
WHERE is_registered AND (device_certificate IS NULL OR device_certificate NOT LIKE '%BEGIN CERTIFICATE%');

-- ── Receipts accepted (or refused) by ZIMRA ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.fiscal_receipts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  invoice_no        TEXT NOT NULL,
  fiscal_day_no     INTEGER,
  receipt_counter   INTEGER,
  receipt_global_no INTEGER,
  receipt_total     NUMERIC(14,2),
  currency          TEXT,
  status            TEXT NOT NULL DEFAULT 'submitted',
  error             TEXT,
  fdms_receipt_id   BIGINT,
  device_hash       TEXT,
  qr_url            TEXT,
  verification_code TEXT,
  validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, invoice_no)
);

ALTER TABLE public.fiscal_receipts ENABLE ROW LEVEL SECURITY;

-- Read-only for the tenant's own users; only edge functions (service role) write.
DROP POLICY IF EXISTS "tenant_read_own_fiscal_receipts" ON public.fiscal_receipts;
CREATE POLICY "tenant_read_own_fiscal_receipts"
  ON public.fiscal_receipts FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid() AND is_active));

-- ── Billing: every fiscalisation period ends on the 1st of a month ──────────
-- Payment on day 1–15 counts from the 1st of that month; day 16–end counts
-- from the 1st of the next month. Renewing before expiry extends the current
-- period. Dates are Zimbabwe time.
CREATE OR REPLACE FUNCTION public.fiscal_period_end(p_paid_at TIMESTAMPTZ, p_current_expiry TIMESTAMPTZ, p_months INTEGER)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT ((
    CASE
      WHEN p_current_expiry IS NOT NULL AND p_current_expiry > p_paid_at
        THEN CASE
               WHEN EXTRACT(DAY FROM p_current_expiry AT TIME ZONE 'Africa/Harare') <= 15
                 THEN date_trunc('month', p_current_expiry AT TIME ZONE 'Africa/Harare')
               ELSE date_trunc('month', p_current_expiry AT TIME ZONE 'Africa/Harare') + INTERVAL '1 month'
             END
      WHEN EXTRACT(DAY FROM p_paid_at AT TIME ZONE 'Africa/Harare') <= 15
        THEN date_trunc('month', p_paid_at AT TIME ZONE 'Africa/Harare')
      ELSE date_trunc('month', p_paid_at AT TIME ZONE 'Africa/Harare') + INTERVAL '1 month'
    END
  ) + make_interval(months => GREATEST(p_months, 1))) AT TIME ZONE 'Africa/Harare';
$$;

-- Suspend lapsed fiscalisation (and expired trials) automatically.
CREATE OR REPLACE FUNCTION public.expire_trials()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.tenants
  SET status = 'suspended', updated_at = NOW()
  WHERE status = 'active'
    AND trial_ends_at IS NOT NULL
    AND trial_ends_at < NOW()
    AND plan_start_date IS NULL;

  UPDATE public.tenants
  SET features = COALESCE(features, '{}'::jsonb) || '{"fiscalisation": false}'::jsonb, updated_at = NOW()
  WHERE fiscal_expires_at IS NOT NULL
    AND fiscal_expires_at < NOW()
    AND COALESCE(features->>'fiscalisation', 'false') = 'true';
END;
$$;

REVOKE ALL ON FUNCTION public.expire_trials() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'expire-trials') THEN
    PERFORM cron.unschedule('expire-trials');
  END IF;
  PERFORM cron.schedule('expire-trials', '15 * * * *', 'SELECT public.expire_trials()');
END;
$$;

-- Fiscalisation is $20 / $50 / $90 / $180; correct saved pricing that still
-- holds the earlier values (3 months $55, 6 months $100, yearly $170).
DO $$
BEGIN
  IF to_regclass('public.platform_settings') IS NOT NULL THEN
    UPDATE public.platform_settings
    SET value = jsonb_set(value, '{quarterly,price}', '50'::jsonb)
    WHERE key = 'fiscalisation_pricing' AND value #>> '{quarterly,price}' = '55';
    UPDATE public.platform_settings
    SET value = jsonb_set(value, '{halfyear,price}', '90'::jsonb)
    WHERE key = 'fiscalisation_pricing' AND value #>> '{halfyear,price}' = '100';
    UPDATE public.platform_settings
    SET value = jsonb_set(value, '{yearly,price}', '180'::jsonb)
    WHERE key = 'fiscalisation_pricing' AND value #>> '{yearly,price}' = '170';
  END IF;
END;
$$;
