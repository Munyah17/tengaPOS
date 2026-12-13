-- Desktop license purchases: record HOW the money arrived. Cash sales
-- closed in person are real revenue — previously the only ways in were
-- Paynow settlement ($150) or staff-issue ($0 freebie), so cash deals
-- were invisible to the Billing page and unprovable as paid-vs-free.

ALTER TABLE public.desktop_license_purchases
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'paynow'
    CHECK (provider IN ('paynow', 'stripe', 'cash', 'staff'));

-- Existing rows: staff-issued were complimentary; self-purchases paid via
-- a payment_session ref are Paynow (the only self-pay rail that existed).
UPDATE public.desktop_license_purchases SET provider = 'staff' WHERE source = 'staff';
UPDATE public.desktop_license_purchases SET provider = 'stripe'
  WHERE source = 'self' AND payment_ref IS NOT NULL AND payment_ref LIKE 'stripe:%';

-- Index the paid feed the Billing page aggregates.
CREATE INDEX IF NOT EXISTS idx_dlp_paid_provider ON public.desktop_license_purchases(provider, status);
