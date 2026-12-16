-- Bar Mode: tabs, happy-hour pricing, cover/door charge, table service.
--
-- bar_tabs / bar_tab_items — server-side tab state so every till sees the
-- same open tabs. Items accumulate during the night; the tab converts to a
-- normal order through process_checkout at close (same stock/fiscal/
-- idempotency path as any sale — client_ref = tab id makes retries safe).
-- Stock is decremented at CLOSE, not at pour — by design in v1: a tab is a
-- running promise, not a reservation.
--
-- happy_hour_rules — repriced SERVER-SIDE inside process_checkout (client
-- prices are never trusted — a client-side HH discount would trip the
-- >10% authorization gate, and a hand-set discount is auditable in a way a
-- promo price shouldn't need).
--
-- products.is_entry_fee — cover/door charge flag; a service product (no
-- stock) sold through normal checkout so it fiscalises like any sale.
--
-- bar_tabs.table_no — the table a tab belongs to (bar table service).

CREATE TABLE IF NOT EXISTS public.bar_tabs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id   UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,                  -- patron label: "Tafadzwa", "Round table", …
  table_no    TEXT,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','voided')),
  opened_by   UUID,
  closed_by   UUID,
  order_id    UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS bar_tabs_open_idx ON public.bar_tabs (tenant_id, branch_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS public.bar_tab_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  tab_id      UUID NOT NULL REFERENCES public.bar_tabs(id) ON DELETE CASCADE,
  product_id  UUID REFERENCES public.products(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,                  -- snapshot for display if the product is later edited/deleted
  qty         NUMERIC NOT NULL CHECK (qty > 0),
  added_by    UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bar_tab_items_tab_idx ON public.bar_tab_items (tab_id);

CREATE TABLE IF NOT EXISTS public.happy_hour_rules (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id    UUID REFERENCES public.branches(id) ON DELETE CASCADE, -- NULL = all branches
  name         TEXT,
  -- null product + null category = applies to every product
  product_id   UUID REFERENCES public.products(id) ON DELETE CASCADE,
  category_id  UUID REFERENCES public.categories(id) ON DELETE CASCADE,
  -- ISODOW: 1=Mon .. 7=Sun
  days_of_week INT[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}',
  start_time   TIME NOT NULL,
  end_time     TIME NOT NULL,
  -- exactly one of the two pricing modes must be set
  price        NUMERIC CHECK (price IS NULL OR price >= 0),
  discount_pct NUMERIC CHECK (discount_pct IS NULL OR (discount_pct > 0 AND discount_pct < 100)),
  is_active    BOOLEAN NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (price IS NOT NULL OR discount_pct IS NOT NULL),
  CHECK (product_id IS NULL OR category_id IS NULL)  -- target one thing, not both
);
CREATE INDEX IF NOT EXISTS happy_hour_rules_lookup_idx
  ON public.happy_hour_rules (tenant_id, branch_id, product_id, category_id) WHERE is_active;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS is_entry_fee BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.bar_tabs       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bar_tab_items  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.happy_hour_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_read_bar_tabs" ON public.bar_tabs;
CREATE POLICY "tenant_read_bar_tabs" ON public.bar_tabs FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));
DROP POLICY IF EXISTS "app_users_manage_bar_tabs" ON public.bar_tabs;
CREATE POLICY "app_users_manage_bar_tabs" ON public.bar_tabs FOR ALL
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());

DROP POLICY IF EXISTS "tenant_read_bar_tab_items" ON public.bar_tab_items;
CREATE POLICY "tenant_read_bar_tab_items" ON public.bar_tab_items FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));
DROP POLICY IF EXISTS "app_users_manage_bar_tab_items" ON public.bar_tab_items;
CREATE POLICY "app_users_manage_bar_tab_items" ON public.bar_tab_items FOR ALL
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());

DROP POLICY IF EXISTS "tenant_read_happy_hour_rules" ON public.happy_hour_rules;
CREATE POLICY "tenant_read_happy_hour_rules" ON public.happy_hour_rules FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));
DROP POLICY IF EXISTS "app_users_manage_happy_hour_rules" ON public.happy_hour_rules;
CREATE POLICY "app_users_manage_happy_hour_rules" ON public.happy_hour_rules FOR ALL
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());

-- ─── close_bar_tab ─────────────────────────────────────────────────────────
-- Stamps a tab closed against a completed order. The sale itself already ran
-- through process_checkout on the client (client_ref = tab id → retries
-- resolve to the same order, never a duplicate). This just links it.
CREATE OR REPLACE FUNCTION public.close_bar_tab(
  p_tab_id UUID, p_order_id UUID, p_closed_by UUID
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_tab RECORD;
  caller_tenant UUID;
BEGIN
  SELECT tenant_id INTO caller_tenant FROM public.users WHERE id = auth.uid();

  SELECT * INTO v_tab FROM public.bar_tabs WHERE id = p_tab_id FOR UPDATE;
  IF v_tab.id IS NULL THEN RAISE EXCEPTION 'Tab not found'; END IF;
  IF v_tab.tenant_id != caller_tenant THEN RAISE EXCEPTION 'Not authorized for this tenant'; END IF;
  IF v_tab.status != 'open' THEN
    RETURN jsonb_build_object('status', v_tab.status, 'order_id', v_tab.order_id, 'already_closed', true);
  END IF;

  UPDATE public.bar_tabs
  SET status = 'closed', order_id = p_order_id, closed_by = p_closed_by,
      closed_at = now(), updated_at = now()
  WHERE id = p_tab_id;

  RETURN jsonb_build_object('status', 'closed', 'order_id', p_order_id, 'already_closed', false);
END;
$$;
GRANT EXECUTE ON FUNCTION public.close_bar_tab(UUID, UUID, UUID) TO authenticated;

-- ─── process_checkout: happy-hour repricing ────────────────────────────────
-- Identical to the branch-scope version except the inserted block between
-- tier pricing and gross accumulation: for bar tenants, an active
-- happy_hour_rules row reprices the line server-side — lowest matching
-- fixed/discounted price wins.
CREATE OR REPLACE FUNCTION public.process_checkout(
  p_tenant_id UUID, p_branch_id UUID, p_user_id UUID, p_receipt_no TEXT,
  p_status TEXT, p_type TEXT, p_pos_mode TEXT, p_subtotal NUMERIC, p_tax NUMERIC,
  p_discount NUMERIC, p_total NUMERIC, p_payment_method TEXT, p_items JSONB,
  p_salesperson_name TEXT DEFAULT NULL, p_salesperson_employee_no TEXT DEFAULT NULL,
  p_client_ref UUID DEFAULT NULL, p_discount_auth_id UUID DEFAULT NULL,
  p_customer_details JSONB DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; existing_order RECORD; new_order_id UUID;
  v_item JSONB; item_qty NUMERIC; item_pid UUID;
  v_order_no TEXT := p_receipt_no; v_attempt INT := 0;
  product_row RECORD; v_server_unit_price NUMERIC; v_tier JSONB;
  v_server_gross NUMERIC := 0; v_effective_discount NUMERIC; v_effective_discount_pct NUMERIC;
  v_computed_items JSONB := '[]'::jsonb;
  v_auth RECORD; v_hh NUMERIC;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_tenant IS NULL OR caller_tenant != p_tenant_id THEN
    RAISE EXCEPTION 'Not authorized for this tenant';
  END IF;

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
        AND EXTRACT(ISODOW FROM now()) = ANY (r.days_of_week)
        AND (
          (r.end_time > r.start_time AND now()::time >= r.start_time AND now()::time < r.end_time)
          OR (r.end_time <= r.start_time AND (now()::time >= r.start_time OR now()::time < r.end_time))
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
$$;
GRANT EXECUTE ON FUNCTION public.process_checkout(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, JSONB, TEXT, TEXT, UUID, UUID, JSONB) TO authenticated;
