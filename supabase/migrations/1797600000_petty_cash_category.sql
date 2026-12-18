-- Petty Cash goes standalone (was ERP-add-on only): a category on each
-- transaction so daily ops spend is reportable by what it was FOR
-- (cleaning, transport, meals...) — the first question every vendor asks
-- after "how much did we spend today".

ALTER TABLE public.petty_cash_transactions
  ADD COLUMN IF NOT EXISTS category TEXT;

CREATE INDEX IF NOT EXISTS idx_petty_cash_category
  ON public.petty_cash_transactions (tenant_id, category);
