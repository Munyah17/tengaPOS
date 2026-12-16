-- Orders gain the same FDMS identity stamp documents already carry
-- (documents.fdms_receipt_global_no). zimra-submit-receipt writes these when
-- a POS sale is submitted so receipt REPRINTS can show the fiscal day/global
-- no that was actually issued, not whatever day happens to be open today.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS fdms_receipt_global_no INT,
  ADD COLUMN IF NOT EXISTS fdms_fiscal_day_no     INT;
