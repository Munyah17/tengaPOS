---
description: "TengaPOS core production rules (always-on)"
trigger: always_on
---

# TengaPOS Core Rules

Offline-first multi-tenant POS: React 19 + Vite SPA + Capacitor, Supabase (RLS is the security boundary), Dexie offline queue, Vercel-hosted.

- All Supabase access goes through `src/lib/db.js`; the 7 core pages (Dashboard, POS, Inventory, Orders, Transactions, Reports, Staff) import via `src/lib/dataLayer.js` for demo-mode branching. Never call `supabase` from pages/components.
- RLS on every table, scoped to `tenant_id` (+ `branch_id`). Never `using (true)` on tenant data. `service_role` key exists ONLY in Edge Functions — never in `VITE_*`, frontend code, or git.
- `VITE_*` vars are public. Secrets → `supabase secrets` / Vercel env. Never commit `.env*` or `*.pem`.
- Webhooks/callbacks: verify Paynow hash / Stripe signature before any DB write. Failed → 400.
- Errors: generic messages to clients (see `CHECKOUT_SAFE_ERROR_PATTERNS` allowlist in `db.js`); details logged internally, no PII.
- Inline comments in this codebase document real production incidents — read surrounding comments before editing; treat them as postmortems.
- Verify with the user before RLS/policy changes, auth-flow changes, structural refactors, or anything touching payments/fiscal. No destructive DB ops on live tenants — migrations only via `supabase/migrations/` + CLI.
- Definition of done: `npm run lint`, `npm test`, `npm run build` pass; happy path verified. Bug fixes need a reproduction step.
