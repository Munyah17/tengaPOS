-- ============================================================
-- CLOUD ACCESS — Head Office & Depot ($5/month/branch)
-- Design: docs/cloud-access-v1.md
--
-- Cloud Access is a paid add-on subscription: the tenant's Head
-- Office portal monitors and administers branches whose desktop
-- depots sync up and down. Entitlement is per-branch; the portal
-- needs >= 1 branch with an unexpired cloud_access_paid_until.
-- Lapse locks the portal only -- depots keep running on local DB.
-- ============================================================

-- ─── 1. Per-branch entitlement ────────────────────────────────

ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS cloud_access_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS cloud_access_paid_until TIMESTAMPTZ;

-- ─── 2. Subscription payment requests ────────────────────────
-- Mirrors branch_requests: tenant picks branch + months, pays
-- via Paynow/Stripe/cash; webhook or staff approval stamps
-- paid_until and flips the branch entitlement on.

CREATE TABLE IF NOT EXISTS public.cloud_access_requests (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id  UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  months     INT NOT NULL DEFAULT 1 CHECK (months BETWEEN 1 AND 12),
  amount     NUMERIC(10,2) NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('cash', 'stripe', 'paynow')),
  status     TEXT NOT NULL DEFAULT 'pending'
             CHECK (status IN ('pending', 'paid', 'approved', 'rejected', 'cancelled')),
  paid_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  decided_by UUID
);

CREATE INDEX IF NOT EXISTS idx_car_tenant ON public.cloud_access_requests(tenant_id);

-- Link the payment ledger row back to its request, same as
-- branch_request_id on signup_checkouts.
ALTER TABLE public.signup_checkouts
  ADD COLUMN IF NOT EXISTS cloud_access_request_id UUID REFERENCES public.cloud_access_requests(id);

ALTER TABLE public.cloud_access_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_read_own_cloud_access_requests" ON public.cloud_access_requests;
CREATE POLICY "tenant_read_own_cloud_access_requests"
  ON public.cloud_access_requests FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));

DROP POLICY IF EXISTS "vendor_insert_cloud_access_requests" ON public.cloud_access_requests;
CREATE POLICY "vendor_insert_cloud_access_requests"
  ON public.cloud_access_requests FOR INSERT
  WITH CHECK (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid() AND role = 'vendor'));

-- ─── 3. Down-sync queue (Head Office → depot) ────────────────
-- Items are applied by the depot as merge-as-update, never
-- replacement. branch_id NULL = global fan-out to every branch.

CREATE TABLE IF NOT EXISTS public.cloud_sync_items (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq        BIGINT GENERATED ALWAYS AS IDENTITY,
  tenant_id  UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id  UUID REFERENCES public.branches(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('config', 'inventory', 'message', 'task', 'branch', 'erp')),
  payload    JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_csi_tenant_seq ON public.cloud_sync_items(tenant_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS idx_csi_seq ON public.cloud_sync_items(seq);

ALTER TABLE public.cloud_sync_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_read_own_sync_items" ON public.cloud_sync_items;
CREATE POLICY "tenant_read_own_sync_items"
  ON public.cloud_sync_items FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));

DROP POLICY IF EXISTS "vendor_insert_sync_items" ON public.cloud_sync_items;
CREATE POLICY "vendor_insert_sync_items"
  ON public.cloud_sync_items FOR INSERT
  WITH CHECK (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid() AND role = 'vendor'));

-- ─── 4. Up-sync ingest (depot → Head Office) ─────────────────
-- Periodic local activity received as information for HO
-- reporting. Inserted by the sync edge function (service role)
-- after device auth; portal reads via tenant-scoped RLS.

CREATE TABLE IF NOT EXISTS public.cloud_activities (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NOT NULL,                       -- client-generated, dedupe on retry
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id   UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  device_id   UUID REFERENCES public.desktop_devices(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('sales_summary', 'stock_movement', 'session', 'error', 'custom')),
  occurred_at TIMESTAMPTZ NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ca_dedupe ON public.cloud_activities(device_id, activity_id);
CREATE INDEX IF NOT EXISTS idx_ca_tenant_time ON public.cloud_activities(tenant_id, occurred_at DESC);

ALTER TABLE public.cloud_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_read_own_activities" ON public.cloud_activities;
CREATE POLICY "tenant_read_own_activities"
  ON public.cloud_activities FOR SELECT
  USING (tenant_id IN (SELECT tenant_id FROM public.users WHERE id = auth.uid()));

-- ─── 5. Per-device down-sync cursor ──────────────────────────
-- Each depot tracks how far through cloud_sync_items.seq it has
-- merged; pulled via the sync function, updated on ack.

CREATE TABLE IF NOT EXISTS public.cloud_sync_cursors (
  device_id      UUID PRIMARY KEY REFERENCES public.desktop_devices(id) ON DELETE CASCADE,
  last_seq       BIGINT NOT NULL DEFAULT 0,
  last_pulled_at TIMESTAMPTZ
);

ALTER TABLE public.cloud_sync_cursors ENABLE ROW LEVEL SECURITY;

-- No client policies: devices are not JWT users; cursors are
-- read/written only by the sync edge function (service role).

-- ─── 6. Helpers ───────────────────────────────────────────────

-- Vendor-facing: is Cloud Access currently live for this tenant?
-- (At least one branch with an unexpired entitlement.)
CREATE OR REPLACE FUNCTION public.tenant_has_cloud_access(p_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.branches
    WHERE tenant_id = p_tenant_id
      AND cloud_access_enabled
      AND cloud_access_paid_until IS NOT NULL
      AND cloud_access_paid_until > NOW()
  );
$$;

-- Staff-facing (cash path): approve a request, stamp the branch
-- entitlement to max(now, existing paid_until) + months.
CREATE OR REPLACE FUNCTION public.approve_cloud_access_request(p_request_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_req   public.cloud_access_requests%ROWTYPE;
  v_until TIMESTAMPTZ;
BEGIN
  IF NOT public.is_active_app_user() THEN
    RAISE EXCEPTION 'Only platform staff can confirm payments';
  END IF;

  SELECT * INTO v_req FROM public.cloud_access_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Request not found';
  END IF;
  IF v_req.status NOT IN ('pending', 'paid') THEN
    RAISE EXCEPTION 'Request already decided';
  END IF;

  v_until := GREATEST(
    COALESCE((SELECT cloud_access_paid_until FROM public.branches WHERE id = v_req.branch_id), NOW()),
    NOW()
  ) + (v_req.months || ' months')::INTERVAL;

  UPDATE public.branches
    SET cloud_access_enabled = TRUE, cloud_access_paid_until = v_until
    WHERE id = v_req.branch_id AND tenant_id = v_req.tenant_id;

  UPDATE public.cloud_access_requests
    SET status = 'approved', paid_until = v_until, decided_at = NOW(), decided_by = auth.uid()
    WHERE id = v_req.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.tenant_has_cloud_access(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tenant_has_cloud_access(UUID) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.approve_cloud_access_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_cloud_access_request(UUID) TO authenticated;
