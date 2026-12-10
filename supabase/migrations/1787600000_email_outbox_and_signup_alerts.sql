-- ============================================================
-- RELIABLE EMAIL OUTBOX + SIGNUP / PAYMENT / REQUEST ALERTS
-- ============================================================
-- Root cause of missed notifications (Dec 10 signup): every email was
-- a single fire-and-forget net.http_post — one transient 5xx from the
-- edge function and the email was gone for good. Two 503s that day,
-- nobody was ever told the signup happened.
--
-- Fix: a durable outbox table. Anything that wants an email INSERTs a
-- row; a 1-minute cron drains it through the same net.http_post path,
-- then checks net._http_response on the next run — 2xx marks sent,
-- 5xx/time-out re-posts (up to 5 attempts, 2-min backoff), 4xx goes
-- straight to 'dead' (a malformed request won't fix itself).
--
-- New alerts wired on top:
--   * signup_failures INSERT        -> admin email (failed signups)
--   * cash/manual *_requests INSERT -> admin email (approval needed)
--   * checkout.session.expired /
--     Paynow cancelled              -> admin email (failed payment)
--   * hourly notify_abandoned_signups: tenants older than 24h with no
--     paid plan -> 10%-off offer email to the owner + heads-up to admin.

-- ─── 1. Outbox table ─────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.email_outbox (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  template       TEXT NOT NULL,
  extra          JSONB NOT NULL DEFAULT '{}'::jsonb,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'dead')),
  attempts       INT NOT NULL DEFAULT 0,
  net_request_id BIGINT,
  last_status    INT,
  next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at        TIMESTAMPTZ,
  last_error     TEXT
);

ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY;

-- Only service role / SECURITY DEFINER functions write; platform staff
-- may read for debugging (admin pages show delivery state).
DROP POLICY IF EXISTS "app_users_read_email_outbox" ON public.email_outbox;
CREATE POLICY "app_users_read_email_outbox"
  ON public.email_outbox FOR SELECT
  USING (public.is_active_app_user());

CREATE OR REPLACE FUNCTION public.queue_email(
  p_tenant_id UUID,
  p_template  TEXT,
  p_extra     JSONB DEFAULT '{}'::jsonb
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id BIGINT;
BEGIN
  INSERT INTO public.email_outbox (tenant_id, template, extra)
  VALUES (p_tenant_id, p_template, COALESCE(p_extra, '{}'::jsonb))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.queue_email(UUID, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_email(UUID, TEXT, JSONB) TO authenticated, service_role;

-- ─── 2. Drain cron ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.drain_email_outbox()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  service_key TEXT;
  o           RECORD;
  req_id      BIGINT;
  resp_status INT;
BEGIN
  SELECT decrypted_secret INTO service_key
  FROM vault.decrypted_secrets WHERE name = 'service_role_key';
  IF service_key IS NULL THEN RETURN; END IF;

  -- Step 1: rows already handed to pg_net — did the response land?
  FOR o IN
    SELECT * FROM public.email_outbox
    WHERE status = 'pending' AND net_request_id IS NOT NULL
  LOOP
    SELECT status_code INTO resp_status
    FROM net._http_response WHERE id = o.net_request_id;

    IF resp_status BETWEEN 200 AND 299 THEN
      UPDATE public.email_outbox
      SET status = 'sent', sent_at = NOW(), last_status = resp_status
      WHERE id = o.id;
    ELSIF resp_status IS NOT NULL AND resp_status < 500 THEN
      -- 4xx = our bug (bad template, auth) — retrying won't help.
      UPDATE public.email_outbox
      SET status = 'dead', last_status = resp_status,
          last_error = 'unretryable HTTP ' || resp_status
      WHERE id = o.id;
    ELSIF resp_status >= 500
          OR (resp_status IS NULL AND o.created_at < NOW() - INTERVAL '10 minutes') THEN
      -- 5xx / lost response → re-post on next eligible run.
      IF o.attempts >= 5 THEN
        UPDATE public.email_outbox
        SET status = 'dead', last_status = resp_status,
            last_error = 'exhausted retries (last HTTP ' || COALESCE(resp_status::text, 'none') || ')'
        WHERE id = o.id;
      ELSE
        UPDATE public.email_outbox
        SET net_request_id = NULL, last_status = resp_status,
            next_retry_at = NOW() + (o.attempts * INTERVAL '2 minutes')
        WHERE id = o.id;
      END IF;
    END IF;
  END LOOP;

  -- Step 2: fresh / retryable rows → post to the email function.
  FOR o IN
    SELECT * FROM public.email_outbox
    WHERE status = 'pending' AND net_request_id IS NULL AND next_retry_at <= NOW()
    ORDER BY id
    LIMIT 50
  LOOP
    BEGIN
      req_id := net.http_post(
        url := 'https://ajxephsnqdepupxkvlji.supabase.co/functions/v1/send-tenant-email',
        headers := jsonb_build_object('Authorization', 'Bearer ' || service_key, 'Content-Type', 'application/json'),
        body := jsonb_build_object('tenant_id', o.tenant_id, 'template', o.template, 'extra', o.extra)
      );
      UPDATE public.email_outbox
      SET net_request_id = req_id, attempts = attempts + 1
      WHERE id = o.id;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.email_outbox
      SET attempts = attempts + 1, last_error = SQLERRM,
          next_retry_at = NOW() + INTERVAL '2 minutes'
      WHERE id = o.id;
    END;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.drain_email_outbox() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.drain_email_outbox() TO service_role;

CREATE EXTENSION IF NOT EXISTS pg_net;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'drain-email-outbox') THEN
    PERFORM cron.unschedule('drain-email-outbox');
  END IF;
  PERFORM cron.schedule('drain-email-outbox', '* * * * *', 'SELECT public.drain_email_outbox()');
END $$;

-- ─── 3. Rewire the signup trigger through the outbox ─────────────

CREATE OR REPLACE FUNCTION public.notify_new_signup_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_email(NEW.id, 'new_signup');
  PERFORM public.queue_email(NEW.id, 'new_signup_admin');
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never let an email hiccup block or roll back the actual signup.
  RETURN NEW;
END;
$$;

-- ─── 4. Cash / manual-approval request alerts ────────────────────
-- One trigger function reused across every *_requests table. Online
-- payments (stripe/paynow) are skipped — those alert through the
-- checkout/webhook path instead; anything else needs ops to approve.
CREATE OR REPLACE FUNCTION public.notify_new_request_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  rec    JSONB := to_jsonb(NEW);
  method TEXT  := rec ->> 'method';
  what   TEXT;
BEGIN
  IF COALESCE(method, 'manual') IN ('stripe', 'paynow') THEN
    RETURN NEW;
  END IF;

  what := CASE TG_TABLE_NAME
    WHEN 'fiscalisation_requests'  THEN 'ZIMRA Fiscalisation (' || COALESCE(rec ->> 'period', '?') || ')'
    WHEN 'accounting_erp_requests' THEN 'Accounting & ERP (' || COALESCE(rec ->> 'period', '?') || ')'
    WHEN 'ai_insights_requests'    THEN 'AI Insights (' || COALESCE(rec ->> 'period', '?') || ')'
    WHEN 'hr_payroll_requests'     THEN 'HR & Payroll (' || COALESCE(rec ->> 'period', '?') || ')'
    WHEN 'vat_requests'            THEN 'VAT Registration (VAT no. ' || COALESCE(rec ->> 'vat_number', '—') || ')'
    WHEN 'branch_requests'         THEN (CASE WHEN rec ->> 'kind' = 'renewal' THEN 'Branch hosting renewal' ELSE 'Additional branch' END
                                        || ' — ' || COALESCE(rec ->> 'name', ''))
    ELSE TG_TABLE_NAME
  END;

  PERFORM public.queue_email(
    NEW.tenant_id,
    'new_request_admin',
    jsonb_build_object(
      'what', what,
      'method', COALESCE(method, 'manual'),
      'amount', rec ->> 'amount',
      'request_table', TG_TABLE_NAME
    )
  );
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'fiscalisation_requests', 'accounting_erp_requests', 'ai_insights_requests',
    'hr_payroll_requests', 'vat_requests', 'branch_requests'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_notify_new_request_email ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER trg_notify_new_request_email AFTER INSERT ON public.%I
       FOR EACH ROW EXECUTE FUNCTION public.notify_new_request_email()', t);
  END LOOP;
END $$;

-- ─── 5. Failed-signup alerts (signup_failures table) ─────────────
-- handle_new_user() logs unrecoverable signup errors + missing-phone
-- signups here — previously nobody was ever told.
CREATE OR REPLACE FUNCTION public.notify_signup_failure_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_email(
    NULL,
    'signup_failure_admin',
    jsonb_build_object(
      'email', NEW.email,
      'error_message', NEW.error_message,
      'name', NEW.raw_meta ->> 'name',
      'phone', NEW.raw_meta ->> 'phone',
      'business', NEW.raw_meta ->> 'business_name'
    )
  );
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_signup_failure_email ON public.signup_failures;
CREATE TRIGGER trg_notify_signup_failure_email
  AFTER INSERT ON public.signup_failures
  FOR EACH ROW EXECUTE FUNCTION public.notify_signup_failure_email();

-- ─── 6. Abandoned-signup offers (hourly) ─────────────────────────
-- Tenants who signed up but never paid (no plan_start_date, still
-- pending/active). The prospect gets a 10%-off win-back email —
-- checkout already honours trial_discount_expires_at for ANY tenant,
-- so setting it is what makes the offer real; the email just says so.
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS abandoned_notified_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.notify_abandoned_signups()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t RECORD;
BEGIN
  FOR t IN
    SELECT id FROM public.tenants
    WHERE plan_start_date IS NULL
      AND plan_type IS NULL
      AND status IN ('pending', 'active')
      AND created_at < NOW() - INTERVAL '24 hours'
      AND abandoned_notified_at IS NULL
  LOOP
    PERFORM public.queue_email(t.id, 'abandoned_signup_offer');
    PERFORM public.queue_email(t.id, 'abandoned_signup_admin');
    UPDATE public.tenants
    SET abandoned_notified_at = NOW(),
        trial_discount_expires_at = GREATEST(COALESCE(trial_discount_expires_at, NOW()), NOW() + INTERVAL '7 days')
    WHERE id = t.id;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_abandoned_signups() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_abandoned_signups() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notify-abandoned-signups') THEN
    PERFORM cron.unschedule('notify-abandoned-signups');
  END IF;
  PERFORM cron.schedule('notify-abandoned-signups', '45 * * * *', 'SELECT public.notify_abandoned_signups()');
END $$;
