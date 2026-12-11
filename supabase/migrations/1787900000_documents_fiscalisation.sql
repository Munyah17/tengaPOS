-- FDMS v7.2: fiscalise formal invoices, not just POS receipts.
-- An invoice is fiscalised the first time it leaves 'draft' (the tax point is
-- issuance, same as the POS checkout). These columns stamp which fiscal
-- receipt the document produced so it is only submitted once and the QR
-- can be shown/reprinted on the document later.
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS fiscalised_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fdms_receipt_global_no INT,
  ADD COLUMN IF NOT EXISTS fiscal_qr_url TEXT;

-- Link each fiscal receipt back to the document that produced it (nullable —
-- POS receipts have no document row).
ALTER TABLE public.fiscal_receipts
  ADD COLUMN IF NOT EXISTS document_id UUID REFERENCES public.documents(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS fiscal_receipts_document_idx
  ON public.fiscal_receipts (document_id);
