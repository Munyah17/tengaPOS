-- fiscal_receipts predates the FDMS v7.2 compliance ledger shape. The table
-- already existed when 1787700000_fdms_compliance ran, so its
-- CREATE TABLE IF NOT EXISTS was a no-op and the columns below never reached
-- prod. Effect: every zimra-submit-receipt ledger insert failed (column does
-- not exist) → empty ledger → fiscal history blank, and zimra-close-day's
-- counter SELECT failed → zero counters sent → FiscalDayCloseFailed.
-- All statements are idempotent (IF NOT EXISTS) so this is safe to re-run.

ALTER TABLE public.fiscal_receipts
  ADD COLUMN IF NOT EXISTS receipt_type       TEXT NOT NULL DEFAULT 'FiscalInvoice',
  ADD COLUMN IF NOT EXISTS receipt_date       TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS receipt_currency   TEXT NOT NULL DEFAULT 'USD',
  -- ReceiptTax[] and Payment[] exactly as submitted to FDMS — closeDay
  -- aggregates SaleByTax / SaleTaxByTax / BalanceByMoneyType from these.
  ADD COLUMN IF NOT EXISTS receipt_taxes      JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS receipt_payments   JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- fdms_submitted = FDMS accepted the receipt (including Grey/Red flagged —
  -- they still count toward counters). false = never reached FDMS.
  ADD COLUMN IF NOT EXISTS fdms_submitted     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS fdms_validation_errors JSONB,
  -- POS sale linkage: documents link via document_id, POS orders via order_id.
  ADD COLUMN IF NOT EXISTS order_id           UUID REFERENCES public.orders(id) ON DELETE SET NULL;

-- Spec requires one row per (tenant, global receipt no) — the pre-existing
-- table never got this constraint.
CREATE UNIQUE INDEX IF NOT EXISTS fiscal_receipts_global_no_uniq
  ON public.fiscal_receipts (tenant_id, receipt_global_no);

CREATE INDEX IF NOT EXISTS fiscal_receipts_day_idx
  ON public.fiscal_receipts (tenant_id, fiscal_day_no);

CREATE INDEX IF NOT EXISTS fiscal_receipts_order_idx
  ON public.fiscal_receipts (order_id);
