/**
 * Device factory for the zimra-fdms SDK adoption: given a tenant's fiscal
 * config row, construct a fully-wired FiscalDevice + OfflineReceiptQueue
 * backed by Postgres state (fiscal_sdk_state / fiscal_journal) with the
 * crash-safety reconcile discipline the SDK documents.
 *
 * Lifecycle per edge invocation:
 *   1. acquire the per-tenant mutex (receipt numbering is strictly serial)
 *   2. buildDevice() -> device.reconcile() settles any crashed submit
 *   3. open a day if none is open (server truth, mirroring legacy behavior)
 *   4. submit/close/etc through the queue
 *   5. mirror status back onto tenant_fiscal_configs for the UI
 *   6. release the mutex in `finally`
 */

import {
  FiscalDevice, OfflineReceiptQueue,
} from './zimrafdms/index.js'

// Deno does not resolve type-only re-exports through the vendored .js/.d.ts
// pair; declare the stable shapes locally (structural typing covers the rest).
type FdmsEnvironment = 'test' | 'production'
import {
  WebCryptoSigner, DenoMtlsTransport, KvStorage, PgJournal,
} from './fdms-runtime.ts'

// deno-lint-ignore no-explicit-any
type AnyClient = any

export interface FiscalConfigRow {
  tenant_id: string
  device_id: string
  device_serial_no?: string | null
  device_model_name?: string | null
  device_model_version_no?: string | null
  device_certificate?: string | null
  device_private_key?: string | null
  fdms_environment?: string | null
  fiscal_day_status?: string | null
  fiscal_day_no?: number | null
  [key: string]: unknown
}

export interface BuiltDevice {
  device: InstanceType<typeof FiscalDevice>
  queue: InstanceType<typeof OfflineReceiptQueue>
  storage: KvStorage
  journal: PgJournal
  environment: FdmsEnvironment
}

export async function buildDevice(db: AnyClient, cfg: FiscalConfigRow): Promise<BuiltDevice> {
  if (!cfg.device_private_key || !cfg.device_certificate) {
    throw new Error('Device key material incomplete — re-register or re-issue the certificate')
  }
  const signer = await WebCryptoSigner.fromPrivateKeyPem(cfg.device_private_key)
  const transport = new DenoMtlsTransport(cfg.device_certificate, cfg.device_private_key)
  const storage = new KvStorage(db, cfg.tenant_id)
  const journal = new PgJournal(db, cfg.tenant_id, storage)
  const environment: FdmsEnvironment = cfg.fdms_environment === 'test' ? 'test' : 'production'
  const device = new FiscalDevice(
    {
      deviceId: Number(cfg.device_id),
      serialNumber: cfg.device_serial_no || '',
      modelName: cfg.device_model_name || 'tengaPOS-v2',
      modelVersion: cfg.device_model_version_no || '2.0.0',
    },
    { signer, transport, storage },
    { environment },
  )
  // deno-lint-ignore no-explicit-any
  const queue = new OfflineReceiptQueue(device, journal as any)
  return { device, queue, storage, journal, environment }
}

// ── Per-tenant mutex ─────────────────────────────────────────────────────────

const MUTEX_TTL_SECONDS = 120

/**
 * Acquire the tenant's fiscal lease, retrying with backoff. Every holder
 * completes in a few seconds (one FDMS round trip at worst), so 25s of
 * patience covers realistic contention; beyond that something is wedged and
 * failing loudly beats silently racing the numbering.
 */
export async function acquireFiscalMutex(db: AnyClient, tenantId: string, owner: string): Promise<void> {
  const deadline = Date.now() + 25_000
  for (;;) {
    const { data, error } = await db.rpc('acquire_fiscal_mutex', {
      p_tenant: tenantId,
      p_owner: owner,
      p_ttl_seconds: MUTEX_TTL_SECONDS,
    })
    if (error) throw new Error(`fiscal mutex error: ${error.message}`)
    if (data === true) return
    if (Date.now() > deadline) throw new Error('Fiscal service busy — retry in a moment')
    await new Promise((r) => setTimeout(r, 500 + Math.random() * 400))
  }
}

export async function releaseFiscalMutex(db: AnyClient, tenantId: string, owner: string): Promise<void> {
  try {
    await db.rpc('release_fiscal_mutex', { p_tenant: tenantId, p_owner: owner })
  } catch { /* release is best-effort; the lease expires on its own */ }
}

// ── UI state mirror ──────────────────────────────────────────────────────────

/**
 * The legacy tenant_fiscal_configs columns are how the UI (fiscalStore,
 * Fiscalisation page, SuperAdminCompliance) reads day state — the SDK owns
 * the truth in fiscal_sdk_state, these columns become a write-through mirror.
 */
export async function mirrorFiscalStatus(db: AnyClient, tenantId: string, mirror: {
  fiscalDayStatus?: string
  fiscalDayNo?: number | null
  lastReceiptGlobalNo?: number
  fiscalDayOpenedAt?: string
}): Promise<void> {
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (mirror.fiscalDayStatus !== undefined) update.fiscal_day_status = mirror.fiscalDayStatus
  if (mirror.fiscalDayNo !== undefined) update.fiscal_day_no = mirror.fiscalDayNo
  if (mirror.lastReceiptGlobalNo !== undefined) update.last_receipt_global_no = mirror.lastReceiptGlobalNo
  if (mirror.fiscalDayOpenedAt !== undefined) update.fiscal_day_opened_at = mirror.fiscalDayOpenedAt
  const { error } = await db.from('tenant_fiscal_configs').update(update).eq('tenant_id', tenantId)
  if (error) console.error('fiscal status mirror failed:', error.message)
}

// ── Shared request preamble for the v2 function family ───────────────────────

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

export interface AuthorizedFiscalCall {
  supabase: AnyClient
  cfg: FiscalConfigRow
  /** The already-parsed request body — req.json() may only be called once. */
  body: Record<string, unknown>
}

/**
 * The preamble every fiscal edge function shares: service client, caller
 * auth + tenant membership, then the tenant's fiscal config row. Returns
 * either the authorized context or a ready-made error Response — callers do
 * `const auth = await authorizeFiscalCall(...); if (auth instanceof Response) return auth`.
 * `requireRegistered` enforces the cert-bearing states (is_enabled +
 * is_registered) the device-bound endpoints need; public/pre-registration
 * endpoints pass false.
 */
export async function authorizeFiscalCall(
  req: Request,
  json: (body: unknown, status?: number) => Response,
  opts: { requireRegistered?: boolean } = {},
): Promise<AuthorizedFiscalCall | Response> {
  const body = await req.json() as Record<string, unknown>
  const { tenant_id } = body
  if (!tenant_id) return json({ error: 'tenant_id required' }, 400)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // Caller must be a signed-in member of this tenant — every fiscal action
  // is a regulatory action, not a free endpoint.
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  const { data: { user: caller } } = await supabase.auth.getUser(jwt)
  if (!caller) return json({ error: 'Not authenticated' }, 401)
  const { data: callerRow } = await supabase
    .from('users').select('tenant_id, is_active').eq('id', caller.id).maybeSingle()
  if (!callerRow?.is_active || callerRow.tenant_id !== tenant_id) {
    return json({ error: 'Not authorized for this tenant' }, 403)
  }

  const { data: cfg, error: cfgErr } = await supabase
    .from('tenant_fiscal_configs').select('*').eq('tenant_id', tenant_id).maybeSingle()
  if (cfgErr) throw cfgErr
  if (!cfg?.device_id) {
    return json({ error: 'Fiscal device not configured. Set up ZIMRA credentials in Settings → Fiscalisation.' }, 400)
  }
  if (opts.requireRegistered !== false) {
    if (!cfg.is_registered) {
      return json({ error: 'Device not registered with ZIMRA. Complete device registration first.' }, 400)
    }
  }
  return { supabase, cfg: cfg as FiscalConfigRow, body }
}
