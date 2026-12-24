-- Privileged RPCs that let callers with NO role straight through.
--
-- `IF caller_role NOT IN ('super_admin','admin')` evaluates to NULL -- not
-- true -- when the caller has no app_users row, so the RAISE never fired.
-- Any signed-in shop user, or anyone holding the public anon key, could
-- grant a free trial or mark a signup/platform invoice as paid in cash.
-- close_bar_tab had the same hole in its tenant check (Dec 2026 audit).
-- Always test for NULL explicitly in these guards.
--
-- Bodies are the live definitions with only the guard line changed.
-- CREATE OR REPLACE keeps the existing grants.

CREATE OR REPLACE FUNCTION public.close_bar_tab(p_tab_id uuid, p_order_id uuid, p_closed_by uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tab RECORD;
  caller_tenant UUID;
BEGIN
  SELECT tenant_id INTO caller_tenant FROM public.users WHERE id = auth.uid();

  SELECT * INTO v_tab FROM public.bar_tabs WHERE id = p_tab_id FOR UPDATE;
  IF v_tab.id IS NULL THEN RAISE EXCEPTION 'Tab not found'; END IF;
  IF v_tab.tenant_id IS DISTINCT FROM caller_tenant THEN RAISE EXCEPTION 'Not authorized for this tenant'; END IF;
  IF v_tab.status != 'open' THEN
    RETURN jsonb_build_object('status', v_tab.status, 'order_id', v_tab.order_id, 'already_closed', true);
  END IF;

  UPDATE public.bar_tabs
  SET status = 'closed', order_id = p_order_id, closed_by = p_closed_by,
      closed_at = now(), updated_at = now()
  WHERE id = p_tab_id;

  RETURN jsonb_build_object('status', 'closed', 'order_id', p_order_id, 'already_closed', false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_cash_signup(p_checkout_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  caller_role TEXT;
  checkout RECORD;
  months INT;
  now_ts TIMESTAMPTZ := NOW();
  renewal TIMESTAMPTZ;
  months_map JSONB := '{"byod_monthly":1,"standard_plan":6,"pro_package":6,"business":6,"enterprise":6}'::jsonb;
BEGIN
  SELECT role INTO caller_role FROM public.app_users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('super_admin', 'admin') THEN
    RAISE EXCEPTION 'Only platform staff can confirm cash payments';
  END IF;

  SELECT * INTO checkout FROM public.signup_checkouts WHERE id = p_checkout_id AND status = 'pending_cash';
  IF checkout.id IS NULL THEN
    RAISE EXCEPTION 'No pending cash request found';
  END IF;

  months := COALESCE((months_map->>checkout.plan_type)::int, 6);
  renewal := now_ts + (months || ' months')::interval;

  UPDATE public.tenants SET
    status = 'active',
    plan_type = checkout.plan_type,
    plan_start_date = now_ts,
    next_renewal_date = renewal,
    approved_at = now_ts,
    approved_by = auth.uid()
  WHERE id = checkout.tenant_id;

  UPDATE public.signup_checkouts SET status = 'paid', updated_at = now_ts WHERE id = checkout.id;

  INSERT INTO public.subscription_payments (tenant_id, checkout_id, provider, plan_type, amount, currency)
  VALUES (checkout.tenant_id, checkout.id, 'cash', checkout.plan_type, checkout.amount, checkout.currency);

  INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, details)
  VALUES (auth.uid(), 'subscription_paid_cash', 'tenant', checkout.tenant_id,
    jsonb_build_object('plan_type', checkout.plan_type, 'reference', checkout.reference));
END;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_platform_invoice_cash_payment(p_invoice_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  caller_role TEXT; inv RECORD;
BEGIN
  SELECT role INTO caller_role FROM public.app_users WHERE id = auth.uid() AND is_active = true;
  IF caller_role IS NULL OR caller_role NOT IN ('super_admin', 'admin') THEN
    RAISE EXCEPTION 'Only platform staff can confirm payments';
  END IF;

  SELECT * INTO inv FROM public.platform_invoices WHERE id = p_invoice_id AND status IN ('sent', 'overdue') FOR UPDATE;
  IF inv.id IS NULL THEN RAISE EXCEPTION 'No payable invoice found'; END IF;

  UPDATE public.platform_invoices SET status = 'paid', paid_at = NOW(), updated_at = NOW() WHERE id = inv.id;

  INSERT INTO public.subscription_payments (tenant_id, platform_invoice_id, provider, plan_type, amount, currency)
  VALUES (inv.tenant_id, inv.id, 'cash', 'platform_invoice', inv.amount, inv.currency);

  INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, details)
  VALUES (auth.uid(), 'platform_invoice_paid_cash', 'platform_invoice', inv.id,
    jsonb_build_object('tenant_id', inv.tenant_id, 'amount', inv.amount));
END;
$function$;

CREATE OR REPLACE FUNCTION public.grant_free_trial(p_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  caller_role TEXT;
  t RECORD;
BEGIN
  SELECT role INTO caller_role FROM public.app_users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('super_admin', 'admin') THEN
    RAISE EXCEPTION 'Only platform staff can grant a free trial';
  END IF;

  SELECT * INTO t FROM public.tenants WHERE id = p_tenant_id;
  IF t.plan_start_date IS NOT NULL THEN
    RAISE EXCEPTION 'This business already has an active plan';
  END IF;
  IF t.trial_ends_at IS NOT NULL THEN
    RAISE EXCEPTION 'The free trial has already been used for this business';
  END IF;

  UPDATE public.tenants SET status = 'active', trial_ends_at = NOW() + INTERVAL '7 days' WHERE id = p_tenant_id;

  INSERT INTO public.audit_logs (actor_id, action, target_type, target_id, details)
  VALUES (auth.uid(), 'trial_granted_by_admin', 'tenant', p_tenant_id, jsonb_build_object('tenant_name', t.name));
END;
$function$;

-- Backend-only functions with no caller check, callable by anyone through
-- the default PUBLIC grant. The first two are used by the desktop-license
-- edge function (service_role), the third by pg_cron (postgres).
REVOKE EXECUTE ON FUNCTION public.consume_activation_code(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.flag_device(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notify_expired_trials() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_activation_code(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.flag_device(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.notify_expired_trials() TO service_role;

-- The admin Notifications page calls this one, so signed-in users keep it.
REVOKE EXECUTE ON FUNCTION public.create_renewal_notifications() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_renewal_notifications() TO authenticated, service_role;

-- 1798400000 kept the 19-argument process_checkout as a pass-through for
-- tills running a bundle cached before p_sold_at existed, assuming PostgREST
-- would prefer it. It doesn't: it refuses to choose (PGRST203), so those
-- tills could not check out at all. The 20-argument version defaults
-- p_sold_at, so on its own it serves both old and new clients.
DROP FUNCTION IF EXISTS public.process_checkout(uuid, uuid, uuid, text, text, text, text, numeric, numeric, numeric, numeric, text, jsonb, text, text, uuid, uuid, jsonb, jsonb);

-- Exact duplicate of idx_order_items_order, added by 1799210000.
DROP INDEX IF EXISTS public.idx_order_items_order_id;

NOTIFY pgrst, 'reload schema';
