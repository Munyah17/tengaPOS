-- Reports/Dashboard totals, summed in the database instead of the browser.
--
-- PostgREST returns at most 1000 rows per request (max_rows) and says
-- nothing when it cuts a result short. The metrics fetchers downloaded raw
-- transactions and added them up client-side, so any tenant with more than
-- 1000 sales in a period got a plausible but far-too-low total (live
-- incident, Dec 2026: 4460 sales in a month, at most 1000 counted). One
-- aggregated row can't be truncated.
--
-- SECURITY INVOKER on purpose: the caller's own RLS (tenant scope plus
-- branch_scope_*) decides which rows are summed, exactly as it did for the
-- raw reads this replaces. p_tenant_id only narrows that, never widens it.
--
-- p_buckets holds the chart's boundaries (N period starts plus a closing
-- bound), computed by the client so days/months follow the shop's own
-- timezone. 'index' in the output is the 1-based bucket number.
CREATE OR REPLACE FUNCTION public.sales_rollup(
  p_tenant_id uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_buckets timestamptz[],
  p_processed_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY INVOKER
SET search_path TO 'public'
AS $function$
  WITH tx AS MATERIALIZED (
    SELECT t.order_id, t.branch_id, t.amount, t.created_at
    FROM transactions t
    WHERE t.tenant_id = p_tenant_id
      AND t.status = 'completed'
      AND t.created_at >= LEAST(p_start, p_buckets[1])
      AND (p_processed_by IS NULL OR t.processed_by = p_processed_by)
  ), period AS MATERIALIZED (
    SELECT * FROM tx
    WHERE created_at >= p_start AND (p_end IS NULL OR created_at <= p_end)
  ), sold_orders AS (
    SELECT o.id
    FROM orders o
    WHERE p_processed_by IS NULL
      AND o.tenant_id = p_tenant_id
      AND o.created_at >= p_start AND (p_end IS NULL OR o.created_at <= p_end)
    UNION ALL
    SELECT DISTINCT p.order_id
    FROM period p
    WHERE p_processed_by IS NOT NULL AND p.order_id IS NOT NULL
  ), products AS MATERIALIZED (
    SELECT oi.name, SUM(oi.qty) AS sold, SUM(oi.total) AS revenue
    FROM order_items oi
    JOIN sold_orders s ON s.id = oi.order_id
    GROUP BY oi.name
  )
  SELECT jsonb_build_object(
    'revenue', (SELECT COALESCE(SUM(amount), 0) FROM period),
    'orders', (SELECT COUNT(*) FROM period),
    'products_sold', (SELECT COALESCE(SUM(sold), 0) FROM products),
    'buckets', (
      SELECT COALESCE(jsonb_agg(to_jsonb(b)), '[]'::jsonb)
      FROM (
        SELECT width_bucket(created_at, p_buckets) AS index, SUM(amount) AS revenue, COUNT(*) AS orders
        FROM tx
        WHERE created_at >= p_buckets[1]
        GROUP BY 1
      ) b
    ),
    'branches', (
      SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.revenue DESC), '[]'::jsonb)
      FROM (
        SELECT p.branch_id, COALESCE(br.name, 'Unassigned') AS branch, SUM(p.amount) AS revenue, COUNT(*) AS orders
        FROM period p
        LEFT JOIN branches br ON br.id = p.branch_id
        GROUP BY p.branch_id, br.name
      ) b
    ),
    'top_products', (
      SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.revenue DESC), '[]'::jsonb)
      FROM (
        SELECT name, COALESCE(sold, 0) AS sold, COALESCE(revenue, 0) AS revenue
        FROM products
        ORDER BY 3 DESC
        LIMIT 5
      ) b
    )
  );
$function$;

REVOKE EXECUTE ON FUNCTION public.sales_rollup(uuid, timestamptz, timestamptz, timestamptz[], uuid) FROM public;
REVOKE EXECUTE ON FUNCTION public.sales_rollup(uuid, timestamptz, timestamptz, timestamptz[], uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.sales_rollup(uuid, timestamptz, timestamptz, timestamptz[], uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
