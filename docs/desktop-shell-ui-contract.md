# TengaPOS Desktop Shell — UI & Sync Contract

**Status:** DRAFT, for implementation in the desktop shell repo (`TengaPOS Desktop Real`, Visual Studio project). Nothing in this repo implements these — this is the binding spec for that codebase.
**Companion doc:** `desktop-license-api-v1.md` (auth, lease, entitlements).

This covers three shell-side pieces: the **About** dialog, the **Window** menu, and the **Cloud Access sync layer**.

---

## 1. About TengaPOS

Autodesk-style modal, opened from a **Help → About TengaPOS** menu item (and any in-app About entry the shell already has). Read-only, public-safe. No secrets — never the device private key, never the activation code, never the signing private key (which doesn't exist client-side anyway).

### Contents

| Row | Source |
|---|---|
| Product name + logo | static |
| Version | build-time constant compiled into the shell |
| Copyright | `Copyright © {current year} TengaPOS. All rights reserved.` |
| Website | `https://www.tengapos.co.zw` |
| Licence status | from the locally stored lease (§3 of the API doc): `Active`, `Overdue — grace until {grace_until}`, `Revoked`, `Not activated` |
| Licensed to | `device.name` / tenant business name as returned at activation |
| Lease expires | `lease.expires_at` (grey text "grace until {grace_until}" appended) |
| Last check-in | timestamp of last successful `POST /v1/checkin` |

Behaviour notes:

- Pull license fields from the **last stored lease + last check-in response** — the About dialog must work fully offline. Never block it on a network call.
- If no activation exists, show `Licence: Not activated` with a one-line "Activate" hint pointing at the activation screen — not a dead end.

---

## 2. Window menu

Native menu-bar **Window** menu between *View* and *Help*. Standard desktop-windowing items:

| Item | Behaviour | Shortcut |
|---|---|---|
| Minimize | `window.minimize()` | Ctrl+M |
| Maximize / Zoom | toggle maximize | — |
| Full Screen | toggle | F11 |
| Always on Top | toggle `setAlwaysOnTop`, checkable, state persisted | — |
| Reload | reload the embedded web view (dev/broken-state recovery) | Ctrl+R |
| Toggle Developer Tools | hidden behind a shift-modifier or debug flag — not for production users | Ctrl+Shift+I |
| — separator — | | |
| Close Window | `window.close()` | Alt+F4 (platform) |

Electron: this is a `Menu.buildFromTemplate` `role`-based menu — `minimize`, `zoom`/`togglefullscreen`, `close` are built-in roles; "Always on Top" and "Reload" are custom items calling `BrowserWindow` methods. If the shell is WPF/WebView2 instead, the same items map to `WindowState`, `Topmost`, `CoreWebView2.Reload()`, and `CoreWebView2.OpenDevToolsWindow()`.

Persisted: `alwaysOnTop` only. Everything else is session state.

---

## 3. Cloud Access sync layer — Head Office / depot model

The desktop is a **depot**: self-sufficient, works fully offline, survives Cloud Access lapses. The Cloud Access portal is **Head Office**: administration and management only. This section defines the client-side contract; the server-side tables/portal live in the webapp repo.

### Direction 1 — Down-sync (Head Office → depot)

HO pushes: configurations, inventory/catalogue updates, messages/tasks, branch metadata, ERP payloads.

**Merge, never replace.** Every down-synced item is applied as an **update to local data**:

- A pushed config key updates that key locally; untouched keys survive.
- A pushed SKU updates that SKU's fields; the rest of the catalogue is untouched.
- Each item carries a `version`/`updated_at`; last-write-wins on the item's own fields, never whole-table replacement.
- The depot may be mid-shift offline — down-sync payloads queue server-side and apply on next sync.

### Direction 2 — Up-sync (depot → Head Office)

Periodic upload of local **activities as information**: sales summaries, stock movements, session events, operational log — same shape as the existing `POST /v1/reports` batch (§2.4 of the API doc), extended kinds. Up-sync is for HO processing/reporting; it is **not** live command-and-control.

### Non-negotiables

- **Offline-first floor**: nothing the depot needs to sell ever requires the cloud. Cloud Access down is an empty queue, not a broken till.
- **Cloud Access lapse**: subscription lapses → portal access revoked server-side; the depot keeps running on its local DB untouched.
- **Authority**: HO writes reach the depot as updates only in the scoped categories above. The depot is never re-provisioned by a down-sync.
- Sync endpoints ride the same `X-Device-*` device-auth as check-in; payloads inside the same Ed25519 envelope.

Client implementation: a sync worker in the shell — periodic up-sync flush + pull-for-down-sync on the same timer, applied to the local DB through the merge rules above. Payload schemas land in the API doc as `v1` additions once the server side ships.
