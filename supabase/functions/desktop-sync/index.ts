// TengaPOS Desktop — Cloud Access sync API (v1).
// Implements docs/desktop-shell-ui-contract.md §3 against the schema in
// supabase/migrations/1788100000_cloud_access.sql.
//
// Deploy:  supabase functions deploy desktop-sync --no-verify-jwt
//
// Routes (prefix /v1), all device-signed (X-Device-Id + signature +
// timestamp, same envelope as desktop-license):
//   POST   /v1/push      depot → HO  upload local activities (informational)
//   POST   /v1/pull      depot → HO  fetch down-queue items after a seq
//   POST   /v1/ack       depot → HO  advance this device's down-sync cursor
//   GET    /v1/status    device      entitlement + server time probe
//
// Semantics (contract §3):
//   * Up-sync is activities-as-information only — never command/control.
//   * Down-sync items are merge-as-update payloads; the depot applies
//     them, then acks the seq. No ack → redelivery next pull.
//   * Entitlement: >=1 branch with cloud_access_enabled and an unexpired
//     cloud_access_paid_until. Lapse → 402; the depot keeps selling
//     locally and its queue simply stops moving.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import * as ed from 'https://esm.sh/@noble/ed25519@2.1.0'
import {
  sha256hex, sha256b64, b64decode,
} from '../_shared/license-utils.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-device-id, x-device-signature, x-device-timestamp',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

const ACTIVITY_KINDS = new Set(['sales_summary', 'stock_movement', 'session', 'error', 'custom'])
const MAX_BATCH = 500
const MAX_PULL = 200

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}
function err(code: string, message: string, status: number, retryable = false) {
  return json({ error: { code, message, retryable } }, status)
}

const adminClient = () =>
  createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } },
  )

function clientIp(req: Request): string | null {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null
}

async function logEvent(
  admin: ReturnType<typeof adminClient>,
  entry: { type: string; device_id?: string | null; tenant_id?: string | null; detail?: Record<string, unknown>; ip?: string | null },
) {
  try {
    await admin.from('desktop_license_events').insert({
      type: entry.type,
      device_id: entry.device_id ?? null,
      tenant_id: entry.tenant_id ?? null,
      detail: entry.detail ?? {},
      ip: entry.ip ?? null,
    })
  } catch { /* event logging never blocks the request */ }
}

/** Verify the X-Device-* envelope. Accepts every encoding deployed clients
 *  have used — see the postmortem in desktop-license/index.ts. */
async function deviceFromSignature(
  req: Request,
  path: string,
  bodyText: string,
  admin: ReturnType<typeof adminClient>,
) {
  const deviceId = req.headers.get('x-device-id')
  const sigB64 = req.headers.get('x-device-signature')
  const ts = req.headers.get('x-device-timestamp')
  if (!deviceId || !sigB64 || !ts) return null
  const skew = Math.abs(Date.now() - Date.parse(ts))
  if (!isFinite(skew) || skew > 5 * 60 * 1000) return null

  const { data: device } = await admin
    .from('desktop_devices')
    .select('*')
    .eq('id', deviceId)
    .maybeSingle()
  if (!device || device.status === 'revoked') return null

  const pathVariants = [
    path,
    `/desktop-sync${path}`,
    `/functions/v1/desktop-sync${path}`,
  ]
  const hashVariants = [await sha256b64(bodyText), await sha256hex(bodyText)]
  let ok = false
  const sig = b64decode(sigB64)
  const pub = b64decode(device.public_key)
  outer: for (const p of pathVariants) {
    for (const h of hashVariants) {
      try {
        ok = await ed.verifyAsync(sig, new TextEncoder().encode(`${req.method}\n${p}\n${ts}\n${h}`), pub)
      } catch { ok = false }
      if (ok) break outer
    }
  }
  if (!ok) {
    await logEvent(admin, {
      type: 'signature_fail', device_id: device.id, tenant_id: device.tenant_id,
      detail: { path, claimed_device_id: deviceId }, ip: clientIp(req),
    })
  }
  return ok ? device : null
}

/** Cloud Access entitlement: >=1 branch enabled with unexpired paid_until. */
async function cloudAccessLive(
  admin: ReturnType<typeof adminClient>,
  tenantId: string,
): Promise<boolean> {
  const { count } = await admin
    .from('branches')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .eq('cloud_access_enabled', true)
    .gt('cloud_access_paid_until', new Date().toISOString())
  return (count || 0) > 0
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  const admin = adminClient()
  const url = new URL(req.url)
  const path = url.pathname
    .replace(/^\/functions\/v1/, '')
    .replace(/^\/desktop-sync/, '') || '/'
  const bodyText = req.method === 'GET' ? '' : await req.text()
  let body: Record<string, unknown> = {}
  try { body = bodyText ? JSON.parse(bodyText) : {} } catch {
    return err('bad_json', 'Request body must be JSON', 400)
  }
  const now = new Date().toISOString()

  try {
    const device = await deviceFromSignature(req, path, bodyText, admin)
    if (!device) return err('unauthorized', 'Device signature invalid or device unknown', 401)
    const tenantId = device.tenant_id as string

    const entitled = await cloudAccessLive(admin, tenantId)
    if (!entitled) {
      // Lapsed/unsubscribed tenants get a clean 402 — the depot mutes its
      // worker and keeps running on local data (contract §3, lapse rule).
      return err('cloud_access_lapsed', 'Cloud Access is not active for this tenant', 402, true)
    }

    // ─── POST /v1/push — up-sync ingest ─────────────────────────
    if (path === '/v1/push' && req.method === 'POST') {
      const activities = body.activities
      if (!Array.isArray(activities) || !activities.length) {
        return err('bad_request', 'activities[] required', 400)
      }
      if (activities.length > MAX_BATCH) {
        return err('bad_request', `max ${MAX_BATCH} activities per push`, 400)
      }
      const rows = []
      for (const a of activities) {
        if (
          typeof a?.activity_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(a.activity_id) ||
          typeof a?.kind !== 'string' || !ACTIVITY_KINDS.has(a.kind) ||
          typeof a?.occurred_at !== 'string' || !isFinite(Date.parse(a.occurred_at)) ||
          typeof a?.payload !== 'object' || a.payload === null
        ) {
          return err('bad_request', 'each activity needs activity_id(uuid), kind, occurred_at(iso), payload(object)', 400)
        }
        rows.push({
          activity_id: a.activity_id,
          tenant_id: tenantId,
          device_id: device.id,
          kind: a.kind,
          occurred_at: a.occurred_at,
          payload: a.payload,
        })
      }
      // Dedupe on retry: (device_id, activity_id) is unique — re-pushed
      // rows after a failed ack are ignored, not double-counted.
      const { data: inserted, error: insErr } = await admin
        .from('cloud_activities')
        .upsert(rows, { onConflict: 'device_id,activity_id', ignoreDuplicates: true })
        .select('id')
      if (insErr) return err('ingest_failed', insErr.message, 500, true)
      return json({ accepted: inserted?.length ?? 0, duplicates: rows.length - (inserted?.length ?? 0), server_time: now })
    }

    // ─── POST /v1/pull — down-sync fetch ────────────────────────
    if (path === '/v1/pull' && req.method === 'POST') {
      const lastSeq = Number(body.last_seq) || 0
      const limit = Math.min(Number(body.limit) || MAX_PULL, MAX_PULL)
      const { data: items, error: qErr } = await admin
        .from('cloud_sync_items')
        .select('seq, kind, branch_id, payload, created_at')
        .eq('tenant_id', tenantId)
        .gt('seq', lastSeq)
        .order('seq', { ascending: true })
        .limit(limit)
      if (qErr) return err('query_failed', qErr.message, 500, true)
      const list = items || []
      return json({
        items: list,
        latest_seq: list.length ? list[list.length - 1].seq : lastSeq,
        has_more: list.length === limit,
        server_time: now,
      })
    }

    // ─── POST /v1/ack — advance down-sync cursor ────────────────
    if (path === '/v1/ack' && req.method === 'POST') {
      const lastSeq = Number(body.last_seq)
      if (!Number.isInteger(lastSeq) || lastSeq < 0) {
        return err('bad_request', 'last_seq must be a non-negative integer', 400)
      }
      const { error: uErr } = await admin
        .from('cloud_sync_cursors')
        .upsert({ device_id: device.id, last_seq: lastSeq, last_pulled_at: now })
      if (uErr) return err('ack_failed', uErr.message, 500, true)
      return json({ ok: true, last_seq: lastSeq, server_time: now })
    }

    // ─── GET /v1/status ─────────────────────────────────────────
    if (path === '/v1/status' && req.method === 'GET') {
      return json({ entitled: true, device_status: device.status, server_time: now })
    }

    return err('not_found', 'Unknown route', 404)
  } catch (e) {
    console.error('desktop-sync error', path, e)
    return err('internal', 'Internal error', 500, true)
  }
})
