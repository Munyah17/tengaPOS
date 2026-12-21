-- Sales-ledger integrity: detect and repair duplicate/double transactions.
--
-- Duplicates happen when a checkout writes more 'sale' legs than an order's
-- total covers (pre-idempotency retry storms, or any future path that
-- double-inserts). Reports/dashboards sum completed sale legs, so extra
-- legs inflate revenue and order counts until they are corrected.
--
-- audit_sales_ledger  — read-only scan, returns the anomalies.
-- repair_sales_ledger — vendor-only: surplus legs get status='corrected'
--                       (never deleted -- the row stays for audit, and every
--                       report/dashboard filters status='completed' so it
--                       drops out of all sums). Idempotent; re-running after
--                       a clean state is a no-op. Writes tenant_activity_log.

CREATE OR REPLACE FUNCTION public.audit_sales_ledger(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  caller_tenant UUID; caller_role TEXT; v_issues jsonb;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR (NOT public.is_super_admin() AND (caller_tenant != p_tenant_id
     OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor'))) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT COALESCE(jsonb_agg(issue ORDER BY issue->>'order_no'), '[]'::jsonb) INTO v_issues
  FROM (
    -- Leg-level duplicates / over-tendered orders: completed 'sale' legs
    -- exceed the order total. The surplus legs are listed so the vendor can
    -- see exactly what a repair would flag.
    SELECT jsonb_build_object(
      'kind', 'over_tendered',
      'order_id', o.id, 'order_no', o.order_no, 'order_date', o.created_at,
      'order_status', o.status, 'total', o.total,
      'tendered', legs.tendered, 'excess', legs.tendered - o.total,
      'legs', legs.legs
    ) AS issue
    FROM public.orders o
    JOIN (
      SELECT t.order_id, SUM(t.amount) AS tendered,
             jsonb_agg(jsonb_build_object('id', t.id, 'method', t.method, 'amount', t.amount, 'at', t.created_at) ORDER BY t.created_at) AS legs
      FROM public.transactions t
      WHERE t.type = 'sale' AND t.status = 'completed'
      GROUP BY t.order_id
    ) legs ON legs.order_id = o.id
    WHERE o.tenant_id = p_tenant_id
      AND o.status IS DISTINCT FROM 'cancelled'
      AND legs.tendered - o.total > 0.005

    UNION ALL

    -- Under-tendered orders: an order whose completed legs do not cover its
    -- total (a future regression path -- detection only, no auto-repair,
    -- because how to fix it is a business decision).
    SELECT jsonb_build_object(
      'kind', 'under_tendered',
      'order_id', o.id, 'order_no', o.order_no, 'order_date', o.created_at,
      'order_status', o.status, 'total', o.total,
      'tendered', COALESCE(legs.tendered, 0), 'excess', COALESCE(legs.tendered, 0) - o.total
    ) AS issue
    FROM public.orders o
    LEFT JOIN (
      SELECT t.order_id, SUM(t.amount) AS tendered
      FROM public.transactions t
      WHERE t.type = 'sale' AND t.status = 'completed'
      GROUP BY t.order_id
    ) legs ON legs.order_id = o.id
    WHERE o.tenant_id = p_tenant_id
      AND o.status IS DISTINCT FROM 'cancelled'
      AND o.total - COALESCE(legs.tendered, 0) > 0.005
  ) s;

  RETURN jsonb_build_object('issues', COALESCE(v_issues, '[]'::jsonb));
END;
$function$;

CREATE OR REPLACE FUNCTION public.repair_sales_ledger(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  caller_tenant UUID; caller_role TEXT;
  v_order RECORD; v_leg RECORD; v_kept NUMERIC; v_flagged INT;
  v_fixed INT := 0; v_flagged_total INT := 0; v_unfixable INT := 0;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR (NOT public.is_super_admin() AND (caller_tenant != p_tenant_id
     OR caller_role != 'vendor')) THEN
    RAISE EXCEPTION 'Only the Vendor can repair the sales ledger';
  END IF;

  FOR v_order IN
    SELECT o.id, o.order_no, o.total, SUM(t.amount) AS tendered
    FROM public.orders o
    JOIN public.transactions t ON t.order_id = o.id AND t.type = 'sale' AND t.status = 'completed'
    WHERE o.tenant_id = p_tenant_id AND o.status IS DISTINCT FROM 'cancelled'
    GROUP BY o.id, o.order_no, o.total
    HAVING SUM(t.amount) - o.total > 0.005
  LOOP
    -- Walk legs oldest-first; keep everything needed to cover the total,
    -- flag the surplus as 'corrected'. A single leg that alone exceeds the
    -- total can't be split -- skip it for manual review.
    v_kept := 0; v_flagged := 0;
    FOR v_leg IN
      SELECT t.id, t.amount
      FROM public.transactions t
      WHERE t.order_id = v_order.id AND t.type = 'sale' AND t.status = 'completed'
      ORDER BY t.created_at, t.id
    LOOP
      IF v_kept + v_leg.amount <= v_order.total + 0.005 THEN
        v_kept := v_kept + v_leg.amount;
      ELSE
        UPDATE public.transactions
        SET status = 'corrected', notes = COALESCE(notes || ' | ', '') || 'Duplicate leg flagged by ledger repair'
        WHERE id = v_leg.id;
        v_flagged := v_flagged + 1;
      END IF;
    END LOOP;

    IF v_flagged > 0 THEN
      v_fixed := v_fixed + 1; v_flagged_total := v_flagged_total + v_flagged;
      INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
      VALUES (p_tenant_id, auth.uid(), 'ledger_repair',
        jsonb_build_object('order_no', v_order.order_no, 'flagged_legs', v_flagged,
                           'tendered_before', v_order.tendered, 'total', v_order.total));
    ELSE
      v_unfixable := v_unfixable + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('orders_repaired', v_fixed, 'legs_flagged', v_flagged_total, 'orders_needing_review', v_unfixable);
END;
$function$;
