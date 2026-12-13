-- ============================================================
-- ACTIVATION CODE PLAINTEXT VAULT
-- desktop_activation_codes stores only code_hash + code_hint, so
-- a code can never be re-displayed to a Super Admin or a vendor
-- who lost it. This companion table holds the raw code for
-- retrieval. It has NO client RLS policies at all, which means
-- only the service role (Edge Functions) can read/write it; the
-- hash-verification path is unchanged, this is display-only.
-- Codes issued before this table existed have no row here and
-- keep showing the hint.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.desktop_activation_code_values (
  code_id    UUID PRIMARY KEY REFERENCES public.desktop_activation_codes(id) ON DELETE CASCADE,
  code       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.desktop_activation_code_values ENABLE ROW LEVEL SECURITY;
-- Intentionally no policies: anon/authenticated get nothing,
-- service_role bypasses RLS and is the only reader/writer.
