-- Petty Cash & Expenses: open expense recording to every till role, keep
-- float top-ups vendor-only, and add claim/reference/attachment support.
--
-- paid_from: 'float'   = spent out of the petty-cash float (reduces balance;
--                        balance may go NEGATIVE — that IS the record: the
--                        business owes the float back)
--            'personal' = staff spent their OWN money on business — a claim.
--                        Doesn't touch the float; tracked until a vendor marks
--                        reimbursed_at.
--
-- The old single FOR ALL policy let only vendor/shop_manager/supervisor do
-- everything. Split it: all five roles read + insert 'expense' rows;
-- 'topup' inserts stay vendor-only; update/delete stay manager-scoped.

ALTER TABLE public.petty_cash_transactions
  ADD COLUMN IF NOT EXISTS reference       TEXT,
  ADD COLUMN IF NOT EXISTS attachment_path TEXT,
  ADD COLUMN IF NOT EXISTS paid_from       TEXT NOT NULL DEFAULT 'float'
    CHECK (paid_from IN ('float', 'personal')),
  ADD COLUMN IF NOT EXISTS reimbursed_at   TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_petty_cash_claims
  ON public.petty_cash_transactions (tenant_id) WHERE paid_from = 'personal' AND reimbursed_at IS NULL;

DROP POLICY IF EXISTS "petty_cash_tenant_access" ON public.petty_cash_transactions;
DROP POLICY IF EXISTS "petty_cash_select"        ON public.petty_cash_transactions;
DROP POLICY IF EXISTS "petty_cash_insert_expense" ON public.petty_cash_transactions;
DROP POLICY IF EXISTS "petty_cash_insert_topup"   ON public.petty_cash_transactions;
DROP POLICY IF EXISTS "petty_cash_update"         ON public.petty_cash_transactions;
DROP POLICY IF EXISTS "petty_cash_delete"         ON public.petty_cash_transactions;

-- Every staff role reads the log — transparency is the point of the feature.
CREATE POLICY "petty_cash_select" ON public.petty_cash_transactions FOR SELECT
  USING (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor','cashier','shop_assistant']));

-- Anyone on a till can log what was spent (topups excluded — see below).
CREATE POLICY "petty_cash_insert_expense" ON public.petty_cash_transactions FOR INSERT
  WITH CHECK (tenant_id = public.get_user_tenant_id()
    AND type = 'expense'
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor','cashier','shop_assistant']));

-- Only the owner puts money INTO the float.
CREATE POLICY "petty_cash_insert_topup" ON public.petty_cash_transactions FOR INSERT
  WITH CHECK (tenant_id = public.get_user_tenant_id()
    AND type = 'topup'
    AND public.get_user_role() = 'vendor');

-- Corrections (incl. marking claims reimbursed) and deletions stay
-- manager-scoped, same split as refund_audit.
CREATE POLICY "petty_cash_update" ON public.petty_cash_transactions FOR UPDATE
  USING (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor']))
  WITH CHECK (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor']));

CREATE POLICY "petty_cash_delete" ON public.petty_cash_transactions FOR DELETE
  USING (tenant_id = public.get_user_tenant_id()
    AND public.get_user_role() = ANY (ARRAY['vendor','shop_manager','supervisor']));

-- Receipt/invoice images: private bucket, objects keyed
-- {tenant_id}/{uuid}.{ext}; signed URLs for viewing (product-images and
-- site-assets are the only public buckets, by design).
INSERT INTO storage.buckets (id, name, public)
VALUES ('petty-cash-receipts', 'petty-cash-receipts', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "petty_cash_receipts_insert" ON storage.objects;
CREATE POLICY "petty_cash_receipts_insert" ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'petty-cash-receipts'
    AND (storage.foldername(name))[1] = public.get_user_tenant_id()::text
  );

DROP POLICY IF EXISTS "petty_cash_receipts_select" ON storage.objects;
CREATE POLICY "petty_cash_receipts_select" ON storage.objects FOR SELECT
  USING (
    bucket_id = 'petty-cash-receipts'
    AND (storage.foldername(name))[1] = public.get_user_tenant_id()::text
  );
