-- Add-on expiry enforcement: reminders + lapse suspension.
--
-- Reported live: tenants on expiring paid add-ons ran indefinitely past
-- their paid_until — nothing warned them and nothing cut them off. The
-- per-addon "lock_expired_*" hourly crons already flip features.<flag>
-- to false 5 days after expiry, but silently: no advance warning, no
-- lapse notice, no audit trail.
--
-- This adds a daily sweep over every expiring add-on:
--   * 4 reminders spread across the window: 5 days before, 1 day before,
--     1 day after (grace), and 4 days after expiry (final warning —
--     suspension lands the next day).
--   * A suspension notice + audit_logs entry once the add-on actually
--     lapses (the flag flip itself stays with the existing hourly lock
--     crons — hourly means a lapsed add-on dies within the hour, not
--     after waiting for this daily job).
--   * hosting_expires_at gets the reminder treatment too — it's gated in
--     App.jsx rather than by a features flag, so there's no flag to
--     suspend, but the tenant still needs warning before lockout.
--
-- Dedupe lives in addon_expiry_notices keyed on the expiry timestamp
-- itself: a renewal writes a new expires_at, which naturally re-arms the
-- whole reminder sequence for the new period.

CREATE TABLE IF NOT EXISTS public.addon_expiry_notices (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  addon_key   TEXT NOT NULL,
  notice_kind TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, addon_key, notice_kind, expires_at)
);

ALTER TABLE public.addon_expiry_notices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "app_users_read_addon_expiry_notices" ON public.addon_expiry_notices;
CREATE POLICY "app_users_read_addon_expiry_notices"
  ON public.addon_expiry_notices FOR SELECT
  USING (public.is_active_app_user());

CREATE OR REPLACE FUNCTION public.enforce_addon_expiry()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r RECORD;
  -- (expiry column, features flag, display name, suspendable?)
  -- Hosting: reminders only — it's enforced by App.jsx, not a flag.
  addons CONSTANT TEXT[][] := ARRAY[
    ['fiscal_expires_at',            'fiscalisation',     'ZIMRA Fiscalisation', 'true'],
    ['accounting_erp_expires_at',    'accounting_erp',    'Accounting & ERP',    'true'],
    ['ai_insights_expires_at',       'ai_insights',       'AI Insights',         'true'],
    ['whatsapp_receipts_expires_at', 'whatsapp_receipts', 'WhatsApp Receipts',   'true'],
    ['accounting_crm_expires_at',    'accounting_crm',    'Accounting CRM',      'true'],
    ['hr_payroll_expires_at',        'hr_payroll',        'HR & Payroll',        'true'],
    ['hosting_expires_at',           '',                  'Platform Hosting',    'false']
  ];
  a TEXT[];
  v_expires TIMESTAMPTZ;
  v_flag_on BOOLEAN;
  v_notice TEXT;
BEGIN
  FOREACH a SLICE 1 IN ARRAY addons LOOP
    FOR r IN EXECUTE format(
      'SELECT id, name, %I AS expires_at, features FROM public.tenants WHERE %I IS NOT NULL AND status = ''active''',
      a[1], a[1])
    LOOP
      v_expires := r.expires_at;

      -- Pick which notice this run should send (first un-fired window).
      v_notice := NULL;
      IF v_expires > NOW() + INTERVAL '4 days' AND v_expires <= NOW() + INTERVAL '5 days' THEN
        v_notice := 'reminder_minus5';
      ELSIF v_expires > NOW() AND v_expires <= NOW() + INTERVAL '1 day' THEN
        v_notice := 'reminder_minus1';
      ELSIF v_expires <= NOW() - INTERVAL '1 day' AND v_expires > NOW() - INTERVAL '2 days' THEN
        v_notice := 'reminder_plus1';
      ELSIF v_expires <= NOW() - INTERVAL '4 days' AND v_expires > NOW() - INTERVAL '5 days' THEN
        v_notice := 'reminder_plus4';
      ELSIF v_expires <= NOW() - INTERVAL '5 days' THEN
        v_notice := 'suspended';
      END IF;

      IF v_notice IS NULL THEN CONTINUE; END IF;

      -- For flag-gated add-ons, only nag while the feature is still on —
      -- except the final notice, which the tenant should get even if the
      -- hourly lock cron already flipped the flag.
      IF a[2] <> '' THEN
        v_flag_on := COALESCE(r.features->>a[2], 'false') = 'true';
        IF NOT v_flag_on AND v_notice <> 'suspended' THEN CONTINUE; END IF;
      END IF;

      INSERT INTO public.addon_expiry_notices (tenant_id, addon_key, notice_kind, expires_at)
      VALUES (r.id, a[1], v_notice, v_expires)
      ON CONFLICT (tenant_id, addon_key, notice_kind, expires_at) DO NOTHING;
      IF NOT FOUND THEN CONTINUE; END IF;

      PERFORM public.queue_email(r.id, 'addon_expiry_notice', jsonb_build_object(
        'addon', a[3],
        'notice_kind', v_notice,
        'expires_at', v_expires
      ));

      IF v_notice = 'suspended' THEN
        INSERT INTO public.audit_logs (actor_id, actor_email, action, target_type, target_id, details)
        VALUES (NULL, 'system', 'addon_expired_notice', 'tenant', r.id, jsonb_build_object(
          'tenant_name', r.name, 'addon', a[3], 'expires_at', v_expires));
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_addon_expiry() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'enforce-addon-expiry') THEN
    PERFORM cron.unschedule('enforce-addon-expiry');
  END IF;
  -- Daily, just after the trial reminder job.
  PERFORM cron.schedule('enforce-addon-expiry', '35 8 * * *', 'SELECT public.enforce_addon_expiry()');
END $$;
