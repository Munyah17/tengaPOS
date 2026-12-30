-- ZeePay gateway + platform gateway switches
--
-- Gateways are configured at two levels:
--   * platform_settings.payment_gateways -> { <code>: { enabled, label, tagline } }
--     is the super-admin master switch for every gateway we add. Public-read
--     (the POS needs to know which buttons to draw); writes stay super-admin
--     via the existing platform_settings policy.
--   * tenants.<gateway>_* columns hold the vendor's own credentials -- a
--     vendor with no ZeePay key sees no ZeePay button regardless of the
--     platform switch.
--
-- payment_sessions.provider distinguishes which gateway a session belongs to
-- (Paynow rows predating this default to 'paynow'). The session lifecycle is
-- identical either way, so approve_payment_session's booking flow just works
-- -- except it hardcoded method='paynow' on the transaction leg; re-create it
-- recording the session's provider instead.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS zeepay_api_key TEXT,
  ADD COLUMN IF NOT EXISTS zeepay_webhook_secret TEXT;

ALTER TABLE public.payment_sessions
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'paynow';
CREATE INDEX IF NOT EXISTS idx_payment_sessions_provider ON public.payment_sessions(provider);

INSERT INTO public.platform_settings (key, value) VALUES
  ('payment_gateways', '{
    "paynow": {"enabled": true,  "label": "Paynow", "tagline": "EcoCash · OneMoney · InnBucks · Omari"},
    "zeepay": {"enabled": false, "label": "ZeePay", "tagline": "EcoCash PIN push · InnBucks · Omari · cards"}
  }')
-- Already-seeded rows keep whatever the super admin set; new gateways merge in.
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value || platform_settings.value;

-- approve_payment_session: same body as 1800200000, but the booked receipt/
-- transaction legs record the session's provider ('paynow'/'zeepay') instead
-- of always 'paynow'.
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
  v_provider TEXT;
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

  v_provider := COALESCE(NULLIF(sess.provider, ''), 'paynow');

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

  IF EXISTS (SELECT 1 FROM public.desktop_license_purchases
             WHERE payment_ref = sess.reference) THEN
    UPDATE public.payment_sessions SET booked_at = NOW() WHERE id = p_session_id;
    RETURN jsonb_build_object('matched', false, 'booked', 'platform_purchase', 'session_id', p_session_id);
  END IF;

  v_items := sess.order_data->'items';
  IF v_items IS NOT NULL AND jsonb_typeof(v_items) = 'array' AND jsonb_array_length(v_items) > 0
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) e
                     WHERE NULLIF(e->>'product_id', '') IS NULL) THEN

    SELECT CASE WHEN COALESCE(t.vat_enabled, true) THEN COALESCE(t.vat_rate, 15.5) ELSE 0 END
    INTO v_vat_rate FROM public.tenants t WHERE t.id = caller_tenant;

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

    BEGIN
      v_checkout := public.process_checkout(
        p_tenant_id  => caller_tenant,
        p_branch_id  => NULL,
        p_user_id    => auth.uid(),
        p_receipt_no => upper(v_provider) || '-' || sess.reference,
        p_status     => 'completed',
        p_type       => 'sale',
        p_pos_mode   => 'retail',
        p_subtotal   => sess.amount - v_tax,
        p_tax        => v_tax,
        p_discount   => 0,
        p_total      => sess.amount,
        p_payment_method => v_provider,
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

  v_invoice := public.match_open_invoice(caller_tenant, sess.amount, NULL);
  IF v_invoice IS NOT NULL THEN
    res := public.apply_invoice_payment(
      caller_tenant, v_invoice, sess.amount, v_provider, NOW(),
      COALESCE(NULLIF(p_note, ''), initcap(v_provider) || ' ' || sess.reference), auth.uid()
    );
    UPDATE public.payment_sessions SET booked_at = NOW() WHERE id = p_session_id;
    RETURN res || jsonb_build_object('matched', true, 'booked', 'invoice', 'session_id', p_session_id);
  END IF;

  INSERT INTO public.transactions (
    tenant_id, order_id, branch_id, processed_by, type, method, amount,
    reference, status, notes
  ) VALUES (
    caller_tenant, NULL, NULL, auth.uid(), 'sale', v_provider, sess.amount,
    sess.reference, 'completed', initcap(v_provider) || ' session ' || sess.reference
  )
  RETURNING id INTO new_txn_id;

  UPDATE public.payment_sessions SET booked_at = NOW() WHERE id = p_session_id;

  RETURN jsonb_build_object('matched', false, 'booked', 'receipt',
    'transaction_id', new_txn_id, 'session_id', p_session_id);
END;
$$;
REVOKE ALL ON FUNCTION public.approve_payment_session(UUID, TEXT) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.approve_payment_session(UUID, TEXT) TO authenticated;
