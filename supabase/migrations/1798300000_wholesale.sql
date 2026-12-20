-- =====================================================================
-- Wholesale Mode: the distribution/trade layer for tenants that buy bulk
-- and sell bulk.
--
--   1. Pack selling        -- products.pack_size/pack_price/pack_label:
--                             "1 case = 24 units at $X", stock drains in
--                             base units server-side.
--   2. Trade price lists   -- price_lists + price_list_items; a customer
--                             on a list pays list prices at the till.
--   3. Credit accounts     -- customers.credit_limit; orders carry
--                             customer_id/payment_status/amount_paid and
--                             customer_payments settle them FIFO.
--
-- process_checkout is re-emitted with pack/price-list/account handling
-- injected; every other line is verbatim from 1798200000. No new params —
-- customer context rides inside the existing p_customer_details jsonb, so
-- no overload is created.
-- =====================================================================

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS pack_size  NUMERIC,
  ADD COLUMN IF NOT EXISTS pack_price NUMERIC,
  ADD COLUMN IF NOT EXISTS pack_label TEXT;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS credit_limit NUMERIC;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS customer_id    UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'paid',
  ADD COLUMN IF NOT EXISTS amount_paid    NUMERIC NOT NULL DEFAULT 0;

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS pack_size  NUMERIC,
  ADD COLUMN IF NOT EXISTS pack_label TEXT;

-- Historical orders were all fully tendered — backfill so account math
-- (total - amount_paid) doesn't read them as debt.
UPDATE public.orders SET amount_paid = total WHERE payment_status = 'paid' AND amount_paid = 0;

-- ─── Trade price lists ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.price_lists (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS public.price_list_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  price_list_id UUID NOT NULL REFERENCES public.price_lists(id) ON DELETE CASCADE,
  product_id    UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  price         NUMERIC,           -- per-unit price; NULL keeps the catalogue price
  pack_price    NUMERIC,           -- per-pack price; NULL keeps the product's pack_price
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (price_list_id, product_id)
);

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS price_list_id UUID REFERENCES public.price_lists(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_price_list_items_list    ON public.price_list_items(price_list_id);
CREATE INDEX IF NOT EXISTS idx_price_list_items_product ON public.price_list_items(product_id);
CREATE INDEX IF NOT EXISTS idx_customers_price_list     ON public.customers(price_list_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer_unpaid   ON public.orders(customer_id) WHERE payment_status <> 'paid';

-- ─── Trade account payments ──────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.customer_payments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id   UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  amount      NUMERIC NOT NULL,
  method      TEXT NOT NULL DEFAULT 'cash',
  note        TEXT,
  paid_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by  UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_payments_customer ON public.customer_payments(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_payments_tenant   ON public.customer_payments(tenant_id, paid_at DESC);

ALTER TABLE public.price_lists        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_list_items   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_payments  ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['price_lists','price_list_items','customer_payments'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "%s_staff" ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL
         USING (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY[''vendor'', ''shop_manager'', ''supervisor'', ''cashier'', ''shop_assistant'']))
         WITH CHECK (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY[''vendor'', ''shop_manager'', ''supervisor'', ''cashier'', ''shop_assistant'']))',
      t || '_staff', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.process_checkout(p_tenant_id uuid, p_branch_id uuid, p_user_id uuid, p_receipt_no text, p_status text, p_type text, p_pos_mode text, p_subtotal numeric, p_tax numeric, p_discount numeric, p_total numeric, p_payment_method text, p_items jsonb, p_salesperson_name text DEFAULT NULL::text, p_salesperson_employee_no text DEFAULT NULL::text, p_client_ref uuid DEFAULT NULL::uuid, p_discount_auth_id uuid DEFAULT NULL::uuid, p_customer_details jsonb DEFAULT NULL::jsonb, p_payments jsonb DEFAULT NULL::jsonb)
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
  v_deposit NUMERIC; v_comp RECORD; v_pay_sum NUMERIC; v_variant JSONB;
  v_customer_id UUID; v_price_list_id UUID; v_credit_limit NUMERIC;
  v_sale_type TEXT; v_pack JSONB; v_pl RECORD; v_outstanding NUMERIC;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_tenant IS NULL OR caller_tenant != p_tenant_id THEN
    RAISE EXCEPTION 'Not authorized for this tenant';
  END IF;

  -- Wholesale Mode: the trade customer on this sale drives the price list,
  -- the account-sale flag and the credit check. The list comes from the
  -- customer's own row (or a verified tenant list sent ad hoc) -- never
  -- trust a list id the request invented for another tenant.
  v_customer_id := NULLIF(p_customer_details->>'customer_id', '')::UUID;
  v_price_list_id := NULLIF(p_customer_details->>'price_list_id', '')::UUID;
  v_sale_type := NULLIF(p_customer_details->>'sale_type', '');
  IF v_customer_id IS NOT NULL THEN
    SELECT c.price_list_id, c.credit_limit INTO v_price_list_id, v_credit_limit
    FROM public.customers c WHERE c.id = v_customer_id AND c.tenant_id = p_tenant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown customer for this tenant'; END IF;
  ELSIF v_price_list_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.price_lists pl WHERE pl.id = v_price_list_id AND pl.tenant_id = p_tenant_id
  ) THEN
    RAISE EXCEPTION 'Unknown price list for this tenant';
  END IF;
  IF v_sale_type = 'account' AND v_customer_id IS NULL THEN
    RAISE EXCEPTION 'An on-account sale needs a trade customer';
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

      -- VIP/member price (Bar Mode): on a VIP-flagged tab or sale the
      -- product's vip_price beats every resolved price above — same "lowest
      -- wins" shape as tiers and happy hour, so it stacks harmlessly.
      IF COALESCE(p_customer_details->>'is_vip', 'false') = 'true'
         AND product_row.vip_price IS NOT NULL
         AND product_row.vip_price < v_server_unit_price THEN
        v_server_unit_price := product_row.vip_price;
      END IF;

      -- Pour-size variant (bar mode): the client sends only the label;
      -- price, bottle link and measure all resolve from the product's own
      -- pour_variants, so a tampered request can't invent a price. A
      -- variant is effectively its own SKU — it bypasses tier/happy-hour/
      -- VIP pricing, and a poured drink carries no bottle deposit.
      v_variant := NULL;
      IF v_item->>'pour_variant' IS NOT NULL AND product_row.pour_variants IS NOT NULL THEN
        SELECT pv INTO v_variant
        FROM jsonb_array_elements(product_row.pour_variants) AS pv
        WHERE pv->>'label' = v_item->>'pour_variant'
        LIMIT 1;
        IF v_variant IS NULL THEN
          RAISE EXCEPTION 'Unknown pour variant % for %', v_item->>'pour_variant', product_row.name;
        END IF;
        v_server_unit_price := COALESCE((v_variant->>'price')::NUMERIC, v_server_unit_price);
      END IF;

      -- Wholesale pack line: client sends only pack=true; size, label and
      -- price resolve from the product row. A pack is its own SKU -- it
      -- bypasses tiers like a pour variant does.
      v_pack := NULL;
      IF COALESCE(v_item->>'pack', 'false') = 'true' AND product_row.pack_size IS NOT NULL AND product_row.pack_size > 0 THEN
        v_pack := jsonb_build_object('size', product_row.pack_size, 'label', COALESCE(product_row.pack_label, 'pack'));
        v_server_unit_price := COALESCE(product_row.pack_price, product_row.price * product_row.pack_size);
      END IF;

      -- Wholesale trade price list: the customer's list is the contract
      -- price -- it overrides whatever the steps above resolved, per-item.
      IF v_price_list_id IS NOT NULL THEN
        SELECT pli.price, pli.pack_price INTO v_pl
        FROM public.price_list_items pli
        WHERE pli.price_list_id = v_price_list_id AND pli.product_id = item_pid
        LIMIT 1;
        IF v_pl.price IS NOT NULL OR v_pl.pack_price IS NOT NULL THEN
          IF v_pack IS NOT NULL THEN
            v_server_unit_price := COALESCE(v_pl.pack_price, v_server_unit_price);
          ELSIF v_pl.price IS NOT NULL THEN
            v_server_unit_price := v_pl.price;
          END IF;
        END IF;
      END IF;

      -- Returnable-bottle/crate deposit: charged on top of the drink price,
      -- never discounted (the patron gets it back on return) and never part
      -- of the taxable share — it is a liability until forfeited.
      v_deposit := CASE WHEN v_variant IS NOT NULL THEN 0 ELSE COALESCE(product_row.deposit_amount, 0) END;
      v_server_gross := v_server_gross + (v_server_unit_price * item_qty) + (v_deposit * item_qty);

      IF v_variant IS NOT NULL AND NULLIF(v_variant->>'deplete_product_id','') IS NOT NULL THEN
        -- The variant line is a service placeholder (e.g. "Gordons Tot");
        -- the sale drains the linked bottle by the measured qty.
        UPDATE public.products
        SET stock_qty = stock_qty - ((v_variant->>'deplete_qty')::NUMERIC * item_qty), updated_at = NOW()
        WHERE id = (v_variant->>'deplete_product_id')::UUID
          AND tenant_id = p_tenant_id
          AND stock_qty >= (v_variant->>'deplete_qty')::NUMERIC * item_qty;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Insufficient stock for % (poured by %)',
            (SELECT name FROM public.products WHERE id = (v_variant->>'deplete_product_id')::UUID),
            COALESCE(v_item->>'name', product_row.name);
        END IF;
      ELSIF v_pack IS NOT NULL AND NOT COALESCE(product_row.is_service, false) THEN
        -- Wholesale pack: one line drains qty x pack_size base units.
        UPDATE public.products
        SET stock_qty = stock_qty - (product_row.pack_size * item_qty), updated_at = NOW()
        WHERE id = item_pid AND tenant_id = p_tenant_id AND stock_qty >= product_row.pack_size * item_qty;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Insufficient stock for % (pack of %)', COALESCE(v_item->>'name', product_row.name), product_row.pack_size;
        END IF;
      ELSIF EXISTS (SELECT 1 FROM public.product_recipes pr WHERE pr.parent_product_id = item_pid) THEN
        -- Mixology: a recipe product holds no stock of its own — one
        -- "Rum & Coke" drains the rum nip and the mixer per product_recipes.
        -- Components flagged is_service (e.g. "Ice") contribute nothing.
        FOR v_comp IN
          SELECT pr.component_product_id, pr.qty AS comp_qty,
                 cp.is_service AS comp_is_service, cp.name AS comp_name
          FROM public.product_recipes pr
          JOIN public.products cp ON cp.id = pr.component_product_id
          WHERE pr.parent_product_id = item_pid
        LOOP
          IF COALESCE(v_comp.comp_is_service, false) THEN CONTINUE; END IF;
          UPDATE public.products
          SET stock_qty = stock_qty - (v_comp.comp_qty * item_qty), updated_at = NOW()
          WHERE id = v_comp.component_product_id AND stock_qty >= (v_comp.comp_qty * item_qty);
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Insufficient stock for % (component of %)', v_comp.comp_name, COALESCE(v_item->>'name', product_row.name);
          END IF;
        END LOOP;
      ELSIF NOT COALESCE(product_row.is_service, false) THEN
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
        'deposit_amount', v_deposit,
        'pack_size', CASE WHEN v_pack IS NOT NULL THEN product_row.pack_size END,
        'pack_label', CASE WHEN v_pack IS NOT NULL THEN v_pack->>'label' END,
        'discount', COALESCE((v_item->>'discount')::NUMERIC, 0),
        'total', (v_server_unit_price * (1 - COALESCE((v_item->>'discount')::NUMERIC, 0) / 100) + v_deposit) * item_qty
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

  -- Wholesale: tender math happens up front -- an on-account sale allows a
  -- partial/zero payment and gets its credit limit checked here, while a
  -- normal sale still owes the full total before it exists.
  v_pay_sum := 0;
  IF p_payments IS NOT NULL AND jsonb_typeof(p_payments) = 'array' AND jsonb_array_length(p_payments) > 0 THEN
    SELECT COALESCE(SUM((leg->>'amount')::NUMERIC), 0) INTO v_pay_sum
    FROM jsonb_array_elements(p_payments) AS leg;
  END IF;
  IF v_sale_type = 'account' THEN
    SELECT COALESCE(SUM(o.total - COALESCE(o.amount_paid, 0)), 0) INTO v_outstanding
    FROM public.orders o
    WHERE o.tenant_id = p_tenant_id AND o.customer_id = v_customer_id
      AND o.payment_status <> 'paid' AND o.status <> 'cancelled';
    IF v_credit_limit IS NOT NULL AND v_outstanding + (p_total - v_pay_sum) > v_credit_limit + 0.011 THEN
      RAISE EXCEPTION 'Credit limit exceeded: % outstanding plus % unpaid on this sale breaches the % limit',
        v_outstanding, p_total - v_pay_sum, v_credit_limit;
    END IF;
  END IF;

  LOOP
    BEGIN
      INSERT INTO public.orders (
        tenant_id, branch_id, served_by, order_no, client_ref, status, type, pos_mode,
        subtotal, tax_amount, discount_amount, total, salesperson_name, salesperson_employee_no,
        customer_details, customer_id, payment_status, amount_paid
      ) VALUES (
        p_tenant_id, p_branch_id, p_user_id, v_order_no, p_client_ref, p_status, p_type, p_pos_mode,
        p_subtotal, p_tax, p_discount, p_total, NULLIF(p_salesperson_name, ''), NULLIF(p_salesperson_employee_no, ''),
        p_customer_details, v_customer_id,
        CASE WHEN v_sale_type = 'account' THEN
          CASE WHEN v_pay_sum >= p_total - 0.011 THEN 'paid'
               WHEN v_pay_sum > 0.011 THEN 'partial' ELSE 'unpaid' END
        ELSE 'paid' END,
        CASE WHEN v_sale_type = 'account' THEN v_pay_sum ELSE p_total END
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

  INSERT INTO public.order_items (order_id, product_id, name, sku, qty, unit_price, discount, total, deposit_amount, pack_size, pack_label)
  SELECT new_order_id, NULLIF(elem->>'product_id', '')::UUID, elem->>'name', elem->>'sku',
    (elem->>'qty')::NUMERIC, (elem->>'unit_price')::NUMERIC, COALESCE((elem->>'discount')::NUMERIC, 0), (elem->>'total')::NUMERIC,
    COALESCE((elem->>'deposit_amount')::NUMERIC, 0),
    NULLIF(elem->>'pack_size', '')::NUMERIC, NULLIF(elem->>'pack_label', '')
  FROM jsonb_array_elements(v_computed_items) AS elem;

  -- Split tender (Bar Mode "split the bill"): one transactions row per leg
  -- so per-method reports and the cash-up stay exact. Legs must sum to the
  -- sale total — a split that doesn't balance either loses money or bills
  -- it twice.
  IF p_payments IS NOT NULL AND jsonb_typeof(p_payments) = 'array' AND jsonb_array_length(p_payments) > 0 THEN
    IF v_sale_type = 'account' THEN
      -- Part payment on account: legs must be positive and may not exceed
      -- the total -- the balance goes on the customer's account.
      IF v_pay_sum > p_total + 0.011 THEN
        RAISE EXCEPTION 'Part payments (%) exceed the sale total (%)', v_pay_sum, p_total;
      END IF;
    ELSIF ABS(v_pay_sum - p_total) > 0.011 THEN
      RAISE EXCEPTION 'Split tenders (%) do not add up to the sale total (%)', v_pay_sum, p_total;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_payments) AS leg WHERE (leg->>'amount')::NUMERIC <= 0) THEN
      RAISE EXCEPTION 'Split tender legs must each be greater than zero';
    END IF;
    INSERT INTO public.transactions (
      tenant_id, order_id, branch_id, processed_by, type, method, amount, reference, status
    )
    SELECT p_tenant_id, new_order_id, p_branch_id, p_user_id, 'sale',
           COALESCE(NULLIF(leg->>'method', ''), 'cash'), (leg->>'amount')::NUMERIC, v_order_no, 'completed'
    FROM jsonb_array_elements(p_payments) AS leg;
  ELSIF v_sale_type != 'account' THEN
    INSERT INTO public.transactions (
      tenant_id, order_id, branch_id, processed_by, type, method, amount, reference, status
    ) VALUES (
      p_tenant_id, new_order_id, p_branch_id, p_user_id, 'sale', p_payment_method, p_total, v_order_no, 'completed'
    );
  END IF;
  -- An on-account sale with no payment writes no transactions row --
  -- nothing was tendered; the order's unpaid balance is the record.

  RETURN jsonb_build_object('order_id', new_order_id, 'receipt_no', v_order_no, 'already_processed', false);
END;
$function$;
-- ─── record_customer_payment ─────────────────────────────────────────────
-- A trade customer pays against their account. The payment row is the audit
-- record; the amount is allocated oldest-first across their unpaid/partial
-- orders so payment_status/amount_paid always agree with the ledger. Any
-- overage is returned as unallocated — the customer is in credit.

CREATE OR REPLACE FUNCTION public.record_customer_payment(
  p_tenant_id uuid,
  p_customer_id uuid,
  p_amount numeric,
  p_method text DEFAULT 'cash',
  p_note text DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  caller_tenant UUID;
  v_left NUMERIC := p_amount;
  v_apply NUMERIC;
  v_o RECORD;
BEGIN
  SELECT tenant_id INTO caller_tenant FROM public.users WHERE id = auth.uid();
  IF caller_tenant IS NULL OR caller_tenant != p_tenant_id THEN
    RAISE EXCEPTION 'Not authorized for this tenant';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customers WHERE id = p_customer_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'Unknown customer for this tenant';
  END IF;

  INSERT INTO public.customer_payments (tenant_id, branch_id, customer_id, amount, method, note, created_by)
  VALUES (p_tenant_id, p_branch_id, p_customer_id, p_amount, COALESCE(NULLIF(p_method, ''), 'cash'), NULLIF(p_note, ''), auth.uid());

  FOR v_o IN
    SELECT id, total, COALESCE(amount_paid, 0) AS paid
    FROM public.orders
    WHERE tenant_id = p_tenant_id AND customer_id = p_customer_id
      AND payment_status <> 'paid' AND status <> 'cancelled'
    ORDER BY created_at
    FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0.005;
    v_apply := LEAST(v_left, v_o.total - v_o.paid);
    UPDATE public.orders
    SET amount_paid = v_o.paid + v_apply,
        payment_status = CASE WHEN v_o.paid + v_apply >= v_o.total - 0.011 THEN 'paid' ELSE 'partial' END
    WHERE id = v_o.id;
    v_left := v_left - v_apply;
  END LOOP;

  RETURN jsonb_build_object('applied', p_amount - v_left, 'unallocated', v_left);
END;
$function$;
