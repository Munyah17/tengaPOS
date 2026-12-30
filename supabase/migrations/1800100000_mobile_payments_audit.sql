-- Offline selling, mobile-money → invoice matching, append-only audit trail.
--
-- Three changes land together:
--
-- 1. Every invoice payment now writes a 'sale' transactions leg (linked via
--    transactions.invoice_payment_id), so money collected against invoices is
--    visible in the same feed/totals as till sales -- previously an invoice
--    payment only touched invoice_payments, invisible to transactions-based
--    reports and cash-up. Reversal rows (negative 'void' legs) are inserted
--    when a payment is voided, same convention as validate_void.
--
-- 2. record_mobile_payment(): a cashier/manager records money that arrived
--    (EcoCash etc.) and the function auto-matches it to the open invoice with
--    an exactly-matching balance (payer phone breaks ties); unmatched receipts
--    still post as their own transaction so nothing is lost. The Payments page
--    approve/decline of Paynow sessions moves server-side into
--    approve_payment_session/decline_payment_session, which run the same
--    matching -- and lets us drop the old USING (true) write policies that let
--    any authenticated user flip any session to 'paid'.
--
-- 3. Append-only audit: a delete guard trigger now blocks DELETE on every
--    financial table for tenant users. delete_order and
--    delete_test_transactions are rewritten to CANCEL with reversing entries
--    instead of wiping rows; expenses, petty_cash, cash_transactions,
--    equity_entries, other_liabilities and customer_payments gain voided_at +
--    void_* RPCs following the invoice_payments precedent.

-- ─── Shared columns ──────────────────────────────────────────────────────────

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS invoice_payment_id UUID REFERENCES public.invoice_payments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payer_phone TEXT;
CREATE INDEX IF NOT EXISTS idx_transactions_invoice_payment ON public.transactions(invoice_payment_id);

ALTER TABLE public.expenses               ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES public.users(id);
ALTER TABLE public.petty_cash_transactions ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES public.users(id);
ALTER TABLE public.cash_transactions      ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES public.users(id);
ALTER TABLE public.equity_entries         ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES public.users(id);
ALTER TABLE public.other_liabilities      ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES public.users(id);
ALTER TABLE public.customer_payments      ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS voided_by UUID REFERENCES public.users(id);

-- ─── Delete guard: financial records are append-only ─────────────────────────
--
-- Corrections exist for everything this protects (void/return for sales, void
-- for payments and ledger rows, cancel for orders/documents), so a hard DELETE
-- by a tenant user is always the wrong move. The escape hatches:
--   * service_role (edge functions, backup restore) and direct SQL
--     connections (migrations, dashboard, pg_restore) keep working -- auth.role()
--     is NULL off-PostgREST.
--   * deleting a whole tenant cascades here; the parent row is already gone,
--     which is how we tell a cascade apart from a user deleting records.
CREATE OR REPLACE FUNCTION public.guard_financial_delete()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS NULL OR auth.role() = 'service_role' THEN
    RETURN OLD;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = OLD.tenant_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Financial records cannot be deleted. Use the correction instead: void/cancel for sales and payments, reversal entries for ledger rows.';
END;
$$;
REVOKE ALL ON FUNCTION public.guard_financial_delete() FROM public, anon;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'orders', 'order_items', 'transactions', 'documents', 'invoice_payments',
    'creditor_bills', 'creditor_payments', 'expenses', 'petty_cash_transactions',
    'cash_transactions', 'equity_entries', 'other_liabilities', 'customer_payments',
    'payment_sessions', 'voids', 'returns', 'order_discount_reviews',
    'tenant_activity_log'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = t AND column_name = 'tenant_id'
       ) THEN
      EXECUTE format('DROP TRIGGER IF EXISTS trg_guard_financial_delete ON public.%I', t);
      EXECUTE format('CREATE TRIGGER trg_guard_financial_delete BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.guard_financial_delete()', t);
    END IF;
  END LOOP;
END;
$$;

-- ─── Invoice payments: shared write path + transactions legs ─────────────────

-- The one place an invoice_payments row is written. Locks the invoice,
-- enforces the overpay guard and status flip exactly like record_invoice_payment
-- always has, and additionally posts the matching 'sale' transactions leg so
-- the receipt shows in the money feed the same day it happened.
CREATE OR REPLACE FUNCTION public.apply_invoice_payment(
  p_tenant_id UUID,
  p_document_id UUID,
  p_amount NUMERIC,
  p_method TEXT,
  p_paid_at TIMESTAMPTZ,
  p_note TEXT,
  p_actor UUID,
  p_payer_phone TEXT DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  doc RECORD;
  paid_so_far NUMERIC;
  new_payment_id UUID;
  new_txn_id UUID;
BEGIN
  SELECT * INTO doc FROM public.documents
  WHERE id = p_document_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF doc.id IS NULL THEN RAISE EXCEPTION 'Invoice not found'; END IF;
  IF doc.doc_type != 'invoice' THEN RAISE EXCEPTION 'Payments can only be recorded against invoices'; END IF;
  IF doc.status = 'cancelled' THEN RAISE EXCEPTION 'Cannot record a payment against a cancelled invoice'; END IF;

  SELECT COALESCE(SUM(amount), 0) INTO paid_so_far FROM public.invoice_payments
  WHERE document_id = p_document_id AND voided_at IS NULL;
  IF paid_so_far + p_amount > doc.total THEN
    RAISE EXCEPTION 'Payment of % would exceed balance due of %', p_amount, (doc.total - paid_so_far);
  END IF;

  INSERT INTO public.invoice_payments (tenant_id, document_id, amount, method, paid_at, note, created_by)
  VALUES (p_tenant_id, p_document_id, p_amount, p_method, COALESCE(p_paid_at, NOW()), p_note, p_actor)
  RETURNING id INTO new_payment_id;

  IF paid_so_far + p_amount >= doc.total THEN
    PERFORM set_config('tengapos.allow_ledger_write', '1', true);
    UPDATE public.documents SET status = 'paid', updated_at = NOW() WHERE id = p_document_id;
  END IF;

  INSERT INTO public.transactions (
    tenant_id, order_id, branch_id, processed_by, type, method, amount,
    reference, status, created_at, notes, invoice_payment_id, payer_phone
  ) VALUES (
    p_tenant_id, NULL, doc.branch_id, p_actor, 'sale', p_method, p_amount,
    doc.doc_number, 'completed', COALESCE(p_paid_at, NOW()),
    'Payment on invoice ' || doc.doc_number, new_payment_id, p_payer_phone
  )
  RETURNING id INTO new_txn_id;

  RETURN jsonb_build_object(
    'invoice_payment_id', new_payment_id,
    'transaction_id', new_txn_id,
    'doc_number', doc.doc_number
  );
END;
$$;
REVOKE ALL ON FUNCTION public.apply_invoice_payment(UUID, UUID, NUMERIC, TEXT, TIMESTAMPTZ, TEXT, UUID, TEXT) FROM public, anon, authenticated;

-- Same signature and behaviour as before, now writing the transactions leg too.
CREATE OR REPLACE FUNCTION public.record_invoice_payment(
  p_document_id UUID, p_amount NUMERIC, p_method TEXT,
  p_paid_at TIMESTAMPTZ DEFAULT NOW(), p_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; res jsonb;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not permitted to record payments';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be positive';
  END IF;

  res := public.apply_invoice_payment(caller_tenant, p_document_id, p_amount, p_method, p_paid_at, p_note, auth.uid());
  RETURN (res->>'invoice_payment_id')::UUID;
END;
$$;
REVOKE ALL ON FUNCTION public.record_invoice_payment(UUID, NUMERIC, TEXT, TIMESTAMPTZ, TEXT) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_invoice_payment(UUID, NUMERIC, TEXT, TIMESTAMPTZ, TEXT) TO authenticated;

-- Void stays the append-only correction it already was -- it now also posts
-- the reversing transactions leg so the money feed nets back to zero.
CREATE OR REPLACE FUNCTION public.void_invoice_payment(p_payment_id UUID)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; pmt RECORD; doc RECORD; paid_so_far NUMERIC;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager') THEN
    RAISE EXCEPTION 'Not permitted to void payments';
  END IF;

  SELECT * INTO pmt FROM public.invoice_payments WHERE id = p_payment_id AND tenant_id = caller_tenant FOR UPDATE;
  IF pmt.id IS NULL THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF pmt.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Payment already voided'; END IF;

  UPDATE public.invoice_payments SET voided_at = NOW(), voided_by = auth.uid() WHERE id = p_payment_id;

  SELECT * INTO doc FROM public.documents WHERE id = pmt.document_id FOR UPDATE;
  IF doc.status = 'paid' THEN
    UPDATE public.documents SET status = 'sent', updated_at = NOW() WHERE id = doc.id;
  END IF;

  -- Reversal leg -- original money-in row stays untouched for audit.
  INSERT INTO public.transactions (
    tenant_id, order_id, branch_id, processed_by, type, method, amount,
    reference, status, notes, invoice_payment_id
  ) VALUES (
    pmt.tenant_id, NULL, doc.branch_id, auth.uid(), 'void', pmt.method, -pmt.amount,
    doc.doc_number, 'completed', 'Reversal of invoice payment ' || doc.doc_number, pmt.id
  );
END;
$$;
REVOKE ALL ON FUNCTION public.void_invoice_payment(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.void_invoice_payment(UUID) TO authenticated;

-- ─── Mobile money → invoice matching ─────────────────────────────────────────

-- Finds the single open invoice whose remaining balance equals the amount.
-- 'Open' = issued (sent/accepted) and not fully paid. An exact-balance match
-- is required for auto-allocation; when more than one invoice qualifies, a
-- matching payer phone (last 9 digits, so 07… and +2637… compare equal) wins
-- outright -- anything still ambiguous returns NULL and the caller records
-- the receipt unmatched for a human to link later.
CREATE OR REPLACE FUNCTION public.match_open_invoice(
  p_tenant_id UUID, p_amount NUMERIC, p_payer_phone TEXT
)
RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cand RECORD;
  v_count INT := 0;
  v_only UUID;
  v_phone_id UUID;
  v_phone_count INT := 0;
  v_phone TEXT := right(regexp_replace(coalesce(p_payer_phone, ''), '\D', '', 'g'), 9);
BEGIN
  FOR cand IN
    SELECT d.id,
           (v_phone <> '' AND right(regexp_replace(coalesce(d.customer_phone, ''), '\D', '', 'g'), 9) = v_phone) AS phone_match
    FROM public.documents d
    WHERE d.tenant_id = p_tenant_id
      AND d.doc_type = 'invoice'
      AND d.status IN ('sent', 'accepted')
      AND ABS(
            d.total - COALESCE((
              SELECT SUM(ip.amount) FROM public.invoice_payments ip
              WHERE ip.document_id = d.id AND ip.voided_at IS NULL
            ), 0) - p_amount
          ) <= 0.01
  LOOP
    v_count := v_count + 1;
    v_only := cand.id;
    IF cand.phone_match THEN
      v_phone_count := v_phone_count + 1;
      v_phone_id := cand.id;
    END IF;
  END LOOP;

  IF v_count = 1 THEN RETURN v_only; END IF;
  IF v_phone_count = 1 THEN RETURN v_phone_id; END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.match_open_invoice(UUID, NUMERIC, TEXT) FROM public, anon, authenticated;

-- Records money received against an invoice (explicit id or auto-match), or as
-- a standalone receipt when nothing matches. Always writes a transactions row
-- so the receipt is visible; the invoice_payment_id link on it is the audit
-- trail showing which invoice it settled.
CREATE OR REPLACE FUNCTION public.record_mobile_payment(
  p_amount NUMERIC,
  p_method TEXT,
  p_payer_phone TEXT DEFAULT NULL,
  p_reference TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL,
  p_invoice_id UUID DEFAULT NULL,
  p_paid_at TIMESTAMPTZ DEFAULT NOW(),
  p_branch_id UUID DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT;
  v_invoice UUID;
  res jsonb;
  new_txn_id UUID;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not permitted to record payments';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be positive';
  END IF;
  IF p_method IS NULL OR p_method NOT IN
       ('cash','ecocash','innbucks','omari','onemoney','zipit','visa','mastercard','pos_terminal','paynow','bank_transfer') THEN
    RAISE EXCEPTION 'Unknown payment method: %', COALESCE(p_method, '(none)');
  END IF;

  v_invoice := COALESCE(p_invoice_id, public.match_open_invoice(caller_tenant, p_amount, p_payer_phone));

  IF v_invoice IS NOT NULL THEN
    res := public.apply_invoice_payment(
      caller_tenant, v_invoice, p_amount, p_method, p_paid_at,
      COALESCE(p_note, p_reference), auth.uid(), p_payer_phone
    );
    RETURN res || jsonb_build_object('matched', true);
  END IF;

  -- No invoice to settle: still record the money-in, flagged unmatched so the
  -- Payments page can link it later rather than losing it.
  INSERT INTO public.transactions (
    tenant_id, order_id, branch_id, processed_by, type, method, amount,
    reference, status, created_at, notes, payer_phone
  ) VALUES (
    caller_tenant, NULL, p_branch_id, auth.uid(), 'sale', p_method, p_amount,
    p_reference, 'completed', COALESCE(p_paid_at, NOW()),
    COALESCE(p_note, 'Mobile payment received -- not matched to an invoice'),
    p_payer_phone
  )
  RETURNING id INTO new_txn_id;

  RETURN jsonb_build_object('matched', false, 'transaction_id', new_txn_id);
END;
$$;
REVOKE ALL ON FUNCTION public.record_mobile_payment(NUMERIC, TEXT, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_mobile_payment(NUMERIC, TEXT, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, UUID) TO authenticated;

-- Links an already-recorded (unmatched) receipt to an invoice after the fact.
CREATE OR REPLACE FUNCTION public.match_transaction_to_invoice(
  p_transaction_id UUID, p_document_id UUID
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; txn RECORD; res jsonb;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not permitted to record payments';
  END IF;

  SELECT * INTO txn FROM public.transactions
  WHERE id = p_transaction_id AND tenant_id = caller_tenant
    AND status = 'completed' AND type = 'sale' AND amount > 0 AND invoice_payment_id IS NULL
  FOR UPDATE;
  IF txn.id IS NULL THEN RAISE EXCEPTION 'Receipt not found or already linked'; END IF;

  res := public.apply_invoice_payment(
    caller_tenant, p_document_id, txn.amount, txn.method, txn.created_at,
    'Matched from receipt ' || COALESCE(txn.reference, txn.id::text), auth.uid(), txn.payer_phone
  );

  -- The bare receipt row is replaced by the linked leg apply_invoice_payment
  -- just wrote; archive the duplicate so it isn't double-counted.
  UPDATE public.transactions SET status = 'reversed' WHERE id = p_transaction_id;
  UPDATE public.transactions
  SET payer_phone = COALESCE(transactions.payer_phone, txn.payer_phone)
  WHERE id = (res->>'transaction_id')::UUID;

  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (caller_tenant, auth.uid(), 'receipt_matched_to_invoice',
          jsonb_build_object('transaction_id', p_transaction_id, 'document_id', p_document_id, 'doc_number', res->>'doc_number'));

  RETURN res || jsonb_build_object('matched', true);
END;
$$;
REVOKE ALL ON FUNCTION public.match_transaction_to_invoice(UUID, UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.match_transaction_to_invoice(UUID, UUID) TO authenticated;

-- ─── Paynow sessions: server-side approve/decline with matching ──────────────

CREATE OR REPLACE FUNCTION public.approve_payment_session(p_session_id UUID, p_note TEXT DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; sess RECORD;
  v_invoice UUID; res jsonb; new_txn_id UUID;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not permitted to confirm payments';
  END IF;

  SELECT * INTO sess FROM public.payment_sessions
  WHERE id = p_session_id AND tenant_id = caller_tenant FOR UPDATE;
  IF sess.id IS NULL THEN RAISE EXCEPTION 'Payment session not found'; END IF;
  IF sess.status NOT IN ('pending', 'awaiting_delivery') THEN
    RAISE EXCEPTION 'Session is already %', sess.status;
  END IF;

  UPDATE public.payment_sessions
  SET status = 'paid', manually_confirmed = true, confirmed_by = auth.uid(),
      admin_note = NULLIF(p_note, ''), updated_at = NOW()
  WHERE id = p_session_id;

  -- Same matching as record_mobile_payment: an EcoCash/Paynow receipt whose
  -- amount equals an open invoice's balance settles that invoice; otherwise
  -- it's booked as an unmatched receipt, exactly as the old client-side
  -- approve did.
  v_invoice := public.match_open_invoice(caller_tenant, sess.amount, NULL);

  IF v_invoice IS NOT NULL THEN
    res := public.apply_invoice_payment(
      caller_tenant, v_invoice, sess.amount, 'paynow', NOW(),
      COALESCE(NULLIF(p_note, ''), 'Paynow ' || sess.reference), auth.uid()
    );
    RETURN res || jsonb_build_object('matched', true, 'session_id', p_session_id);
  END IF;

  INSERT INTO public.transactions (
    tenant_id, order_id, branch_id, processed_by, type, method, amount,
    reference, status, notes
  ) VALUES (
    caller_tenant, NULL, NULL, auth.uid(), 'sale', 'paynow', sess.amount,
    sess.reference, 'completed', 'Paynow session ' || sess.reference
  )
  RETURNING id INTO new_txn_id;

  RETURN jsonb_build_object('matched', false, 'transaction_id', new_txn_id, 'session_id', p_session_id);
END;
$$;
REVOKE ALL ON FUNCTION public.approve_payment_session(UUID, TEXT) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.approve_payment_session(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.decline_payment_session(p_session_id UUID, p_note TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; sess RECORD;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not permitted to confirm payments';
  END IF;

  SELECT * INTO sess FROM public.payment_sessions
  WHERE id = p_session_id AND tenant_id = caller_tenant FOR UPDATE;
  IF sess.id IS NULL THEN RAISE EXCEPTION 'Payment session not found'; END IF;
  IF sess.status NOT IN ('pending', 'awaiting_delivery') THEN
    RAISE EXCEPTION 'Session is already %', sess.status;
  END IF;

  UPDATE public.payment_sessions
  SET status = 'cancelled', manually_confirmed = true, confirmed_by = auth.uid(),
      admin_note = NULLIF(p_note, ''), updated_at = NOW()
  WHERE id = p_session_id;
END;
$$;
REVOKE ALL ON FUNCTION public.decline_payment_session(UUID, TEXT) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decline_payment_session(UUID, TEXT) TO authenticated;

-- Sessions are now only written by edge functions (service_role, which bypasses
-- RLS anyway) and the RPCs above. The old policies let ANY caller -- including
-- anonymous -- insert a session or flip one to 'paid', forging a payment.
DROP POLICY IF EXISTS "service_insert_sessions" ON public.payment_sessions;
DROP POLICY IF EXISTS "service_update_sessions" ON public.payment_sessions;

-- ─── Append-only corrections ─────────────────────────────────────────────────

-- delete_order keeps its name and signature so cached old clients can't wedge,
-- but it cancels instead of deleting: status='cancelled', stock restored, a
-- reversing transactions leg, and an activity-log entry -- the sale, its items
-- and its payments all remain for the audit trail.
CREATE OR REPLACE FUNCTION public.delete_order(p_order_id UUID)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order RECORD;
BEGIN
  IF COALESCE(get_user_role(), '') != 'vendor' THEN
    RAISE EXCEPTION 'Only the Vendor can cancel an order';
  END IF;

  SELECT * INTO v_order FROM public.orders
  WHERE id = p_order_id AND tenant_id = get_user_tenant_id() FOR UPDATE;
  IF v_order.id IS NULL THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_order.status IN ('cancelled', 'voided') THEN
    RAISE EXCEPTION 'Order is already reversed';
  END IF;

  -- Same restock as validate_void: every sold line goes back on the shelf.
  UPDATE public.products p
  SET stock_qty = p.stock_qty + oi.qty, updated_at = NOW()
  FROM public.order_items oi
  WHERE oi.order_id = v_order.id AND oi.product_id = p.id;

  UPDATE public.orders SET status = 'cancelled', updated_at = NOW() WHERE id = v_order.id;

  INSERT INTO public.transactions (tenant_id, order_id, branch_id, processed_by, type, method, amount, reference, status, notes)
  VALUES (v_order.tenant_id, v_order.id, v_order.branch_id, auth.uid(), 'void', 'void', -v_order.total,
          v_order.order_no, 'completed', 'Reversal for cancelled sale ' || COALESCE(v_order.order_no, v_order.id::text));

  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (v_order.tenant_id, auth.uid(), 'order_cancelled',
          jsonb_build_object('order_id', v_order.id, 'order_no', v_order.order_no, 'total', v_order.total));
END;
$$;
GRANT EXECUTE ON FUNCTION public.delete_order(UUID) TO authenticated;

-- The test-data cleanup now archives instead of erasing: orders are cancelled
-- (with reversal legs + restock), documents cancelled, job cards cancelled.
-- Same signature and return shape, so the Settings UI keeps working.
CREATE OR REPLACE FUNCTION public.delete_test_transactions(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_dry_run BOOLEAN DEFAULT true)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant_id UUID;
  v_orders INT;
  v_transactions INT;
  v_documents INT;
  v_job_cards INT;
BEGIN
  IF COALESCE(get_user_role(), '') != 'vendor' THEN
    RAISE EXCEPTION 'Only the Vendor can archive test data';
  END IF;
  IF p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'A date range is required';
  END IF;

  v_tenant_id := get_user_tenant_id();

  SELECT COUNT(*) INTO v_orders FROM public.orders
  WHERE tenant_id = v_tenant_id AND created_at BETWEEN p_from AND p_to AND status NOT IN ('cancelled', 'voided');
  SELECT COUNT(*) INTO v_transactions FROM public.transactions WHERE tenant_id = v_tenant_id AND created_at BETWEEN p_from AND p_to;
  SELECT COUNT(*) INTO v_documents FROM public.documents
  WHERE tenant_id = v_tenant_id AND created_at BETWEEN p_from AND p_to AND status <> 'cancelled';
  SELECT COUNT(*) INTO v_job_cards FROM public.job_cards
  WHERE tenant_id = v_tenant_id AND created_at BETWEEN p_from AND p_to AND status <> 'cancelled';

  IF NOT p_dry_run THEN
    -- Restock everything sold on the orders being cancelled.
    UPDATE public.products p
    SET stock_qty = p.stock_qty + s.qty, updated_at = NOW()
    FROM (
      SELECT oi.product_id, SUM(oi.qty) AS qty
      FROM public.order_items oi
      JOIN public.orders o ON o.id = oi.order_id
      WHERE o.tenant_id = v_tenant_id AND o.created_at BETWEEN p_from AND p_to
        AND o.status NOT IN ('cancelled', 'voided') AND oi.product_id IS NOT NULL
      GROUP BY oi.product_id
    ) s
    WHERE p.id = s.product_id;

    -- One reversing leg per cancelled order, before the status flips.
    INSERT INTO public.transactions (tenant_id, order_id, branch_id, processed_by, type, method, amount, reference, status, notes)
    SELECT o.tenant_id, o.id, o.branch_id, auth.uid(), 'void', 'void', -o.total, o.order_no,
           'completed', 'Reversal for archived test sale ' || COALESCE(o.order_no, o.id::text)
    FROM public.orders o
    WHERE o.tenant_id = v_tenant_id AND o.created_at BETWEEN p_from AND p_to
      AND o.status NOT IN ('cancelled', 'voided');

    UPDATE public.orders SET status = 'cancelled', updated_at = NOW()
    WHERE tenant_id = v_tenant_id AND created_at BETWEEN p_from AND p_to
      AND status NOT IN ('cancelled', 'voided');

    PERFORM set_config('tengapos.allow_ledger_write', '1', true);
    UPDATE public.documents SET status = 'cancelled', updated_at = NOW()
    WHERE tenant_id = v_tenant_id AND created_at BETWEEN p_from AND p_to AND status <> 'cancelled';

    UPDATE public.job_cards SET status = 'cancelled'
    WHERE tenant_id = v_tenant_id AND created_at BETWEEN p_from AND p_to AND status <> 'cancelled';

    INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
    VALUES (v_tenant_id, auth.uid(), 'test_data_archived',
            jsonb_build_object('from', p_from, 'to', p_to, 'orders', v_orders, 'documents', v_documents, 'job_cards', v_job_cards));
  END IF;

  RETURN jsonb_build_object(
    'orders', v_orders, 'transactions', v_transactions,
    'documents', v_documents, 'job_cards', v_job_cards
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.delete_test_transactions(TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN) TO authenticated;

-- ─── Ledger-table void RPCs ──────────────────────────────────────────────────
-- One pattern each: manager-tier role, row belongs to caller's tenant, not
-- already voided, stamp voided_at/voided_by, log it. The row stays; reads
-- filter voided_at IS NULL so balances and reports ignore it.

CREATE OR REPLACE FUNCTION public.void_expense(p_id UUID)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE caller_tenant UUID; caller_role TEXT; r RECORD;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN RAISE EXCEPTION 'Not permitted to void entries'; END IF;
  SELECT * INTO r FROM public.expenses WHERE id = p_id AND tenant_id = caller_tenant FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Expense not found'; END IF;
  IF r.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Already voided'; END IF;
  UPDATE public.expenses SET voided_at = NOW(), voided_by = auth.uid() WHERE id = p_id;
  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (caller_tenant, auth.uid(), 'expense_voided', jsonb_build_object('id', p_id, 'amount', r.amount, 'category', r.category));
END; $$;
REVOKE ALL ON FUNCTION public.void_expense(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.void_expense(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.void_petty_cash_entry(p_id UUID)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE caller_tenant UUID; caller_role TEXT; r RECORD;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN RAISE EXCEPTION 'Not permitted to void entries'; END IF;
  SELECT * INTO r FROM public.petty_cash_transactions WHERE id = p_id AND tenant_id = caller_tenant FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Entry not found'; END IF;
  IF r.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Already voided'; END IF;
  UPDATE public.petty_cash_transactions SET voided_at = NOW(), voided_by = auth.uid() WHERE id = p_id;
  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (caller_tenant, auth.uid(), 'petty_cash_voided', jsonb_build_object('id', p_id, 'amount', r.amount, 'type', r.type));
END; $$;
REVOKE ALL ON FUNCTION public.void_petty_cash_entry(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.void_petty_cash_entry(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.void_cash_transaction(p_id UUID)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE caller_tenant UUID; caller_role TEXT; r RECORD;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN RAISE EXCEPTION 'Not permitted to void entries'; END IF;
  SELECT * INTO r FROM public.cash_transactions WHERE id = p_id AND tenant_id = caller_tenant FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Entry not found'; END IF;
  IF r.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Already voided'; END IF;
  UPDATE public.cash_transactions SET voided_at = NOW(), voided_by = auth.uid() WHERE id = p_id;
  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (caller_tenant, auth.uid(), 'cash_transaction_voided', jsonb_build_object('id', p_id, 'amount', r.amount, 'type', r.type));
END; $$;
REVOKE ALL ON FUNCTION public.void_cash_transaction(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.void_cash_transaction(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.void_equity_entry(p_id UUID)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE caller_tenant UUID; caller_role TEXT; r RECORD;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN RAISE EXCEPTION 'Not permitted to void entries'; END IF;
  SELECT * INTO r FROM public.equity_entries WHERE id = p_id AND tenant_id = caller_tenant FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Entry not found'; END IF;
  IF r.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Already voided'; END IF;
  UPDATE public.equity_entries SET voided_at = NOW(), voided_by = auth.uid() WHERE id = p_id;
  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (caller_tenant, auth.uid(), 'equity_entry_voided', jsonb_build_object('id', p_id, 'amount', r.amount));
END; $$;
REVOKE ALL ON FUNCTION public.void_equity_entry(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.void_equity_entry(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.void_other_liability(p_id UUID)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE caller_tenant UUID; caller_role TEXT; r RECORD;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN RAISE EXCEPTION 'Not permitted to void entries'; END IF;
  SELECT * INTO r FROM public.other_liabilities WHERE id = p_id AND tenant_id = caller_tenant FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Entry not found'; END IF;
  IF r.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Already voided'; END IF;
  UPDATE public.other_liabilities SET voided_at = NOW(), voided_by = auth.uid() WHERE id = p_id;
  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (caller_tenant, auth.uid(), 'liability_voided', jsonb_build_object('id', p_id, 'amount', r.amount, 'description', r.description));
END; $$;
REVOKE ALL ON FUNCTION public.void_other_liability(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.void_other_liability(UUID) TO authenticated;

-- Voiding a customer payment also un-allocates it: amount_paid on the
-- customer's orders is walked back newest-first until the voided amount is
-- covered, flipping 'paid' back to 'partial'/'unpaid' as it goes.
CREATE OR REPLACE FUNCTION public.void_customer_payment(p_id UUID)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; r RECORD;
  v_left NUMERIC; v_o RECORD; v_take NUMERIC;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager') THEN RAISE EXCEPTION 'Not permitted to void payments'; END IF;
  SELECT * INTO r FROM public.customer_payments WHERE id = p_id AND tenant_id = caller_tenant FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF r.voided_at IS NOT NULL THEN RAISE EXCEPTION 'Already voided'; END IF;

  UPDATE public.customer_payments SET voided_at = NOW(), voided_by = auth.uid() WHERE id = p_id;

  PERFORM set_config('tengapos.allow_ledger_write', '1', true);
  v_left := r.amount;
  FOR v_o IN
    SELECT id, total, COALESCE(amount_paid, 0) AS paid
    FROM public.orders
    WHERE tenant_id = caller_tenant AND customer_id = r.customer_id
      AND COALESCE(amount_paid, 0) > 0 AND status NOT IN ('cancelled', 'voided')
    ORDER BY created_at DESC
    FOR UPDATE
  LOOP
    EXIT WHEN v_left <= 0.005;
    v_take := LEAST(v_left, v_o.paid);
    UPDATE public.orders
    SET amount_paid = v_o.paid - v_take,
        payment_status = CASE
          WHEN v_o.paid - v_take <= 0.011 THEN 'unpaid'
          WHEN v_o.paid - v_take >= v_o.total - 0.011 THEN 'paid'
          ELSE 'partial' END
    WHERE id = v_o.id;
    v_left := v_left - v_take;
  END LOOP;

  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (caller_tenant, auth.uid(), 'customer_payment_voided',
          jsonb_build_object('id', p_id, 'amount', r.amount, 'customer_id', r.customer_id));
END; $$;
REVOKE ALL ON FUNCTION public.void_customer_payment(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.void_customer_payment(UUID) TO authenticated;

-- ─── Ledger-write guards ─────────────────────────────────────────────────────
-- Until now a client could mark an invoice 'paid' or bump an order's
-- amount_paid with a plain table UPDATE (the RLS policies allow tenant writes),
-- bypassing invoice_payments/customer_payments entirely -- the audit trail the
-- accountant relies on. These guards make the payment functions the only way
-- those fields move. Trusted paths set a transaction-local flag first
-- (set_config …, true); service_role and direct SQL are exempt as usual.

CREATE OR REPLACE FUNCTION public.guard_orders_payment_fields()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS NULL OR auth.role() = 'service_role' THEN RETURN NEW; END IF;
  IF current_setting('tengapos.allow_ledger_write', true) = '1' THEN RETURN NEW; END IF;
  IF NEW.amount_paid IS DISTINCT FROM OLD.amount_paid
     OR NEW.payment_status IS DISTINCT FROM OLD.payment_status THEN
    RAISE EXCEPTION 'Order payment fields can only change through the payment functions';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_orders_payment_fields() FROM public, anon;

DROP TRIGGER IF EXISTS trg_guard_orders_payment_fields ON public.orders;
CREATE TRIGGER trg_guard_orders_payment_fields
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_orders_payment_fields();

CREATE OR REPLACE FUNCTION public.guard_document_status()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS NULL OR auth.role() = 'service_role' THEN RETURN NEW; END IF;
  IF current_setting('tengapos.allow_ledger_write', true) = '1' THEN RETURN NEW; END IF;
  IF NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid' THEN
    RAISE EXCEPTION 'Mark an invoice paid by recording a payment, not by editing it';
  END IF;
  IF NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'Cancel documents through cancel_document() so payments are checked first';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_document_status() FROM public, anon;

DROP TRIGGER IF EXISTS trg_guard_document_status ON public.documents;
CREATE TRIGGER trg_guard_document_status
  BEFORE UPDATE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.guard_document_status();

-- ─── Documents: cancel instead of delete ─────────────────────────────────────
-- A document with payments recorded against it can't be cancelled until those
-- payments are voided -- the trail must stay consistent.
CREATE OR REPLACE FUNCTION public.cancel_document(p_document_id UUID)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; doc RECORD;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not permitted to cancel documents';
  END IF;

  SELECT * INTO doc FROM public.documents
  WHERE id = p_document_id AND tenant_id = caller_tenant FOR UPDATE;
  IF doc.id IS NULL THEN RAISE EXCEPTION 'Document not found'; END IF;
  IF doc.status = 'cancelled' THEN RAISE EXCEPTION 'Already cancelled'; END IF;
  IF doc.status = 'paid' THEN RAISE EXCEPTION 'A paid invoice cannot be cancelled -- void its payments first'; END IF;
  IF EXISTS (SELECT 1 FROM public.invoice_payments WHERE document_id = doc.id AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'This invoice has payments recorded -- void them before cancelling';
  END IF;

  PERFORM set_config('tengapos.allow_ledger_write', '1', true);
  UPDATE public.documents SET status = 'cancelled', updated_at = NOW() WHERE id = doc.id;

  INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
  VALUES (caller_tenant, auth.uid(), 'document_cancelled',
          jsonb_build_object('id', doc.id, 'doc_number', doc.doc_number, 'doc_type', doc.doc_type, 'total', doc.total));
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_document(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.cancel_document(UUID) TO authenticated;

-- record_customer_payment (1798300000) moves orders.amount_paid/payment_status,
-- so it needs the ledger-write flag the orders guard now requires. Body is
-- unchanged apart from the flag and filtering out voided payments' reuse.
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

  PERFORM set_config('tengapos.allow_ledger_write', '1', true);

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
GRANT EXECUTE ON FUNCTION public.record_customer_payment(uuid, uuid, numeric, text, text, uuid) TO authenticated;
