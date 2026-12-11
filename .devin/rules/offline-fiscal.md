---
description: "Offline sync queue and ZIMRA/FDMS fiscal compliance rules"
trigger: glob
globs: "src/db/**, src/lib/offlineSync.js, src/lib/offlineCache.js, src/lib/fiscalApi.js, fdms-live.mts, submit-check.mts, zimra-*.mjs, supabase/functions/zimra-*/**"
---

# Offline Queue & ZIMRA Fiscal Rules

- Sync-queue writes must be idempotent (client refs/UUIDs) — offline retries replay operations and must never double-post a sale.
- Never silently drop queue items: business-logic failures → `failed` state for human review; transient/offline failures retry without a cap. (`db.version(2)` exists because an old retry cap permanently stranded sales.)
- `syncQueue` schema changes require a new Dexie `db.version(N)` + upgrade — never edit an existing version block.
- ZIMRA/FDMS is compliance-critical: device certs, signatures, and receipt numbering are legally meaningful. Bugs here are a legal issue, not just a defect.
- NEVER commit `*.pem`, device keys/certs, or credentials from `fdms-live.mts`/`zimra-*-test.mjs` scripts — they're local-only test files; keep them untracked or gitignored.
- Verify with the user before ANY change to `supabase/functions/zimra-*` or `fdms-live.mts`, and require live-sandbox verification after — no "it compiles, ship it".
