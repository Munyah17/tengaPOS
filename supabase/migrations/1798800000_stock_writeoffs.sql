-- Stock write-offs & receiving inspection (checker-style).
--
-- Today stock leaves the shelf in exactly one tracked way: a sale.
-- Everything else is a free-text note on a stock adjustment, or worse --
-- validate_return refunds damaged/not-returnable goods and the units
-- simply vanish. This adds a dedicated register for "stock that left
-- (or never arrived) without a sale", valued at cost, with a reason
-- taxonomy and a supplier-claim lifecycle:
--
--   recorded -> claimed -> credited | resolved
--
-- 1) stock_write_offs: one row per loss/discrepancy event.
--    affects_stock=false marks rows that record a loss WITHOUT a stock
--    deduction -- receiving shortages/damages (goods never reached the
--    shelf) and damaged customer returns (never re-added).
--
-- 2) record_stock_write_off: manual write-off (damaged/expired/
--    theft/sub-par/short-counted on the shelf). Deducts stock under a
--    row lock, values the loss at the product's current cost_price.
--
-- 3) receive_stock gains inspection params: p_expected_qty (what the
--    delivery note said), p_damaged_qty (rejected at the door),
--    p_supplier_id (who to claim against). Discrepancies write
--    affects_stock=false rows into the register automatically.
--
-- 4) validate_return writes a 'customer_return' write-off row per
--    order line when goods come back damaged/not_returnable, so the
--    refunded-but-lost stock is finally visible.

CREATE TABLE IF NOT EXISTS public.stock_write_offs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id     UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  product_id    UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name  TEXT NOT NULL,
  qty           NUMERIC NOT NULL CHECK (qty > 0),
  reason        TEXT NOT NULL CHECK (reason IN (
                  'damaged', 'expired', 'customer_return', 'supplier_shortage',
                  'supplier_damaged', 'theft', 'sub_par', 'other')),
  affects_stock BOOLEAN NOT NULL DEFAULT TRUE,
  unit_cost     NUMERIC,
  total_value   NUMERIC,
  status        TEXT NOT NULL DEFAULT 'recorded'
    CHECK (status IN ('recorded', 'claimed', 'credited', 'resolved')),
  supplier_id   UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  return_id     UUID REFERENCES public.returns(id) ON DELETE SET NULL,
  receipt_id    UUID REFERENCES public.stock_receipts(id) ON DELETE SET NULL,
  note          TEXT,
  created_by    UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stock_write_offs_tenant ON public.stock_write_offs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_write_offs_reason ON public.stock_write_offs(tenant_id, reason);

ALTER TABLE public.stock_write_offs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "stock_write_offs_tenant_access" ON public.stock_write_offs;
CREATE POLICY "stock_write_offs_tenant_access"
  ON public.stock_write_offs FOR ALL
  USING (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']))
  WITH CHECK (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY['vendor', 'shop_manager', 'supervisor']));

-- 2 ────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_stock_write_off(
  p_tenant_id  UUID, p_product_id UUID, p_qty NUMERIC, p_reason TEXT,
  p_note       TEXT DEFAULT NULL, p_branch_id UUID DEFAULT NULL,
  p_supplier_id UUID DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT;
  src RECORD; v_deduct NUMERIC; v_cost NUMERIC;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_tenant IS NULL OR caller_tenant != p_tenant_id THEN
    RAISE EXCEPTION 'Not authorized for this tenant';
  END IF;
  IF caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not authorized to write off stock';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'Quantity must be greater than zero'; END IF;
  IF p_reason NOT IN ('damaged', 'expired', 'customer_return', 'supplier_shortage',
                      'supplier_damaged', 'theft', 'sub_par', 'other') THEN
    RAISE EXCEPTION 'Invalid write-off reason';
  END IF;

  SELECT * INTO src FROM public.products WHERE id = p_product_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF src.id IS NULL THEN RAISE EXCEPTION 'Product not found'; END IF;
  IF src.is_service THEN RAISE EXCEPTION 'Services don''t carry stock'; END IF;

  -- Clamp the deduction to what's on hand: the register keeps the true
  -- physical count the checker saw, stock just can't go below zero.
  v_deduct := LEAST(p_qty, COALESCE(src.stock_qty, 0));
  IF v_deduct != p_qty THEN
    UPDATE public.products SET stock_qty = 0, updated_at = NOW() WHERE id = p_product_id;
  ELSE
    UPDATE public.products SET stock_qty = src.stock_qty - v_deduct, updated_at = NOW() WHERE id = p_product_id;
  END IF;

  v_cost := src.cost_price;

  INSERT INTO public.stock_write_offs
    (tenant_id, branch_id, product_id, product_name, qty, reason, affects_stock,
     unit_cost, total_value, supplier_id, note, created_by)
  VALUES
    (p_tenant_id, p_branch_id, p_product_id, src.name, p_qty, p_reason, TRUE,
     v_cost, p_qty * COALESCE(v_cost, 0), p_supplier_id, p_note, auth.uid());

  RETURN jsonb_build_object(
    'stock_qty', COALESCE(src.stock_qty, 0) - v_deduct,
    'qty_deducted', v_deduct,
    'total_value', p_qty * COALESCE(v_cost, 0)
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION public.record_stock_write_off(UUID, UUID, NUMERIC, TEXT, TEXT, UUID, UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_stock_write_off(UUID, UUID, NUMERIC, TEXT, TEXT, UUID, UUID) TO authenticated;

-- 3 ────────────────────────────────────────────────────────────────────────
ALTER TABLE public.stock_receipts
  ADD COLUMN IF NOT EXISTS expected_qty NUMERIC,
  ADD COLUMN IF NOT EXISTS damaged_qty  NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS supplier_id  UUID REFERENCES public.suppliers(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.receive_stock(
  p_tenant_id UUID, p_product_id UUID, p_qty NUMERIC, p_note TEXT DEFAULT NULL,
  p_expected_qty NUMERIC DEFAULT NULL, p_damaged_qty NUMERIC DEFAULT 0,
  p_supplier_id UUID DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT;
  src RECORD; new_qty NUMERIC;
  v_receipt_id UUID; v_shortage NUMERIC; v_cost NUMERIC;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_tenant IS NULL OR caller_tenant != p_tenant_id THEN
    RAISE EXCEPTION 'Not authorized for this tenant';
  END IF;
  IF caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not authorized to receive stock';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'Quantity must be greater than zero';
  END IF;
  IF p_damaged_qty IS NULL OR p_damaged_qty < 0 THEN p_damaged_qty := 0; END IF;

  SELECT * INTO src FROM public.products WHERE id = p_product_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF src.id IS NULL THEN RAISE EXCEPTION 'Product not found'; END IF;
  IF src.is_service THEN RAISE EXCEPTION 'Services don''t carry stock'; END IF;

  -- Blank stock_qty ("not counted yet") is treated as 0 here -- receiving
  -- stock is exactly the moment it becomes counted, same reasoning as
  -- parseOptionalNumber's blank-vs-zero distinction elsewhere in the app.
  new_qty := COALESCE(src.stock_qty, 0) + p_qty;
  UPDATE public.products SET stock_qty = new_qty, updated_at = NOW() WHERE id = p_product_id;

  INSERT INTO public.stock_receipts
    (tenant_id, product_id, qty, expected_qty, damaged_qty, supplier_id, note, created_by)
  VALUES
    (p_tenant_id, p_product_id, p_qty, p_expected_qty, p_damaged_qty, p_supplier_id, p_note, auth.uid())
  RETURNING id INTO v_receipt_id;

  -- Inspection outcome: units the supplier should have delivered but
  -- didn't (shortage) or delivered damaged (rejected at the door). Both
  -- land in the write-offs register as supplier claims -- no stock
  -- deduction, these goods never reached the shelf.
  v_cost := src.cost_price;

  IF p_damaged_qty > 0 THEN
    INSERT INTO public.stock_write_offs
      (tenant_id, product_id, product_name, qty, reason, affects_stock,
       unit_cost, total_value, supplier_id, receipt_id, note, created_by)
    VALUES
      (p_tenant_id, p_product_id, src.name, p_damaged_qty, 'supplier_damaged', FALSE,
       v_cost, p_damaged_qty * COALESCE(v_cost, 0), p_supplier_id, v_receipt_id, p_note, auth.uid());
  END IF;

  IF p_expected_qty IS NOT NULL THEN
    v_shortage := p_expected_qty - p_qty - p_damaged_qty;
    IF v_shortage > 0.0009 THEN
      INSERT INTO public.stock_write_offs
        (tenant_id, product_id, product_name, qty, reason, affects_stock,
         unit_cost, total_value, supplier_id, receipt_id, note, created_by)
      VALUES
        (p_tenant_id, p_product_id, src.name, v_shortage, 'supplier_shortage', FALSE,
         v_cost, v_shortage * COALESCE(v_cost, 0), p_supplier_id, v_receipt_id, p_note, auth.uid());
    END IF;
  END IF;

  RETURN jsonb_build_object('new_stock_qty', new_qty, 'receipt_id', v_receipt_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.receive_stock(UUID, UUID, NUMERIC, TEXT, NUMERIC, NUMERIC, UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.receive_stock(UUID, UUID, NUMERIC, TEXT, NUMERIC, NUMERIC, UUID) TO authenticated;

-- 4 ────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.validate_return(
  p_return_id UUID, p_goods_condition TEXT, p_inspection_notes TEXT DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id UUID;
  v_tenant_id UUID;
  v_branch_id UUID;
  v_refund_amount NUMERIC;
  v_tx_id UUID;
BEGIN
  IF get_user_role() != 'vendor' THEN
    RAISE EXCEPTION 'Only the Vendor can give final validation on a return';
  END IF;
  IF p_goods_condition IS NULL OR p_goods_condition NOT IN ('sellable', 'damaged', 'not_returnable') THEN
    RAISE EXCEPTION 'Physical inspection confirmation is required before validating a return';
  END IF;

  SELECT r.order_id, r.tenant_id, r.refund_amount, o.branch_id
  INTO v_order_id, v_tenant_id, v_refund_amount, v_branch_id
  FROM public.returns r
  JOIN public.orders o ON o.id = r.order_id
  WHERE r.id = p_return_id AND r.tenant_id = get_user_tenant_id() AND r.status = 'approved';

  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'Return request not found or not awaiting validation';
  END IF;

  -- Only restore stock when the goods actually came back sellable -
  -- damaged/not-returnable goods still get refunded below (already
  -- decided when the return was requested/approved) but never silently
  -- re-enter inventory that could get sold again.
  IF p_goods_condition = 'sellable' THEN
    UPDATE public.products p
    SET stock_qty = p.stock_qty + oi.qty, updated_at = NOW()
    FROM public.order_items oi
    WHERE oi.order_id = v_order_id AND oi.product_id = p.id;
  ELSE
    -- Lost stock now lands in the write-offs register instead of
    -- vanishing: one row per returned line, valued at cost, linked to
    -- the return for the audit trail. affects_stock=false -- the units
    -- were never re-added, so there's nothing to deduct.
    INSERT INTO public.stock_write_offs
      (tenant_id, branch_id, product_id, product_name, qty, reason, affects_stock,
       unit_cost, total_value, return_id, note, created_by)
    SELECT v_tenant_id, v_branch_id, p.id, p.name, oi.qty, 'customer_return', FALSE,
           p.cost_price, oi.qty * COALESCE(p.cost_price, 0), p_return_id,
           'Return validated as ' || p_goods_condition, auth.uid()
    FROM public.order_items oi
    JOIN public.products p ON p.id = oi.product_id
    WHERE oi.order_id = v_order_id;
  END IF;

  UPDATE public.orders SET status = 'returned', updated_at = NOW() WHERE id = v_order_id;

  INSERT INTO public.transactions (tenant_id, order_id, branch_id, processed_by, type, method, amount, status, notes)
  VALUES (v_tenant_id, v_order_id, v_branch_id, auth.uid(), 'refund', 'refund', -v_refund_amount, 'completed', 'Refund for returned goods')
  RETURNING id INTO v_tx_id;

  UPDATE public.returns
  SET status = 'validated', validated_by = auth.uid(), validated_at = NOW(), refund_transaction_id = v_tx_id,
      goods_condition = p_goods_condition, inspection_notes = p_inspection_notes,
      inspected_by = auth.uid(), inspected_at = NOW()
  WHERE id = p_return_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.validate_return(UUID, TEXT, TEXT) TO authenticated;
