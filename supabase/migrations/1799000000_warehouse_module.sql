-- Warehouse module (Wholesale Mode): WMS foundation.
--
-- Real warehouse operations, modelled on a beverage-manufacturer floor:
-- locations/bays, fleet & forklift logs, drivers, the gate logbook,
-- SHEQ inspections, timesheets, signed staff issues ("drinkage"), and
-- returnable load units (pallets / crates / layer boards).
--
-- Dispatches + dispatch_items ship as schema only in this migration --
-- the staged -> loaded -> gate-out -> delivered workflow UI lands in the
-- next phase; the tables are here so route breakages (dispatch_id on
-- stock_write_offs) and the gate log can link to them already.

-- 0) Extend the write-off reason taxonomy for warehouse losses ───────────────
ALTER TABLE public.stock_write_offs DROP CONSTRAINT IF EXISTS stock_write_offs_reason_check;
ALTER TABLE public.stock_write_offs ADD CONSTRAINT stock_write_offs_reason_check
  CHECK (reason IN (
    'damaged', 'expired', 'customer_return', 'supplier_shortage',
    'supplier_damaged', 'theft', 'sub_par', 'staff_issue',
    'route_damage', 'destroyed', 'other'));
ALTER TABLE public.stock_write_offs
  ADD COLUMN IF NOT EXISTS dispatch_id UUID;

-- 1) Locations: zones -> bays -> slots ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.warehouse_locations (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  zone           TEXT NOT NULL,
  bay            TEXT NOT NULL,
  slot           TEXT,
  purpose        TEXT NOT NULL DEFAULT 'storage'
    CHECK (purpose IN ('storage', 'receiving', 'dispatch', 'quarantine', 'returns', 'staff', 'other')),
  capacity_units NUMERIC,
  notes          TEXT,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, zone, bay, slot)
);
CREATE INDEX IF NOT EXISTS idx_warehouse_locations_tenant ON public.warehouse_locations(tenant_id) WHERE is_active;

-- 2) Fleet: trucks, vans, forklifts (own fleet -- workshop 'vehicles' is the
--    customer-vehicle registry, a different domain) ──────────────────────────
CREATE TABLE IF NOT EXISTS public.fleet_vehicles (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  reg_no           TEXT NOT NULL,
  name             TEXT,
  vehicle_type     TEXT NOT NULL DEFAULT 'truck'
    CHECK (vehicle_type IN ('truck', 'van', 'bakkie', 'forklift', 'other')),
  make             TEXT,
  model            TEXT,
  year             INT,
  capacity_tonnes  NUMERIC,
  status           TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'in_service', 'downed', 'retired')),
  odo_km           NUMERIC,
  next_service_odo NUMERIC,
  next_service_date DATE,
  notes            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, reg_no)
);

CREATE TABLE IF NOT EXISTS public.fleet_service_records (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  vehicle_id     UUID NOT NULL REFERENCES public.fleet_vehicles(id) ON DELETE CASCADE,
  service_date   DATE NOT NULL DEFAULT CURRENT_DATE,
  service_type   TEXT NOT NULL DEFAULT 'service'
    CHECK (service_type IN ('service', 'repair', 'inspection', 'other')),
  odo_km         NUMERIC,
  engine_hours   NUMERIC,
  cost           NUMERIC CHECK (cost >= 0),
  provider       TEXT,
  next_due_odo   NUMERIC,
  next_due_date  DATE,
  notes          TEXT,
  created_by     UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fleet_service_vehicle ON public.fleet_service_records(vehicle_id, service_date DESC);

-- 3) Drivers ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.drivers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  phone         TEXT,
  license_no    TEXT,
  license_class TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  user_id       UUID REFERENCES public.users(id) ON DELETE SET NULL, -- link when the driver is also staff
  notes         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4) Equipment daily log (forklift pre-use / hours / defects) ────────────────
CREATE TABLE IF NOT EXISTS public.equipment_logs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES public.fleet_vehicles(id) ON DELETE CASCADE,
  log_date   DATE NOT NULL DEFAULT CURRENT_DATE,
  shift_label TEXT,
  hours_run  NUMERIC CHECK (hours_run >= 0),
  checklist  JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{item, ok}]
  issues     TEXT,
  result     TEXT NOT NULL DEFAULT 'pass' CHECK (result IN ('pass', 'attention', 'fail')),
  logged_by  UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_equipment_logs_vehicle ON public.equipment_logs(vehicle_id, log_date DESC);

-- 5) Gate log: the yard logbook & stamp ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.gate_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  direction   TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  vehicle_reg TEXT NOT NULL,
  driver_name TEXT,
  purpose     TEXT NOT NULL DEFAULT 'delivery'
    CHECK (purpose IN ('delivery', 'collection', 'dispatch', 'visitor', 'maintenance', 'other')),
  dispatch_id UUID, -- FK added below once dispatches exists
  seal_no     TEXT,
  notes       TEXT,
  logged_by   UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gate_log_tenant ON public.gate_log(tenant_id, created_at DESC);

-- 6) Dispatches (schema now, workflow UI next phase) ─────────────────────────
CREATE TABLE IF NOT EXISTS public.dispatches (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  dispatch_no      TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'staged', 'loaded', 'dispatched', 'delivered', 'completed', 'cancelled')),
  route_name       TEXT,
  driver_id        UUID REFERENCES public.drivers(id) ON DELETE SET NULL,
  vehicle_id       UUID REFERENCES public.fleet_vehicles(id) ON DELETE SET NULL,
  origin_branch_id UUID REFERENCES public.branches(id) ON DELETE SET NULL,
  delivery_date    DATE,
  gate_out_at      TIMESTAMPTZ,
  gate_in_at       TIMESTAMPTZ,
  staged_by        UUID REFERENCES public.users(id) ON DELETE SET NULL,
  loaded_by        UUID REFERENCES public.users(id) ON DELETE SET NULL,
  dispatched_by    UUID REFERENCES public.users(id) ON DELETE SET NULL, -- the stamp
  signed_by        TEXT,  -- receiver's signature name on delivery
  notes            TEXT,
  created_by       UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, dispatch_no)
);

CREATE TABLE IF NOT EXISTS public.dispatch_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  dispatch_id   UUID NOT NULL REFERENCES public.dispatches(id) ON DELETE CASCADE,
  order_id      UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  product_id    UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name  TEXT NOT NULL,
  qty_planned   NUMERIC NOT NULL CHECK (qty_planned >= 0),
  qty_loaded    NUMERIC CHECK (qty_loaded >= 0),
  qty_delivered NUMERIC CHECK (qty_delivered >= 0),
  qty_returned  NUMERIC CHECK (qty_returned >= 0),
  notes         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dispatch_items_dispatch ON public.dispatch_items(dispatch_id);

ALTER TABLE public.stock_write_offs
  DROP CONSTRAINT IF EXISTS stock_write_offs_dispatch_id_fkey,
  ADD CONSTRAINT stock_write_offs_dispatch_id_fkey
    FOREIGN KEY (dispatch_id) REFERENCES public.dispatches(id) ON DELETE SET NULL;

ALTER TABLE public.gate_log
  DROP CONSTRAINT IF EXISTS gate_log_dispatch_id_fkey,
  ADD CONSTRAINT gate_log_dispatch_id_fkey
    FOREIGN KEY (dispatch_id) REFERENCES public.dispatches(id) ON DELETE SET NULL;

-- 7) SHEQ / housekeeping inspections ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.sheq_checks (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  area              TEXT NOT NULL,           -- 'Bay 3', 'Yard', 'Cold room'
  category          TEXT NOT NULL DEFAULT 'safety'
    CHECK (category IN ('cleaning', 'safety', 'security', 'equipment', 'lighting', 'organising', 'other')),
  checklist         JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{item, ok}]
  result            TEXT NOT NULL DEFAULT 'pass' CHECK (result IN ('pass', 'attention', 'fail')),
  corrective_action TEXT,
  checked_by        UUID REFERENCES public.users(id) ON DELETE SET NULL,
  checked_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sheq_checks_tenant ON public.sheq_checks(tenant_id, checked_at DESC);

-- 8) Timesheets: actual clock in/out against the roster ──────────────────────
CREATE TABLE IF NOT EXISTS public.shift_timesheets (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  shift_id      UUID REFERENCES public.staff_shifts(id) ON DELETE SET NULL,
  work_date     DATE NOT NULL DEFAULT CURRENT_DATE,
  clock_in      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  clock_out     TIMESTAMPTZ,
  break_minutes INT NOT NULL DEFAULT 0 CHECK (break_minutes >= 0),
  notes         TEXT,
  recorded_by   UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_shift_timesheets_tenant ON public.shift_timesheets(tenant_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_shift_timesheets_open ON public.shift_timesheets(user_id) WHERE clock_out IS NULL;

-- 9) Staff issues ("drinkage"): goods issued to staff, signed for ────────────
CREATE TABLE IF NOT EXISTS public.staff_issues (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id    UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name  TEXT NOT NULL,
  qty           NUMERIC NOT NULL CHECK (qty > 0),
  unit_cost     NUMERIC,
  total_value   NUMERIC,
  recipient_id  UUID REFERENCES public.users(id) ON DELETE SET NULL,
  recipient_name TEXT NOT NULL,
  signature     TEXT NOT NULL, -- typed full name, same proof model as transfer sign-off
  note          TEXT,
  write_off_id  UUID REFERENCES public.stock_write_offs(id) ON DELETE SET NULL,
  issued_by     UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_staff_issues_tenant ON public.staff_issues(tenant_id, created_at DESC);

-- One atomic call: deduct stock, write the issue record AND the write-off
-- row so the loss register keeps the value-at-cost view in one place.
CREATE OR REPLACE FUNCTION public.issue_staff_goods(
  p_tenant_id UUID, p_product_id UUID, p_qty NUMERIC,
  p_recipient_id UUID, p_recipient_name TEXT, p_signature TEXT,
  p_note TEXT DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  caller_tenant UUID; caller_role TEXT;
  src RECORD; v_deduct NUMERIC; v_cost NUMERIC; v_wo_id UUID; v_issue_id UUID;
BEGIN
  SELECT tenant_id, role INTO caller_tenant, caller_role FROM public.users WHERE id = auth.uid();
  IF caller_tenant IS NULL OR caller_tenant != p_tenant_id THEN
    RAISE EXCEPTION 'Not authorized for this tenant';
  END IF;
  IF caller_role NOT IN ('vendor', 'shop_manager', 'supervisor') THEN
    RAISE EXCEPTION 'Not authorized to issue stock to staff';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN RAISE EXCEPTION 'Quantity must be greater than zero'; END IF;
  IF p_signature IS NULL OR btrim(p_signature) = '' THEN RAISE EXCEPTION 'Recipient signature is required'; END IF;

  SELECT * INTO src FROM public.products WHERE id = p_product_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF src.id IS NULL THEN RAISE EXCEPTION 'Product not found'; END IF;
  IF src.is_service THEN RAISE EXCEPTION 'Services don''t carry stock'; END IF;

  v_deduct := LEAST(p_qty, COALESCE(src.stock_qty, 0));
  UPDATE public.products
    SET stock_qty = COALESCE(src.stock_qty, 0) - v_deduct, updated_at = NOW()
    WHERE id = p_product_id;
  v_cost := src.cost_price;

  INSERT INTO public.stock_write_offs
    (tenant_id, product_id, product_name, qty, reason, affects_stock,
     unit_cost, total_value, note, created_by)
  VALUES
    (p_tenant_id, p_product_id, src.name, p_qty, 'staff_issue', TRUE,
     v_cost, p_qty * COALESCE(v_cost, 0), 'Issued to staff: ' || p_recipient_name, auth.uid())
  RETURNING id INTO v_wo_id;

  INSERT INTO public.staff_issues
    (tenant_id, product_id, product_name, qty, unit_cost, total_value,
     recipient_id, recipient_name, signature, note, write_off_id, issued_by)
  VALUES
    (p_tenant_id, p_product_id, src.name, p_qty, v_cost, p_qty * COALESCE(v_cost, 0),
     p_recipient_id, p_recipient_name, btrim(p_signature), p_note, v_wo_id, auth.uid())
  RETURNING id INTO v_issue_id;

  RETURN jsonb_build_object('issue_id', v_issue_id, 'stock_qty', COALESCE(src.stock_qty, 0) - v_deduct, 'qty_deducted', v_deduct);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.issue_staff_goods(UUID, UUID, NUMERIC, UUID, TEXT, TEXT, TEXT) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.issue_staff_goods(UUID, UUID, NUMERIC, UUID, TEXT, TEXT, TEXT) TO authenticated;

-- 10) Load units: pallets, crates, layer boards (returnable packaging) ────────
CREATE TABLE IF NOT EXISTS public.load_units (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_type   TEXT NOT NULL CHECK (unit_type IN ('pallet', 'crate', 'layer_board', 'other')),
  code        TEXT,
  status      TEXT NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'in_use', 'with_customer', 'damaged', 'retired')),
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL, -- who's holding it when with_customer
  location_id UUID REFERENCES public.warehouse_locations(id) ON DELETE SET NULL,
  notes       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, unit_type, code)
);

-- RLS: warehouse ops are manager-floor work ──────────────────────────────────
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'warehouse_locations', 'fleet_vehicles', 'fleet_service_records', 'drivers',
    'equipment_logs', 'gate_log', 'dispatches', 'dispatch_items',
    'sheq_checks', 'shift_timesheets', 'staff_issues', 'load_units'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "%s_tenant_access" ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY "%s_tenant_access" ON public.%I FOR ALL
         USING (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY[''vendor'', ''shop_manager'', ''supervisor'']))
         WITH CHECK (tenant_id = get_user_tenant_id() AND get_user_role() = ANY (ARRAY[''vendor'', ''shop_manager'', ''supervisor'']))',
      t, t);
  END LOOP;
END $$;
