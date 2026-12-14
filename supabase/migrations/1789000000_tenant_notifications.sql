-- Tenant-facing notification coverage: the events vendors actually ask
-- about ("did the money land?", "is my till short?", "what's running
-- out?") were silent -- only the in-app bell knew, and only while the
-- app was open. Every path below lands in email_outbox via queue_email,
-- the same drain -> send-tenant-email pipeline every other tenant email
-- uses, so there is one sender, one recipient resolution (vendor role),
-- and one delivery log.
--
--   * payment received   -> subscription_payments INSERT (covers plans,
--                           add-ons, branches, cloud access, backups,
--                           API wallet top-ups -- all land there)
--   * payment failed     -> signup_checkouts -> 'cancelled'/'failed'/
--                           'expired' transition (ops already got an
--                           alert; the vendor heard nothing)
--   * invoice paid       -> invoice_payments INSERT (AR money coming in)
--   * cash-up discrepancy-> close_cash_up() gains a queue_email call on
--                           the flagged path (was activity-log only)
--   * low stock          -> daily 08:10 digest cron, one email per
--                           tenant listing every item at/below threshold
--                           (per-event mail would be a firehose)
--   * config approvals   -> second daily run of pending-change-reminders
--                           at 19:05 -- the ~36h nudge before the 48h
--                           auto-revert, copy already says "reverts in
--                           Xh" so it stays accurate run to run

-- Shared helper: WhatsApp leg of every money alert below. Looks up the
-- tenant vendor's phone and fires send-whatsapp-notification through
-- net.http_post with the vault service key, the exact pattern
-- notify_support_ticket() already uses. The function no-ops gracefully
-- until WhatsApp is configured and each Meta template is approved, so
-- these calls are safe to ship before either is true.
CREATE OR REPLACE FUNCTION public.notify_vendor_whatsapp(
  p_tenant_id UUID,
  p_template  TEXT,
  p_params    JSONB DEFAULT '[]'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  service_key TEXT;
  vendor_phone TEXT;
BEGIN
  SELECT phone INTO vendor_phone FROM public.users
  WHERE tenant_id = p_tenant_id AND role = 'vendor' AND phone IS NOT NULL AND phone <> ''
  ORDER BY created_at ASC
  LIMIT 1;
  IF vendor_phone IS NULL THEN RETURN; END IF;

  SELECT decrypted_secret INTO service_key FROM vault.decrypted_secrets WHERE name = 'service_role_key';
  IF service_key IS NULL THEN RETURN; END IF;

  PERFORM net.http_post(
    url := 'https://ajxephsnqdepupxkvlji.supabase.co/functions/v1/send-whatsapp-notification',
    headers := jsonb_build_object('Authorization', 'Bearer ' || service_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object('phone', vendor_phone, 'template', p_template, 'template_params', COALESCE(p_params, '[]'::jsonb))
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_vendor_whatsapp(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- ─── 1. Payment received ─────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.notify_payment_received()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_email(NEW.tenant_id, 'payment_received', jsonb_build_object(
    'amount',      NEW.amount,
    'currency',    NEW.currency,
    'plan_type',   NEW.plan_type,
    'provider',    NEW.provider,
    'provider_ref', NEW.provider_ref,
    'paid_at',     NEW.paid_at
  ));
  PERFORM public.notify_vendor_whatsapp(NEW.tenant_id, 'payment_received', jsonb_build_array(
    COALESCE(NEW.currency, '$') || NEW.amount::text,
    COALESCE(NEW.plan_type, 'payment')
  ));
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_payment_received() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_payment_received ON public.subscription_payments;
CREATE TRIGGER trg_notify_payment_received
  AFTER INSERT ON public.subscription_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_payment_received();

-- ─── 2. Invoice paid (tenant's own AR) ───────────────────────────

CREATE OR REPLACE FUNCTION public.notify_invoice_paid()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_email(NEW.tenant_id, 'invoice_paid', jsonb_build_object(
    'amount',     NEW.amount,
    'method',     NEW.method,
    'paid_at',    NEW.paid_at,
    'document_id', NEW.document_id
  ));
  PERFORM public.notify_vendor_whatsapp(NEW.tenant_id, 'invoice_paid', jsonb_build_array(
    NEW.amount::text,
    COALESCE(NEW.method, 'payment')
  ));
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_invoice_paid() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_invoice_paid ON public.invoice_payments;
CREATE TRIGGER trg_notify_invoice_paid
  AFTER INSERT ON public.invoice_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_invoice_paid();

-- ─── 3. Payment failed ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.notify_checkout_failed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status IN ('cancelled', 'failed', 'expired')
     AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM public.queue_email(NEW.tenant_id, 'payment_failed', jsonb_build_object(
      'amount',    NEW.amount,
      'currency',  NEW.currency,
      'plan_type', NEW.plan_type,
      'provider',  NEW.provider,
      'status',    NEW.status
    ));
    PERFORM public.notify_vendor_whatsapp(NEW.tenant_id, 'payment_failed', jsonb_build_array(
      COALESCE(NEW.plan_type, 'checkout'),
      COALESCE(NEW.currency, '$') || NEW.amount::text
    ));
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_checkout_failed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_checkout_failed ON public.signup_checkouts;
CREATE TRIGGER trg_notify_checkout_failed
  AFTER UPDATE OF status ON public.signup_checkouts
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_checkout_failed();

-- ─── 4. Cash-up discrepancy -> email the vendor ──────────────────
-- Same body as 1786130000_cash_up.sql plus a queue_email on the flagged
-- path. Recreated in full so this file is the single place the function
-- is defined from here on.

CREATE OR REPLACE FUNCTION public.close_cash_up(p_cash_up_id UUID, p_counted_cash NUMERIC, p_notes TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row RECORD; v_cash_sales NUMERIC; v_refunds NUMERIC; v_expected NUMERIC; v_discrepancy NUMERIC; v_flagged BOOLEAN;
BEGIN
  SELECT * INTO v_row FROM public.cash_ups
  WHERE id = p_cash_up_id AND tenant_id = get_user_tenant_id() AND status = 'open'
  FOR UPDATE;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'Cash-up not found or already closed'; END IF;
  IF p_counted_cash IS NULL OR p_counted_cash < 0 THEN RAISE EXCEPTION 'Counted cash cannot be negative'; END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_cash_sales FROM public.transactions
  WHERE tenant_id = v_row.tenant_id AND status = 'completed' AND type = 'sale' AND method = 'cash'
    AND created_at >= v_row.opened_at
    AND (v_row.branch_id IS NULL OR branch_id = v_row.branch_id);

  SELECT COALESCE(SUM(ABS(amount)), 0) INTO v_refunds FROM public.transactions
  WHERE tenant_id = v_row.tenant_id AND status = 'completed' AND type = 'refund'
    AND created_at >= v_row.opened_at
    AND (v_row.branch_id IS NULL OR branch_id = v_row.branch_id);

  v_expected := v_row.opening_float + v_cash_sales - v_refunds;
  v_discrepancy := p_counted_cash - v_expected;
  v_flagged := ABS(v_discrepancy) > GREATEST(5, v_expected * 0.03);

  UPDATE public.cash_ups
  SET status = 'closed', closed_by = auth.uid(), closed_at = NOW(),
      counted_cash = p_counted_cash, expected_cash = v_expected,
      discrepancy = v_discrepancy, discrepancy_flagged = v_flagged, notes = p_notes
  WHERE id = p_cash_up_id;

  IF v_flagged THEN
    INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
    VALUES (v_row.tenant_id, auth.uid(), 'cash_up_discrepancy', jsonb_build_object(
      'cash_up_id', p_cash_up_id, 'expected_cash', v_expected, 'counted_cash', p_counted_cash, 'discrepancy', v_discrepancy
    ));

    PERFORM public.queue_email(v_row.tenant_id, 'cashup_discrepancy', jsonb_build_object(
      'expected_cash', v_expected,
      'counted_cash', p_counted_cash,
      'discrepancy', v_discrepancy,
      'branch_id', v_row.branch_id
    ));
    PERFORM public.notify_vendor_whatsapp(v_row.tenant_id, 'cashup_discrepancy', jsonb_build_array(
      v_discrepancy::text,
      v_expected::text
    ));
  END IF;

  RETURN jsonb_build_object('expected_cash', v_expected, 'discrepancy', v_discrepancy, 'flagged', v_flagged);
END;
$$;
GRANT EXECUTE ON FUNCTION public.close_cash_up(UUID, NUMERIC, TEXT) TO authenticated;

-- ─── 5. Low-stock daily digest ───────────────────────────────────

CREATE OR REPLACE FUNCTION public.notify_low_stock_digest()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t     RECORD;
  lines TEXT;
  n     INT;
BEGIN
  FOR t IN
    SELECT tenant_id,
           COUNT(*) AS item_count,
           STRING_AGG(name || ' (' || stock_qty || ' left)', E'\n' ORDER BY stock_qty ASC) AS item_lines
    FROM (
      SELECT p.tenant_id, p.name, p.stock_qty
      FROM public.products p
      JOIN public.tenants tn ON tn.id = p.tenant_id AND tn.status = 'active'
      WHERE p.is_active
        AND p.stock_qty <= COALESCE(p.low_stock_threshold, 10)
      ORDER BY p.tenant_id, p.stock_qty ASC
      LIMIT 400
    ) s
    GROUP BY tenant_id
  LOOP
    lines := t.item_lines;
    n := t.item_count;
    -- Keep the mail readable: first 15 items + a count of the rest.
    IF n > 15 THEN
      lines := (SELECT STRING_AGG(item, E'\n') FROM (
                  SELECT item FROM (
                    SELECT row_number() OVER () AS rn, item
                    FROM regexp_split_to_table(t.item_lines, E'\n') AS item
                  ) numbered WHERE rn <= 15
                ) capped)
               || E'\n- and ' || (n - 15) || ' more';
    END IF;
    PERFORM public.queue_email(t.tenant_id, 'low_stock_digest', jsonb_build_object(
      'count', n,
      'lines', lines
    ));
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.notify_low_stock_digest() FROM PUBLIC, anon, authenticated;

-- ─── 6. Cron jobs ────────────────────────────────────────────────

DO $$
DECLARE
  service_key TEXT;
BEGIN
  SELECT decrypted_secret INTO service_key
  FROM vault.decrypted_secrets WHERE name = 'service_role_key';
  IF service_key IS NULL THEN
    RAISE NOTICE 'service_role_key not in vault; notification crons not scheduled';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'low-stock-digest') THEN
    PERFORM cron.unschedule('low-stock-digest');
  END IF;
  PERFORM cron.schedule(
    'low-stock-digest',
    '10 8 * * *',
    'SELECT public.notify_low_stock_digest()'
  );

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'pending-change-reminders-evening') THEN
    PERFORM cron.unschedule('pending-change-reminders-evening');
  END IF;
  PERFORM cron.schedule(
    'pending-change-reminders-evening',
    '5 19 * * *',
    format(
      'SELECT net.http_post(url := %L, headers := %L::jsonb, body := %L::jsonb) AS request_id',
      'https://ajxephsnqdepupxkvlji.supabase.co/functions/v1/send-tenant-email',
      jsonb_build_object('Authorization', 'Bearer ' || service_key, 'Content-Type', 'application/json')::text,
      '{"mode":"daily_digest"}'
    )
  );
END;
$$;
