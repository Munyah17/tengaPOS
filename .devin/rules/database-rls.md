---
description: "RLS, RPC and data-layer rules for db.js, dataLayer, and migrations"
trigger: glob
globs: "src/lib/db.js, src/lib/dataLayer.js, src/lib/demoDb.js, src/lib/supabase.js, supabase/migrations/**"
---

# Database & Data-Layer Rules

- Every new tenant-owned table: `tenant_id` column + RLS enable + tenant-scoped policy in the SAME migration. Add `branch_id` where branch scoping applies.
- Policies must derive tenant from `auth.uid()` → users mapping, never from a client-supplied id. `branch_id IS NULL` products are shared across all branches — that's the documented public-row exception.
- After `CREATE FUNCTION`: `REVOKE EXECUTE ... FROM public` and `FROM anon`. Grant `authenticated` only for user-facing RPCs (`process_checkout`); grant `service_role` for internal functions. SECURITY DEFINER functions must `SET search_path` and re-check tenant authorization internally.
- `productVisibleAtBranch` in `db.js` mirrors the `branch_scope_products` RLS policy — always update both together.
- `db.js` write paths must carry client-generated UUIDs/refs for idempotency (offline retries replay them).
- Do NOT touch session storage-key logic or the legacy-key migration in `supabase.js` without reading the inline comments — changing them has signed out every logged-in cashier on deploy before.
- A token signed under a rotated key fails as "stale", not "expired" — reuse the `isStaleJwtError`/`refreshSessionOnce` retry pattern for new reads rather than bare `throw error`.
