-- Backups & Recovery paid add-on (#12), priced by storage size.
--
-- Entitlement lives on tenants (same *_expires_at pattern as every
-- other add-on so enforce_addon_expiry can eventually manage it):
--   backup_tier_gb    the storage package they pay for
--   backup_expires_at coverage end; lapsed = add-on off
--
-- backup_requests    checkout linkage, same trust model as
--                    cloud_access_requests: the row carries tier+months,
--                    price is derived server-side from
--                    platform_settings.backup_pricing.
-- backup_snapshots   manifest of actual exports written by the
--                    backup-export edge function into the private
--                    tenant-backups storage bucket.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS backup_tier_gb INTEGER,
  ADD COLUMN IF NOT EXISTS backup_expires_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.backup_requests (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  tier_gb     INTEGER NOT NULL CHECK (tier_gb > 0),
  months      INTEGER NOT NULL DEFAULT 1 CHECK (months BETWEEN 1 AND 36),
  amount      NUMERIC(10,2) NOT NULL,
  method      TEXT NOT NULL DEFAULT 'paynow' CHECK (method IN ('paynow', 'stripe', 'cash')),
  status      TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'cancelled', 'rejected')),
  paid_until  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.backup_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_manage_own_backup_requests" ON public.backup_requests;
CREATE POLICY "tenant_manage_own_backup_requests"
  ON public.backup_requests FOR ALL TO authenticated
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()))
  WITH CHECK (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));

DROP POLICY IF EXISTS "app_users_read_backup_requests" ON public.backup_requests;
CREATE POLICY "app_users_read_backup_requests"
  ON public.backup_requests FOR SELECT TO authenticated
  USING (public.is_active_app_user());

DROP POLICY IF EXISTS "app_users_update_backup_requests" ON public.backup_requests;
CREATE POLICY "app_users_update_backup_requests"
  ON public.backup_requests FOR UPDATE TO authenticated
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());

CREATE TABLE IF NOT EXISTS public.backup_snapshots (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL DEFAULT 'scheduled' CHECK (kind IN ('scheduled', 'manual')),
  storage_path TEXT NOT NULL,
  size_bytes   BIGINT NOT NULL DEFAULT 0,
  tables       INT,
  rows         INT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backup_snapshots_tenant ON public.backup_snapshots(tenant_id, created_at DESC);

ALTER TABLE public.backup_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_read_own_backup_snapshots" ON public.backup_snapshots;
CREATE POLICY "tenant_read_own_backup_snapshots"
  ON public.backup_snapshots FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));

DROP POLICY IF EXISTS "app_users_read_backup_snapshots" ON public.backup_snapshots;
CREATE POLICY "app_users_read_backup_snapshots"
  ON public.backup_snapshots FOR SELECT TO authenticated
  USING (public.is_active_app_user());

-- signup_checkouts linkage + plan_type for the backup checkout kind.
ALTER TABLE public.signup_checkouts
  ADD COLUMN IF NOT EXISTS backup_request_id UUID REFERENCES public.backup_requests(id);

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
    'cloud_access', 'platform_invoice', 'api_wallet_topup', 'backup'
  ));

-- Private bucket for tenant exports; only the service role writes
-- (edge function), tenants get time-boxed signed URLs to download.
INSERT INTO storage.buckets (id, name, public)
VALUES ('tenant-backups', 'tenant-backups', false)
ON CONFLICT (id) DO NOTHING;

-- Pricing knobs, editable from System Settings.
INSERT INTO public.platform_settings (key, value)
VALUES ('backup_pricing', '{"5": 3, "20": 8, "100": 20}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Cash-claim approval path (same shape as approve_branch_request):
-- marks the request paid and stamps the tenant entitlement.
CREATE OR REPLACE FUNCTION public.approve_backup_request(p_request_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r     public.backup_requests;
  until TIMESTAMPTZ;
BEGIN
  IF NOT public.is_active_app_user() THEN
    RAISE EXCEPTION 'not authorized';
  END IF;

  SELECT * INTO r FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'request not found';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'request is no longer pending';
  END IF;

  SELECT COALESCE(t.backup_expires_at, NOW()) INTO until
  FROM public.tenants t WHERE t.id = r.tenant_id;
  IF until IS NULL OR until < NOW() THEN until := NOW(); END IF;
  until := until + (r.months || ' months')::interval;

  UPDATE public.backup_requests
  SET status = 'paid', paid_until = until, updated_at = NOW()
  WHERE id = r.id;

  UPDATE public.tenants
  SET backup_tier_gb = r.tier_gb,
      backup_expires_at = until,
      features = features || '{"backups": true}'::jsonb
  WHERE id = r.tenant_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.approve_backup_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_backup_request(UUID) TO authenticated;

-- Weekly scheduled export for every tenant whose add-on is live.
-- Same invoke-the-function pattern as the ticket notification trigger.
CREATE OR REPLACE FUNCTION public.run_scheduled_backups()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  service_key TEXT;
BEGIN
  SELECT decrypted_secret INTO service_key FROM vault.decrypted_secrets WHERE name = 'service_role_key';
  IF service_key IS NULL THEN RETURN; END IF;
  PERFORM net.http_post(
    url := 'https://ajxephsnqdepupxkvlji.supabase.co/functions/v1/backup-export',
    headers := jsonb_build_object('Authorization', 'Bearer ' || service_key, 'Content-Type', 'application/json'),
    body := '{"action": "scheduled"}'::jsonb
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.run_scheduled_backups() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'run-scheduled-backups') THEN
    PERFORM cron.unschedule('run-scheduled-backups');
  END IF;
  -- Sundays 02:15 UTC, quiet hours.
  PERFORM cron.schedule('run-scheduled-backups', '15 2 * * 0', 'SELECT public.run_scheduled_backups()');
END $$;
