-- Paynow order booking
-- A confirmed/approved session now books the real sale -- order, order_items,
-- stock decrement and the transaction leg -- through process_checkout, with the
-- session id as client_ref so a retry can never double-book. Previously an
-- approved session produced a bare transactions row: revenue showed but no
-- order existed and stock never moved.
--
-- Also fixes a live bug: approve/decline written by 1800100000 set
-- manually_confirmed/confirmed_by/admin_note, columns that never existed on
-- payment_sessions, so Approve/Decline errored on every session.
--
-- Booking rules, in order:
--   1. already booked            -> returns already_booked, no-op
--   2. desktop license purchase  -> marked booked, no tenant sale is created
--      (that money belongs to the platform, not the shop's books)
--   3. order_data items carry product_id -> process_checkout books the order
--   4. an open invoice whose balance equals the amount -> settles the invoice
--      (same matching as record_mobile_payment)
--   5. otherwise -> booked as an unmatched receipt, exactly as before
--
-- A paid session that was never booked (Paynow auto-confirmed it, or booked
-- under the old code) can be booked afterwards through the same function --
-- the Payments page offers "Book sale" for status='paid' + booked_at IS NULL.

ALTER TABLE public.payment_sessions
  ADD COLUMN IF NOT EXISTS manually_confirmed BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS confirmed_by UUID REFERENCES public.users(id),
  ADD COLUMN IF NOT EXISTS admin_note TEXT,
  ADD COLUMN IF NOT EXISTS booked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS booked_order_id UUID REFERENCES public.orders(id);

CREATE OR REPLACE FUNCTION public.approve_payment_session(p_session_id UUID, p_note TEXT DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT; sess RECORD;
  v_invoice UUID; res jsonb; new_txn_id UUID;
  v_items jsonb; v_it jsonb; v_mapped jsonb;
  v_checkout jsonb; v_order_id UUID;
  v_tax NUMERIC := 0; v_vat_rate NUMERIC; v_book_err TEXT;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_role IS NULL OR caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not permitted to confirm payments';
  END IF;

  SELECT * INTO sess FROM public.payment_sessions
  WHERE id = p_session_id AND tenant_id = caller_tenant FOR UPDATE;
  IF sess.id IS NULL THEN RAISE EXCEPTION 'Payment session not found'; END IF;
  IF sess.status NOT IN ('pending', 'awaiting_delivery', 'paid') THEN
    RAISE EXCEPTION 'Session is already %', sess.status;
  END IF;

  -- Flip to paid when it isn't already. A 'paid' session reaching this
  -- function is Paynow-confirmed money that was never booked.
  IF sess.status <> 'paid' THEN
    UPDATE public.payment_sessions
    SET status = 'paid', manually_confirmed = true, confirmed_by = auth.uid(),
        admin_note = NULLIF(p_note, ''), updated_at = NOW()
    WHERE id = p_session_id;
  END IF;

  IF sess.booked_at IS NOT NULL THEN
    RETURN jsonb_build_object('matched', false, 'booked', 'already',
      'order_id', sess.booked_order_id, 'session_id', p_session_id);
  END IF;

  -- (2) A desktop license payment is a purchase FROM the platform -- booking
  -- it would invent revenue on the shop's own books.
  IF EXISTS (SELECT 1 FROM public.desktop_license_purchases
             WHERE payment_ref = sess.reference) THEN
    UPDATE public.payment_sessions SET booked_at = NOW() WHERE id = p_session_id;
    RETURN jsonb_build_object('matched', false, 'booked', 'platform_purchase', 'session_id', p_session_id);
  END IF;

  -- (3) Book the real sale when the cart survived into order_data. Every
  -- item needs product_id; sessions initiated before the client sent it
  -- (name/qty/price only) fall through to the invoice/receipt paths below.
  v_items := sess.order_data->'items';
  IF v_items IS NOT NULL AND jsonb_typeof(v_items) = 'array' AND jsonb_array_length(v_items) > 0
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e
                     WHERE NULLIF(e->>'product_id', '') IS NULL) THEN

    SELECT CASE WHEN COALESCE(t.vat_enabled, true) THEN COALESCE(t.vat_rate, 15.5) ELSE 0 END
    INTO v_vat_rate FROM public.tenants t WHERE t.id = caller_tenant;

    -- Same VAT-inclusive split as cartStore.getTax: only standard-rated
    -- lines contribute, deposits are excluded (stored on the order itself).
    SELECT COALESCE(SUM(
      CASE WHEN COALESCE(e->>'vat_treatment', 'standard') IN ('zero_rated', 'exempt') THEN 0
           ELSE (COALESCE((e->>'price')::NUMERIC, 0) * COALESCE((e->>'qty')::NUMERIC, 1)
                 * (1 - COALESCE((e->>'discount')::NUMERIC, (e->>'itemDiscount')::NUMERIC, 0) / 100))
                * (v_vat_rate / (100 + v_vat_rate))
      END), 0)
    INTO v_tax FROM jsonb_array_elements(v_items) e;

    SELECT jsonb_agg(jsonb_build_object(
      'product_id',   e->>'product_id',
      'qty',          COALESCE((e->>'qty')::NUMERIC, (e->>'quantity')::NUMERIC, 1),
      'name',         e->>'name',
      'sku',          e->>'sku',
      'unit_price',   COALESCE((e->>'price')::NUMERIC, (e->>'unit_price')::NUMERIC, 0),
      'discount',     COALESCE((e->>'discount')::NUMERIC, (e->>'itemDiscount')::NUMERIC, 0),
      'pour_variant', CASE WHEN jsonb_typeof(e->'pour_variant') = 'object'
                           THEN e->'pour_variant'->>'label' ELSE e->>'pour_variant' END,
      'pack',         CASE WHEN COALESCE(e->>'pack', 'false') IN ('true', 't', '1')
                           THEN 'true' ELSE 'false' END
    )) INTO v_mapped FROM jsonb_array_elements(v_items) e;

    -- Booking must not lose the payment: if the catalogue moved under the
    -- cart (price change, deleted product, out of stock) process_checkout
    -- raises -- catch it, keep the session paid but unbooked, log it, and
    -- let the vendor retry or book it by hand.
    BEGIN
      v_checkout := public.process_checkout(
        p_tenant_id  => caller_tenant,
        p_branch_id  => NULL,
        p_user_id    => auth.uid(),
        p_receipt_no => 'PAYNOW-' || sess.reference,
        p_status     => 'completed',
        p_type       => 'sale',
        p_pos_mode   => 'retail',
        p_subtotal   => sess.amount - v_tax,
        p_tax        => v_tax,
        p_discount   => 0,
        p_total      => sess.amount,
        p_payment_method => 'paynow',
        p_items      => v_mapped,
        p_client_ref => sess.id,
        p_sold_at    => sess.created_at
      );
      v_order_id := NULLIF(v_checkout->>'order_id', '')::UUID;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_book_err = MESSAGE_TEXT;
      INSERT INTO public.tenant_activity_log (tenant_id, actor_id, action, details)
      VALUES (caller_tenant, auth.uid(), 'paynow_booking_failed',
              jsonb_build_object('session_id', p_session_id, 'reference', sess.reference,
                                 'amount', sess.amount, 'error', v_book_err));
      RETURN jsonb_build_object('matched', false, 'booked', 'failed',
        'reason', v_book_err, 'session_id', p_session_id);
    END;

    UPDATE public.payment_sessions
    SET booked_at = NOW(), booked_order_id = v_order_id, updated_at = NOW()
    WHERE id = p_session_id;

    RETURN jsonb_build_object('matched', false, 'booked', 'order',
      'order_id', v_order_id, 'receipt_no', v_checkout->>'receipt_no',
      'already_processed', COALESCE((v_checkout->>'already_processed')::BOOLEAN, false),
      'session_id', p_session_id);
  END IF;

  -- (4) Invoice settlement: an EcoCash/Paynow receipt whose amount equals an
  -- open invoice's balance pays that invoice.
  v_invoice := public.match_open_invoice(caller_tenant, sess.amount, NULL);
  IF v_invoice IS NOT NULL THEN
    res := public.apply_invoice_payment(
      caller_tenant, v_invoice, sess.amount, 'paynow', NOW(),
      COALESCE(NULLIF(p_note, ''), 'Paynow ' || sess.reference), auth.uid()
    );
    UPDATE public.payment_sessions SET booked_at = NOW() WHERE id = p_session_id;
    RETURN res || jsonb_build_object('matched', true, 'booked', 'invoice', 'session_id', p_session_id);
  END IF;

  -- (5) Unmatched receipt.
  INSERT INTO public.transactions (
    tenant_id, order_id, branch_id, processed_by, type, method, amount,
    reference, status, notes
  ) VALUES (
    caller_tenant, NULL, NULL, auth.uid(), 'sale', 'paynow', sess.amount,
    sess.reference, 'completed', 'Paynow session ' || sess.reference
  )
  RETURNING id INTO new_txn_id;

  UPDATE public.payment_sessions SET booked_at = NOW() WHERE id = p_session_id;

  RETURN jsonb_build_object('matched', false, 'booked', 'receipt',
    'transaction_id', new_txn_id, 'session_id', p_session_id);
END;
$$;
REVOKE ALL ON FUNCTION public.approve_payment_session(UUID, TEXT) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.approve_payment_session(UUID, TEXT) TO authenticated;
