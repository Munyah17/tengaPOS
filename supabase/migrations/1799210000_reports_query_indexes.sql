-- Reports/dashboards hang at peak data volume: every metrics query scans
-- transactions/orders/order_items by tenant_id + created_at ranges, and the
-- order_items->orders embed joins on order_id -- none of which had indexes
-- (these tables predate the migrations folder). Zero-row RLS probes return
-- instantly, so this only ever showed up for real tenants under load.

-- Covers all report/dashboard transaction scans:
--   eq tenant_id, eq status, gte/lte created_at
CREATE INDEX IF NOT EXISTS idx_transactions_tenant_status_created
  ON public.transactions(tenant_id, status, created_at);

-- Staff "my dashboard" variant of the same scans, filtered on processed_by
CREATE INDEX IF NOT EXISTS idx_transactions_tenant_processed_created
  ON public.transactions(tenant_id, processed_by, created_at);

-- Covers orders!inner(tenant_id, created_at) embed filters
CREATE INDEX IF NOT EXISTS idx_orders_tenant_created
  ON public.orders(tenant_id, created_at);

-- order_items -> orders embed joins on order_id; without this the join
-- seq-scans order_items once per order row
CREATE INDEX IF NOT EXISTS idx_order_items_order_id
  ON public.order_items(order_id);
