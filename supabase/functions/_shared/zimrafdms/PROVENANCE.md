# Vendored zimra-fdms core

Source: npm package `zimra-fdms` v0.4.1 (MIT, see LICENSE).
Copied from `node_modules/zimra-fdms/dist/core/` — the platform-neutral fiscal
engine (no node:* imports, runs on Deno unchanged).

## Why vendored instead of npm-imported

This code signs legal fiscal receipts and runs alongside every tenant's device
private keys. Vendoring freezes the exact reviewed bytes: no registry-side or
postinstall supply-chain mutation can reach production without an explicit,
diffable update to this directory. It also removes runtime npm-resolution as a
failure mode in the edge runtime.

## Updating

1. Review the upstream diff (https://github.com/munashe-chivandire/zimra-fdms)
2. Copy the new `dist/core/*.js` + `*.d.ts` here, update the version below
3. Re-run the conformance harness: `tests/zimra-conformance.ts`

Vendored version: 0.4.1 (24 Dec 2026)
