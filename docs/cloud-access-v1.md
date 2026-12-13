# Cloud Access v1 — Head Office & Depot Model

**Status:** DRAFT, pending sign-off.
**Companions:** `desktop-license-api-v1.md` (device auth), `desktop-shell-ui-contract.md` (shell-side sync contract §3).

## The product

TengaPOS Desktop ships in two forms:

| | Product A — Offline | Product B — Online + Cloud Access |
|---|---|---|
| Price | $150 once-off | Desktop licence + **$5/month per branch** |
| Connectivity | Activation once, then offline forever; update check-ins only | Periodic sync to Cloud Access |
| Database | Local | Local — syncs up and down |

Cloud Access is a **paid add-on subscription**, never a dependency: depots run their sites on local DB regardless. Lapsed subscription → portal locked, depots unaffected.

## Roles

- **Head Office** — the Cloud Access portal. Administration and management *only*: monitoring, branch management, tasks, billing, ERP (still a separate paid add-on), names, settings, global/branch config. ~80% read-only. **Nothing operational** — no POS, no till functions, nothing staff-facing.
- **Depots** — the desktop installs at sites/branches. Each works its site on local data; HO manages through sync.

## Sync semantics

### Down-sync (HO → depot) — merge-as-update

HO pushes configs, inventory/catalogue updates, messages/tasks, branch metadata, ERP payloads. Each item is applied as an **update, never a replacement**:

- Item-level `version`/`updated_at`; last-write-wins on the item's own fields.
- Untouched keys/rows survive; a down-sync never re-provisions a depot.
- Payloads queue server-side while a depot is offline; applied on next pull.

### Up-sync (depot → HO) — activities as information

Periodic upload of local activity — sales summaries, stock movements, session events — for HO processing and reporting. Informational ingest, not command-and-control.

## Entitlement & billing

- Per-branch: `branches.cloud_access_enabled` + `cloud_access_paid_until`. Portal access requires ≥1 branch with unexpired `cloud_access_paid_until`.
- Payment flow mirrors `branch_requests`: tenant picks branch + months → Paynow/Stripe/cash → webhook/approval stamps `paid_until`.
- Lapse: `paid_until` passes → portal views return a locked state. Depot sync endpoints reject device-auth pushes from lapsed tenants (device keeps its local data; queue just doesn't move).

## Phase plan

1. **Phase 1 (this doc's schema):** entitlement columns, `cloud_access_requests`, `cloud_sync_items` (down queue), `cloud_activities` (up ingest), per-device sync cursors, RLS.
2. **Phase 2:** billing checkout wiring ($5/branch/mo through existing Paynow/Stripe/cash plumbing).
3. **Phase 3:** Head Office portal UI — vendor-only section in the webapp: branch monitoring (read-mostly), branch create/manage, tasks, names, Global Config fan-out (one config → all branches) or per-branch overrides.
4. **Phase 4:** desktop shell sync worker (spec already in `desktop-shell-ui-contract.md` §3).

## Dashboard scope rule

Deliberately **no features that have no part in administration and management**. The portal is departments and administration — owner's control tower — never a till.
