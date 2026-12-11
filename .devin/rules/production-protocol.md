---
description: "TengaPOS core production rules (always-on)"
trigger: always_on
---

# TengaPOS Core Rules

Offline-first multi-tenant POS: React 19 + Vite SPA + Capacitor, Supabase (RLS is the security boundary), Dexie offline queue, Vercel-hosted.

## Architecture & data access

- All Supabase access goes through `src/lib/db.js`; the 7 core pages (Dashboard, POS, Inventory, Orders, Transactions, Reports, Staff) import via `src/lib/dataLayer.js` for demo-mode branching. Never call `supabase` from pages/components, and no business logic in components — it lives in `src/lib/` or Edge Functions.
- Tenant-scoped reads/writes the user owns stay client-side under tenant-scoped RLS — that IS the security boundary and it is what makes offline sync possible. Do not route them through Edge Functions.
- Everything privileged is backend-ONLY: webhooks/callbacks, admin & platform ops, cross-tenant reads, payment verification, and anything using `service_role` — those live in Edge Functions or `api/` serverless routes, never the frontend.
- RLS on every table, scoped to `tenant_id` (+ `branch_id`). Never `using (true)` on tenant data.
- `service_role` = root. It exists ONLY in Edge Functions — never in `VITE_*`, frontend code, or git. A function using it must filter `tenant_id` explicitly on every query or it leaks across tenants.

## Auth, input safety & rate limiting

- Edge/API handlers take identity from the token (`supabase.auth.getUser(jwt)`), never from body params. Missing/invalid → 401/403 immediately.
- After authenticating, authorize: role AND tenant membership, then return only what the caller may see.
- Validate every input field (type, range, required) before any DB access → 400 on failure. Rate-limit mutation endpoints — auth, payment, staff-admin especially.
- Webhooks/callbacks: verify the signature before any DB write — Stripe `constructEvent`, Paynow hash (reference+amount+paynowreference+pollurl+status+integrationkey). Failed → 400, no partial state.

## Secrets, env & storage

- `VITE_*` vars are public by definition. Secrets → `supabase secrets` / Vercel env only. Never hardcode credentials; never commit `.env*` or `*.pem`.
- Storage: signed URLs for receipts/invoices/fiscal docs (`send-whatsapp-receipt` is the pattern). crypto-random UUID file paths, never user filenames. No public buckets except the documented `product-images`/`site-assets`.

## Errors & logging

- Generic client-facing errors (see `CHECKOUT_SAFE_ERROR_PATTERNS` allowlist in `db.js`); never raw error messages or stack traces to the client in production.
- Wrap handlers in try/catch → generic 500; log internally with IDs/status only — strip PII (emails, phones, IPs, bodies).

## Change management & testing

- Before any change, analyze downstream effects: data relationships, auth flows, authorization rules, user permissions, cross-feature interactions.
- Verify with the user before RLS/policy changes, auth-flow changes, structural refactors, or anything touching payments/fiscal. Destructive ops on live data are forbidden — migrations only via `supabase/migrations/` + CLI.
- Inline comments in this codebase document real production incidents — read surrounding comments before editing; treat them as postmortems.
- Definition of done: `npm run lint`, `npm test`, `npm run build` pass; happy path verified; no existing tests broken. Bug fixes need a reproduction step; payment/auth/data-deletion changes get extra-careful verification.
