-- FDMS v7.2 compliance fixes.
-- 1) products.hs_code — ZIMRA requires a real 4/8-digit National Harmonized
--    System code per receipt line for VAT payers (RCPT047/048); the old
--    '00000000' placeholder passed format validation but is fabricated data.
-- 2) tenant_fiscal_configs.last_receipt_date — lets submitReceipt clamp
--    receiptDate strictly after the previous receipt (RCPT030).
-- 3) tenant_fiscal_configs.taxpayer_day_end_notification_hrs — synced from
--    getConfig alongside taxpayer_day_max_hrs (RCPT041 day-length limit).
-- 4) fiscal_receipts — per-receipt ledger of what was actually submitted to
--    FDMS and whether it was accepted. closeDay counters must be built from
--    THIS ledger (FDMS validates counters against the receipts it received),
--    not from the transactions table which includes never-submitted sales.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS hs_code TEXT;

ALTER TABLE public.tenant_fiscal_configs
  ADD COLUMN IF NOT EXISTS last_receipt_date TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS taxpayer_day_end_notification_hrs INT;

CREATE TABLE IF NOT EXISTS public.fiscal_receipts (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  fiscal_day_no         INT NOT NULL,
  receipt_type          TEXT NOT NULL DEFAULT 'FiscalInvoice',
  receipt_global_no     INT NOT NULL,
  receipt_counter       INT NOT NULL,
  receipt_date          TIMESTAMPTZ NOT NULL,
  receipt_currency      TEXT NOT NULL DEFAULT 'USD',
  invoice_no            TEXT,
  receipt_total         NUMERIC(21,2) NOT NULL DEFAULT 0,
  -- ReceiptTax[] and Payment[] exactly as submitted to FDMS — closeDay
  -- aggregates SaleByTax / SaleTaxByTax / BalanceByMoneyType from these.
  receipt_taxes         JSONB NOT NULL DEFAULT '[]',
  receipt_payments      JSONB NOT NULL DEFAULT '[]',
  -- fdms_submitted = FDMS accepted the receipt (including Grey/Red flagged
  -- ones — they still count toward counters). false = never reached FDMS.
  fdms_submitted        BOOLEAN NOT NULL DEFAULT false,
  fdms_receipt_id       BIGINT,
  fdms_validation_errors JSONB,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, receipt_global_no)
);

CREATE INDEX IF NOT EXISTS fiscal_receipts_day_idx
  ON public.fiscal_receipts (tenant_id, fiscal_day_no);

ALTER TABLE public.fiscal_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_read_fiscal_receipts" ON public.fiscal_receipts;
CREATE POLICY "tenant_read_fiscal_receipts"
  ON public.fiscal_receipts FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));

DROP POLICY IF EXISTS "app_users_manage_fiscal_receipts" ON public.fiscal_receipts;
CREATE POLICY "app_users_manage_fiscal_receipts"
  ON public.fiscal_receipts FOR ALL
  USING (public.is_active_app_user())
  WITH CHECK (public.is_active_app_user());
