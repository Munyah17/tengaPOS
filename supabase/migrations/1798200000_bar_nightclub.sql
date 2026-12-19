-- Bar/nightclub deep build (round 2). Eleven bar-native features on top of
-- the 1785750000/1797800000 stack:
--
--   1. VIP bottle keep   -- patron buys a bottle, bar stores it, pours are
--                           metered off remaining_ml until finished/collected
--   2. Guest list        -- tonight's door list (comp/vip/standard), check-in
--   3. Tab spend limit   -- per-tab cap, progress shown on the board
--   4. Comp & wastage    -- reason-coded free-drink/spillage/breakage log with
--                           stock decrement (liquor-license audit trail)
--   5. Last-call cutoff  -- venue setting; POS gates age_restricted items
--                           after the configured time
--   6. Keg watch         -- is_keg/keg_capacity on products; draught level
--                           board, "keg changed" resets to capacity (pint
--                           products already drain it via product_recipes)
--   7. Venue capacity    -- door count + guest check-ins vs capacity, live %
--   8. Incident log      -- refusal/ejection/fake-ID register (compliance)
--   9. Cloakroom         -- numbered ticket, fee, held/collected
--  10. Pour sizes        -- products.pour_variants [{label, price,
--                           deplete_product_id, deplete_qty}]; checkout
--                           prices the variant server-side and drains the
--                           linked bottle by the measured qty
--  11. Tab merge/move    -- merge a tab into another or re-seat it

ALTER TABLE public.bar_tabs  ADD COLUMN IF NOT EXISTS spend_limit NUMERIC;
ALTER TABLE public.products  ADD COLUMN IF NOT EXISTS is_keg BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.products  ADD COLUMN IF NOT EXISTS keg_capacity NUMERIC;
ALTER TABLE public.products  ADD COLUMN IF NOT EXISTS pour_variants JSONB;

-- Venue-level bar settings (one row per tenant -- a bar is its venue).
CREATE TABLE IF NOT EXISTS public.bar_venue_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  venue_capacity INT,
  last_call TIME,
  cloakroom_fee NUMERIC NOT NULL DEFAULT 0,
  pour_default_ml INT NOT NULL DEFAULT 25,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.bottle_keeps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  size_ml INT NOT NULL,
  remaining_ml INT NOT NULL,
  pour_ml INT NOT NULL DEFAULT 50,
  order_id UUID,
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','finished','collected')),
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.bar_guest_list (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  night DATE NOT NULL DEFAULT CURRENT_DATE,
  name TEXT NOT NULL,
  phone TEXT,
  list_type TEXT NOT NULL DEFAULT 'standard' CHECK (list_type IN ('comp','vip','standard')),
  checked_in_at TIMESTAMPTZ,
  checked_in_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.bar_comps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  qty NUMERIC NOT NULL,
  cost_price NUMERIC NOT NULL DEFAULT 0,
  reason TEXT NOT NULL CHECK (reason IN ('staff_drink','spillage','breakage','promo','manager_comp')),
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.bar_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  incident_type TEXT NOT NULL CHECK (incident_type IN ('refused_service','ejection','fake_id','over_intoxication','damage','other')),
  person_desc TEXT,
  details TEXT,
  reported_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.cloakroom_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  ticket_no INT NOT NULL,
  description TEXT,
  fee NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','collected')),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  collected_at TIMESTAMPTZ,
  collected_by UUID
);

-- Same access shape as bar_tabs: every staff role may read/write rows in
-- their own tenant; platform staff manage cross-tenant via app_users.
ALTER TABLE public.bar_venue_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bottle_keeps        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bar_guest_list      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bar_comps           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bar_incidents       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloakroom_tickets   ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['bar_venue_settings','bottle_keeps','bar_guest_list','bar_comps','bar_incidents','cloakroom_tickets'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_tenant_access', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL
         USING (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY[''vendor'', ''shop_manager'', ''supervisor'', ''cashier'', ''shop_assistant'']))
         WITH CHECK (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY[''vendor'', ''shop_manager'', ''supervisor'', ''cashier'', ''shop_assistant'']))',
      t || '_tenant_access', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'app_users_manage_' || t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (is_active_app_user()) WITH CHECK (is_active_app_user())',
      'app_users_manage_' || t, t);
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

  INSERT INTO public.order_items (order_id, product_id, name, sku, qty, unit_price, discount, total, deposit_amount)
  SELECT new_order_id, NULLIF(elem->>'product_id', '')::UUID, elem->>'name', elem->>'sku',
    (elem->>'qty')::NUMERIC, (elem->>'unit_price')::NUMERIC, COALESCE((elem->>'discount')::NUMERIC, 0), (elem->>'total')::NUMERIC,
    COALESCE((elem->>'deposit_amount')::NUMERIC, 0)
  FROM jsonb_array_elements(v_computed_items) AS elem;

  -- Split tender (Bar Mode "split the bill"): one transactions row per leg
  -- so per-method reports and the cash-up stay exact. Legs must sum to the
  -- sale total — a split that doesn't balance either loses money or bills
  -- it twice.
  IF p_payments IS NOT NULL AND jsonb_typeof(p_payments) = 'array' AND jsonb_array_length(p_payments) > 0 THEN
    SELECT COALESCE(SUM((leg->>'amount')::NUMERIC), 0) INTO v_pay_sum
    FROM jsonb_array_elements(p_payments) AS leg;
    IF ABS(v_pay_sum - p_total) > 0.011 THEN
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
  ELSE
    INSERT INTO public.transactions (
      tenant_id, order_id, branch_id, processed_by, type, method, amount, reference, status
    ) VALUES (
      p_tenant_id, new_order_id, p_branch_id, p_user_id, 'sale', p_payment_method, p_total, v_order_no, 'completed'
    );
  END IF;

  RETURN jsonb_build_object('order_id', new_order_id, 'receipt_no', v_order_no, 'already_processed', false);
END;
$function$;
