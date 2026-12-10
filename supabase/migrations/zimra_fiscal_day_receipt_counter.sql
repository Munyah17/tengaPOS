-- ZIMRA per-fiscal-day receipt counter + getConfig cache
-- FDMS receiptCounter counts receipts within the current fiscal day
-- (restarts at 1 on every openDay); last_receipt_global_no is the
-- separate lifelong counter. applicable_taxes caches the tax table
-- returned by GetConfig so receipts can use FDMS-assigned tax IDs.

ALTER TABLE public.tenant_fiscal_configs
  ADD COLUMN IF NOT EXISTS fiscal_day_receipt_counter INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS applicable_taxes           JSONB;
