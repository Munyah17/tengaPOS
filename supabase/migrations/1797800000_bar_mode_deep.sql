-- Bar Mode, deep round: empties/crate deposits, mixology stock depletion,
-- running customer tabs, and speed-round extras (VIP price list + split
-- tender at close).
--
-- DEPOSITS (bottle stores): products.deposit_amount is the per-unit
-- returnable-bottle/crate deposit charged ON TOP of the drink price. It is
-- added to the server-computed gross inside process_checkout (client math
-- mirrors it in cartStore), never discounted, and never taxed — a deposit
-- is a liability, not a sale. order_items.deposit_amount preserves it per
-- line. empties_returns records the cash-out when empties come back —
-- "deposits held" = charged − returned.
--
-- RECIPES (mixology): product_recipes(parent, component, qty) — a cocktail
-- holds no stock of its own; process_checkout drains the COMPONENTS instead
-- (rum nip + mixer + garnish per serving). A component flagged is_service
-- contributes nothing to stock.
--
-- RUNNING TABS: bar_tabs gains customer_id/customer_phone/is_vip so a
-- regular's tab is a named, multi-day credit tab — it already persists until
-- closed; the board just surfaces it.
--
-- VIP PRICING: products.vip_price is the member-list price. On a VIP tab
-- (customer_details.is_vip at checkout) it beats every other resolved price
-- — same "lowest qualifying wins" shape as tiers and happy hour.
--
-- SPLIT TENDER: process_checkout gains p_payments [{method, amount}];
-- legs must sum to the total or money silently goes missing at cash-up.
-- Each leg lands as its own transactions row so per-method reports stay true.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS deposit_amount NUMERIC NOT NULL DEFAULT 0 CHECK (deposit_amount >= 0),
  ADD COLUMN IF NOT EXISTS vip_price      NUMERIC CHECK (vip_price IS NULL OR vip_price >= 0);

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS deposit_amount NUMERIC NOT NULL DEFAULT 0;

ALTER TABLE public.bar_tabs
  ADD COLUMN IF NOT EXISTS customer_id    UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS customer_phone TEXT,
  ADD COLUMN IF NOT EXISTS is_vip         BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.empties_returns (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id    UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  product_id   UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,               -- snapshot, same reason as bar_tab_items.name
  qty          NUMERIC NOT NULL CHECK (qty > 0),
  unit_deposit NUMERIC NOT NULL DEFAULT 0,
  amount       NUMERIC NOT NULL,            -- cash actually handed back (qty × unit_deposit)
  order_id     UUID REFERENCES public.orders(id) ON DELETE SET NULL, -- optional link to the original sale
  notes        TEXT,
  user_id      UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS empties_returns_tenant_idx ON public.empties_returns (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.product_recipes (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  parent_product_id     UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  component_product_id  UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  qty                   NUMERIC NOT NULL CHECK (qty > 0), -- units of component per 1 parent sold
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (parent_product_id, component_product_id),
  CHECK (parent_product_id <> component_product_id)
);
CREATE INDEX IF NOT EXISTS product_recipes_parent_idx ON public.product_recipes (parent_product_id);

ALTER TABLE public.empties_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_recipes ENABLE ROW LEVEL SECURITY;

-- Empties: every till role reads + records returns (cash-out at the counter
-- is the whole point of the log); corrections stay manager-scoped, same
-- split as petty_cash_transactions.
DROP POLICY IF EXISTS "empties_returns_select" ON public.empties_returns;
CREATE POLICY "empties_returns_select" ON public.empties_returns FOR SELECT
  USING (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor','cashier','shop_assistant']));

DROP POLICY IF EXISTS "empties_returns_insert" ON public.empties_returns;
CREATE POLICY "empties_returns_insert" ON public.empties_returns FOR INSERT
  WITH CHECK (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor','cashier','shop_assistant']));

DROP POLICY IF EXISTS "empties_returns_update" ON public.empties_returns;
CREATE POLICY "empties_returns_update" ON public.empties_returns FOR UPDATE
  USING (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor']))
  WITH CHECK (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor']));

DROP POLICY IF EXISTS "empties_returns_delete" ON public.empties_returns;
CREATE POLICY "empties_returns_delete" ON public.empties_returns FOR DELETE
  USING (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor']));

DROP POLICY IF EXISTS "app_users_manage_empties_returns" ON public.empties_returns;
CREATE POLICY "app_users_manage_empties_returns" ON public.empties_returns FOR ALL
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());

-- Recipes: every till role reads (the counter needs to see what a cocktail
-- drains); writes are manager-scoped — a recipe is the stock map, a bogus
-- one silently leaks inventory.
DROP POLICY IF EXISTS "product_recipes_select" ON public.product_recipes;
CREATE POLICY "product_recipes_select" ON public.product_recipes FOR SELECT
  USING (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor','cashier','shop_assistant']));

DROP POLICY IF EXISTS "product_recipes_write" ON public.product_recipes;
CREATE POLICY "product_recipes_write" ON public.product_recipes FOR ALL
  USING (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor']))
  WITH CHECK (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor']));

DROP POLICY IF EXISTS "app_users_manage_product_recipes" ON public.product_recipes;
CREATE POLICY "app_users_manage_product_recipes" ON public.product_recipes FOR ALL
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());

-- process_checkout re-emitted with four changes vs the 1797500000 shape:
--   1. deposits: unit deposit added to gross + carried to order_items
--   2. VIP price resolution (after tiers + happy hour)
--   3. recipe products drain component stock instead of the parent
--   4. p_payments split-tender legs → one transactions row each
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
  v_deposit NUMERIC; v_comp RECORD; v_pay_sum NUMERIC;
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

      -- Returnable-bottle/crate deposit: charged on top of the drink price,
      -- never discounted (the patron gets it back on return) and never part
      -- of the taxable share — it is a liability until forfeited.
      v_deposit := COALESCE(product_row.deposit_amount, 0);
      v_server_gross := v_server_gross + (v_server_unit_price * item_qty) + (v_deposit * item_qty);

      IF EXISTS (SELECT 1 FROM public.product_recipes pr WHERE pr.parent_product_id = item_pid) THEN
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
