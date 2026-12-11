---
description: "Security rules for Supabase Edge Functions and Vercel API routes"
trigger: glob
globs: "supabase/functions/**, api/**"
---

# Edge Function / API Rules (Deno TypeScript — keep type-clean)

- Get identity from the token: `supabase.auth.getUser(jwt)` (or admin client verify). NEVER trust `user_id`/`tenant_id` in the request body for authorization. Missing/invalid → 401/403 immediately.
- After authenticating, authorize: verify caller's role AND tenant membership before reads/writes (developer/admin hierarchy excepted per `docs/ROLES.md`).
- Validate every input field (type, range, required) before DB access → 400 on failure. Rate-limit mutations, especially auth/payment/staff-admin endpoints.
- Webhooks: `paynow-callback` verifies the Paynow hash (reference+amount+paynowreference+pollurl+status+integrationkey) — keep it; `stripe-webhook` must use `constructEvent` verification. Failed → 400, no DB writes, no partial state.
- Storage: signed URLs only for receipts/invoices/fiscal docs (`send-whatsapp-receipt` is the pattern). UUID file paths, never user filenames. Public buckets only for `product-images`/`site-assets`.
- Wrap handlers in try/catch → generic 500 to client; log internally with IDs/status only (strip emails, phones, IPs, bodies).
- `service_role` calls bypass RLS — every query they make must filter `tenant_id` explicitly or it leaks across tenants.
