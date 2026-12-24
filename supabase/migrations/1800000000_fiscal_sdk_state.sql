-- Fiscal device state for the zimra-fdms SDK adoption.
--
-- fiscal_sdk_state: key-value store backing the SDK's Storage interface —
-- the fiscal-day state, the pending-submit crash marker, the highest issued
-- receipt global number, and the journal commit cursor. One row per key so
-- every write is atomic per key (the crash-safety guarantee rests on it).
--
-- fiscal_journal: append-only offline-receipt journal backing the SDK's
-- Journal interface. The bigserial id IS the cursor position; rows are
-- inserted once and never rewritten.
--
-- Both tables are service-role only: device state is as sensitive as the
-- keys it protects (it determines legal receipt numbering), and no client
-- ever has a legitimate read.

CREATE TABLE IF NOT EXISTS public.fiscal_sdk_state (
  tenant_id   UUID        NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  key         TEXT        NOT NULL,
  value       TEXT        NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE IF NOT EXISTS public.fiscal_journal (
  id          BIGSERIAL   PRIMARY KEY,
  tenant_id   UUID        NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  record      TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fiscal_journal_tenant ON public.fiscal_journal(tenant_id, id);

ALTER TABLE public.fiscal_sdk_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_journal ENABLE ROW LEVEL SECURITY;

-- No policies for anyone: even service_role bypasses RLS, and the absence of
-- policies means authenticated/anon get nothing. Explicit REVOKE per the
-- data-layer rules so no role can reach these tables through PostgREST.
REVOKE ALL ON public.fiscal_sdk_state FROM PUBLIC;
REVOKE ALL ON public.fiscal_sdk_state FROM anon;
REVOKE ALL ON public.fiscal_sdk_state FROM authenticated;
REVOKE ALL ON public.fiscal_journal FROM PUBLIC;
REVOKE ALL ON public.fiscal_journal FROM anon;
REVOKE ALL ON public.fiscal_journal FROM authenticated;

-- ── Per-tenant fiscal mutex ────────────────────────────────────────────────
-- Receipt numbering is a strictly serial critical section: two concurrent
-- edge invocations that both restore state at globalNo N both sign N+1, and
-- the loser eats an RCPT012 Red (day unclosable without ZIMRA). PostgREST
-- gives no session affinity, so pg_advisory_lock cannot span the FDMS round
-- trip — this is a lease-row mutex instead: acquisition is one atomic
-- INSERT/conditional-UPDATE, a crashed holder's lease expires by TTL.
CREATE TABLE IF NOT EXISTS public.fiscal_mutex (
  tenant_id    UUID        PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  owner        TEXT        NOT NULL,
  acquired_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.fiscal_mutex ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fiscal_mutex FROM PUBLIC;
REVOKE ALL ON public.fiscal_mutex FROM anon;
REVOKE ALL ON public.fiscal_mutex FROM authenticated;

-- Returns true when the caller now holds the lease: either the row did not
-- exist, or the previous lease had expired (or already belonged to the
-- caller). A live lease owned by someone else returns false.
CREATE OR REPLACE FUNCTION public.acquire_fiscal_mutex(
  p_tenant UUID, p_owner TEXT, p_ttl_seconds INT
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  got BOOLEAN;
BEGIN
  INSERT INTO public.fiscal_mutex (tenant_id, owner, acquired_at)
  VALUES (p_tenant, p_owner, NOW())
  ON CONFLICT (tenant_id) DO UPDATE
    SET owner = EXCLUDED.owner, acquired_at = NOW()
    WHERE public.fiscal_mutex.acquired_at < NOW() - (p_ttl_seconds || ' seconds')::INTERVAL
       OR public.fiscal_mutex.owner = EXCLUDED.owner;
  GET DIAGNOSTICS got = ROW_COUNT;
  RETURN got;
END;
$$;

-- Release only ever fires for the owner — a crashed-and-stolen lease must
-- not be deletable by the stale original holder.
CREATE OR REPLACE FUNCTION public.release_fiscal_mutex(
  p_tenant UUID, p_owner TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.fiscal_mutex WHERE tenant_id = p_tenant AND owner = p_owner;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_fiscal_mutex(UUID, TEXT, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.acquire_fiscal_mutex(UUID, TEXT, INT) FROM anon;
REVOKE ALL ON FUNCTION public.acquire_fiscal_mutex(UUID, TEXT, INT) FROM authenticated;
REVOKE ALL ON FUNCTION public.release_fiscal_mutex(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_fiscal_mutex(UUID, TEXT) FROM anon;
REVOKE ALL ON FUNCTION public.release_fiscal_mutex(UUID, TEXT) FROM authenticated;
