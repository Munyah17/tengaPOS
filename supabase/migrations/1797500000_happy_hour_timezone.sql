-- Happy-hour window evaluation must run in the TENANT's timezone, not the
-- DB's (UTC): the client-side mirror (src/lib/happyHour.js) evaluates rules in
-- device-local time, and a 2h UTC/Harare gap meant rules were live on
-- mismatched windows -> process_checkout repriced differently than the cart
-- showed and the total-integrity check rejected the sale.
--
-- tenants.timezone is an IANA name, defaulting to the platform's market.
-- Re-emits process_checkout identical to 1797300000 except the HH window
-- check uses v_local_now (tenant tz) instead of now().

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Africa/Harare';

CREATE OR REPLACE FUNCTION public.process_checkout(p_tenant_id uuid, p_branch_id uuid, p_user_id uuid, p_receipt_no text, p_status text, p_type text, p_pos_mode text, p_subtotal numeric, p_tax numeric, p_discount numeric, p_total numeric, p_payment_method text, p_items jsonb, p_salesperson_name text DEFAULT NULL::text, p_salesperson_employee_no text DEFAULT NULL::text, p_client_ref uuid DEFAULT NULL::uuid, p_discount_auth_id uuid DEFAULT NULL::uuid, p_customer_details jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  caller_tenant UUID; caller_role TEXT; existing_order RECORD; new_order_id UUID;
  v_item JSONB; item_qty NUMERIC; item_pid UUID;
  v_order_no TEXT := p_receipt_no; v_attempt INT := 0;
  product_row RECORD; v_server_unit_price NUMERIC; v_tier JSONB;
  v_server_gross NUMERIC := 0; v_effective_discount NUMERIC; v_effective_discount_pct NUMERIC;
  v_computed_items JSONB := '[]'::jsonb;
  v_auth RECORD; v_hh NUMERIC; v_local_now TIMESTAMP;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_tenant IS NULL OR caller_tenant != p_tenant_id THEN
    RAISE EXCEPTION 'Not authorized for this tenant';
  END IF;

  -- Happy-hour windows are entered as local wall-clock times; the DB
  -- clock is UTC, so evaluate them in the tenant's own timezone or the
  -- server's active set drifts off the client's by the UTC offset
  -- (2h for Africa/Harare) and the total-integrity check rejects sales.
  v_local_now := now() AT TIME ZONE COALESCE(
    (SELECT t.timezone FROM public.tenants t WHERE t.id = p_tenant_id), 'Africa/Harare');

  -- Branch scope on the order itself: staff may only record sales against
  -- a branch they belong to. Vendors are exempt (they oversee every
  -- branch), matching branch_scope_orders/transactions. Users with no
  -- branch assignments at all (legacy rows predating the branch
  -- requirement) stay unscoped rather than being locked out of checkout.
  IF p_branch_id IS NOT NULL AND caller_role <> 'vendor'
     AND EXISTS (SELECT 1 FROM public.get_user_branch_ids())
     AND NOT (p_branch_id IN (SELECT public.get_user_branch_ids())) THEN
    RAISE EXCEPTION 'Not authorized to sell at this branch';
  END IF;

  IF p_client_ref IS NOT NULL THEN
    SELECT id, order_no INTO existing_order FROM public.orders
    WHERE tenant_id = p_tenant_id AND client_ref = p_client_ref;
  ELSE
    SELECT id, order_no INTO existing_order FROM public.orders
    WHERE tenant_id = p_tenant_id AND order_no = p_receipt_no;
  END IF;
  IF existing_order.id IS NOT NULL THEN
    RETURN jsonb_build_object('order_id', existing_order.id, 'receipt_no', existing_order.order_no, 'already_processed', true);
  END IF;

  -- Pass 1: validate qty, lock + price every catalog-linked line, decrement
  -- stock, and accumulate the trusted (server-priced) gross. Locking here
  -- (not a separate pass) means the same row lock already needed for the
  -- stock decrement is reused for pricing too -- no extra round trip.
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    item_pid := NULLIF(v_item->>'product_id', '')::UUID;
    item_qty := (v_item->>'qty')::NUMERIC;
    IF item_qty IS NULL OR item_qty <= 0 THEN
      RAISE EXCEPTION 'Invalid quantity for %', COALESCE(v_item->>'name', 'item');
    END IF;

    IF item_pid IS NOT NULL THEN
      SELECT * INTO product_row FROM public.products WHERE id = item_pid AND tenant_id = p_tenant_id FOR UPDATE;
      IF product_row.id IS NULL THEN
        RAISE EXCEPTION 'Product not found for %', COALESCE(v_item->>'name', 'item');
      END IF;

      -- The product must actually be sellable at the order's branch:
      -- its home branch, a product_branches grant for that branch, or a
      -- shared catalog item (branch_id NULL with no grants). Selling a
      -- branch-owned row under a different branch's order would drain
      -- that branch's stock while the sale reports somewhere else.
      IF p_branch_id IS NOT NULL AND NOT (
        product_row.branch_id = p_branch_id
        OR EXISTS (
          SELECT 1 FROM public.product_branches pb
          WHERE pb.product_id = item_pid AND pb.branch_id = p_branch_id
        )
        OR (
          product_row.branch_id IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM public.product_branches pb2 WHERE pb2.product_id = item_pid
          )
        )
      ) THEN
        RAISE EXCEPTION 'Product % is not stocked at this branch', COALESCE(product_row.name, 'item');
      END IF;

      -- Same "highest qualifying tier whose price is lower wins" rule as
      -- cartStore.js's tieredUnitPrice() -- ported here so Hardware Mode
      -- bulk/trade pricing isn't broken by no longer trusting the client.
      v_server_unit_price := product_row.price;
      IF jsonb_typeof(product_row.price_tiers) = 'array' THEN
        FOR v_tier IN SELECT * FROM jsonb_array_elements(product_row.price_tiers) LOOP
          IF item_qty >= (v_tier->>'min_qty')::NUMERIC AND (v_tier->>'price')::NUMERIC < v_server_unit_price THEN
            v_server_unit_price := (v_tier->>'price')::NUMERIC;
          END IF;
        END LOOP;
      END IF;

      -- Happy hour (Bar Mode): lowest matching ACTIVE rule wins — fixed
      -- `price` or `discount_pct` off the tier-resolved price. A rule can
      -- target a product, a category, or every item (both NULL). Overnight
      -- windows (end <= start, e.g. 18:00-02:00) wrap past midnight.
      SELECT MIN(CASE WHEN r.price IS NOT NULL THEN r.price
                      ELSE v_server_unit_price * (1 - r.discount_pct / 100) END)
      INTO v_hh
      FROM public.happy_hour_rules r
      WHERE r.tenant_id = p_tenant_id
        AND r.is_active
        AND (r.branch_id IS NULL OR r.branch_id = p_branch_id)
        AND EXTRACT(ISODOW FROM v_local_now) = ANY (r.days_of_week)
        AND (
          (r.end_time > r.start_time AND v_local_now::time >= r.start_time AND v_local_now::time < r.end_time)
          OR (r.end_time <= r.start_time AND (v_local_now::time >= r.start_time OR v_local_now::time < r.end_time))
        )
        AND (
          r.product_id = item_pid
          OR (r.product_id IS NULL AND r.category_id IS NULL)
          OR (r.product_id IS NULL AND r.category_id = product_row.category_id)
        );
      IF v_hh IS NOT NULL AND v_hh < v_server_unit_price THEN
        v_server_unit_price := v_hh;
      END IF;

      v_server_gross := v_server_gross + (v_server_unit_price * item_qty);

      IF NOT COALESCE(product_row.is_service, false) THEN
        UPDATE public.products
        SET stock_qty = stock_qty - item_qty, updated_at = NOW()
        WHERE id = item_pid AND stock_qty >= item_qty;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Insufficient stock for %', COALESCE(v_item->>'name', product_row.name);
        END IF;
      END IF;

      v_computed_items := v_computed_items || jsonb_build_object(
        'product_id', item_pid, 'name', v_item->>'name', 'sku', v_item->>'sku',
        'qty', item_qty, 'unit_price', v_server_unit_price,
        'discount', COALESCE((v_item->>'discount')::NUMERIC, 0),
        'total', v_server_unit_price * item_qty * (1 - COALESCE((v_item->>'discount')::NUMERIC, 0) / 100)
      );
    ELSE
      -- Ad-hoc line (no catalog row to price against, e.g. job-card
      -- labour) -- keeps the client-submitted price as-is, unchanged.
      v_server_gross := v_server_gross + (COALESCE((v_item->>'unit_price')::NUMERIC, 0) * item_qty);
      v_computed_items := v_computed_items || v_item;
    END IF;
  END LOOP;

  -- The real discount, whatever produced it (cart discount, per-item
  -- discount, or a tampered total) -- negative means the customer's being
  -- charged MORE than the true priced value, which is just as invalid.
  v_effective_discount := v_server_gross - p_total;
  IF v_effective_discount < 0 THEN
    RAISE EXCEPTION 'Total exceeds the priced value of these items';
  END IF;
  v_effective_discount_pct := CASE WHEN v_server_gross > 0 THEN (v_effective_discount / v_server_gross) * 100 ELSE 0 END;

  -- A vendor needs no one's sign-off but their own -- they're already
  -- authorize_discount_override's highest tier (able to approve up to
  -- 100%), so gating their own checkout on a second self-login is
  -- friction, not control. Every other role still goes through the gate.
  IF v_effective_discount_pct > 10 AND caller_role != 'vendor' THEN
    IF p_discount_auth_id IS NULL THEN
      RAISE EXCEPTION 'A % percent discount needs manager authorization', round(v_effective_discount_pct);
    END IF;
    SELECT * INTO v_auth FROM public.discount_authorizations
    WHERE id = p_discount_auth_id AND tenant_id = p_tenant_id AND status = 'active'
      AND expires_at > NOW() AND max_discount_pct >= v_effective_discount_pct
      AND (branch_id IS NULL OR p_branch_id IS NULL OR branch_id = p_branch_id)
    FOR UPDATE;
    IF v_auth.id IS NULL THEN
      RAISE EXCEPTION 'Discount authorization is missing, expired, or not sufficient for this discount';
    END IF;
    UPDATE public.discount_authorizations SET status = 'consumed', consumed_at = NOW() WHERE id = v_auth.id;
  END IF;

  LOOP
    BEGIN
      INSERT INTO public.orders (
        tenant_id, branch_id, served_by, order_no, client_ref, status, type, pos_mode,
        subtotal, tax_amount, discount_amount, total, salesperson_name, salesperson_employee_no,
        customer_details
      ) VALUES (
        p_tenant_id, p_branch_id, p_user_id, v_order_no, p_client_ref, p_status, p_type, p_pos_mode,
        p_subtotal, p_tax, p_discount, p_total, NULLIF(p_salesperson_name, ''), NULLIF(p_salesperson_employee_no, ''),
        p_customer_details
      )
      RETURNING id INTO new_order_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      v_attempt := v_attempt + 1;
      IF v_attempt >= 5 THEN RAISE; END IF;
      v_order_no := p_receipt_no || '-' || substring(gen_random_uuid::text, 1, 4);
    END;
  END LOOP;

  IF p_discount_auth_id IS NOT NULL THEN
    UPDATE public.discount_authorizations SET order_id = new_order_id WHERE id = p_discount_auth_id;
  END IF;

  -- Every discount needs a Vendor/Shop Manager's approval somewhere:
  -- >10% already got it before checkout (the authorization row above IS
  -- that approval, so this row is created pre-approved); <=10% hasn't
  -- been reviewed by anyone yet, so it's queued. A vendor's own discount
  -- answers to nobody, same as the gate above -- no row at all. No
  -- discount, no row either.
  IF v_effective_discount > 0 AND caller_role != 'vendor' THEN
    INSERT INTO public.order_discount_reviews (order_id, tenant_id, status, reviewed_by, reviewed_at)
    VALUES (
      new_order_id, p_tenant_id,
      CASE WHEN p_discount_auth_id IS NOT NULL THEN 'approved' ELSE 'pending' END,
      CASE WHEN p_discount_auth_id IS NOT NULL THEN v_auth.authorized_by ELSE NULL END,
      CASE WHEN p_discount_auth_id IS NOT NULL THEN v_auth.consumed_at ELSE NULL END
    );
  END IF;

  INSERT INTO public.order_items (order_id, product_id, name, sku, qty, unit_price, discount, total)
  SELECT new_order_id, NULLIF(elem->>'product_id', '')::UUID, elem->>'name', elem->>'sku',
    (elem->>'qty')::NUMERIC, (elem->>'unit_price')::NUMERIC, COALESCE((elem->>'discount')::NUMERIC, 0), (elem->>'total')::NUMERIC
  FROM jsonb_array_elements(v_computed_items) AS elem;

  INSERT INTO public.transactions (
    tenant_id, order_id, branch_id, processed_by, type, method, amount, reference, status
  ) VALUES (
    p_tenant_id, new_order_id, p_branch_id, p_user_id, 'sale', p_payment_method, p_total, v_order_no, 'completed'
  );

  RETURN jsonb_build_object('order_id', new_order_id, 'receipt_no', v_order_no, 'already_processed', false);
END;
$function$
