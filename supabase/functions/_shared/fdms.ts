/**
 * Shared ZIMRA FDMS (Fiscal Device Gateway API) helpers for the zimra-*
 * edge functions. Endpoints and payload shapes follow ZIMRA's published
 * OpenAPI definitions:
 *   https://fdmsapi.zimra.co.zw/swagger/index.html      (production)
 *   https://fdmsapitest.zimra.co.zw/swagger/index.html  (test)
 *
 * /Public/v1 endpoints need no client certificate. /Device/v1 endpoints use
 * mutual TLS with the certificate ZIMRA issues at RegisterDevice.
 */
import { createHash } from 'node:crypto'
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

const FDMS_HOSTS: Record<string, string> = {
  production: 'https://fdmsapi.zimra.co.zw',
  test: 'https://fdmsapitest.zimra.co.zw',
}

// deno-lint-ignore no-explicit-any
export type FiscalConfig = Record<string, any>

export function fdmsBaseUrl(cfg: FiscalConfig): string {
  return FDMS_HOSTS[cfg.fdms_environment] || FDMS_HOSTS.production
}

// ── Caller authorisation ────────────────────────────────────────────────────

export const FISCAL_ADMIN_ROLES = ['vendor', 'shop_manager']
export const FISCAL_DAY_ROLES = ['vendor', 'shop_manager', 'supervisor']

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

/** Verifies the JWT, that the caller is an active member of `tenantId` (with
 *  one of `roles` when given) and that the tenant's paid fiscalisation add-on
 *  is active. Returns a service-role client. */
export async function authorizeFiscalCaller(
  req: Request, tenantId: string, roles?: string[],
): Promise<{ admin: SupabaseClient; userId: string; userName: string }> {
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  const { data: { user: caller } } = await admin.auth.getUser(jwt)
  if (!caller) throw new HttpError(401, 'Not authenticated')

  const { data: row } = await admin
    .from('users').select('tenant_id, role, is_active, name, tenants(features, fiscal_expires_at)')
    .eq('id', caller.id).maybeSingle()
  if (!row?.is_active || row.tenant_id !== tenantId) throw new HttpError(403, 'Not authorized for this tenant')
  if (roles && !roles.includes(row.role)) throw new HttpError(403, 'Your role is not allowed to do this')

  // deno-lint-ignore no-explicit-any
  const tenant = row.tenants as any
  const expired = tenant?.fiscal_expires_at && new Date(tenant.fiscal_expires_at) < new Date()
  if (tenant?.features?.fiscalisation !== true || expired) {
    throw new HttpError(402, 'The ZIMRA Fiscalisation subscription is not active — renew it in Settings to continue.')
  }
  return { admin, userId: caller.id, userName: row.name || caller.email || 'user' }
}

export async function loadFiscalConfig(admin: SupabaseClient, tenantId: string): Promise<FiscalConfig> {
  const { data, error } = await admin.from('tenant_fiscal_configs').select('*').eq('tenant_id', tenantId).maybeSingle()
  if (error) throw error
  if (!data) throw new HttpError(400, 'Fiscal device not configured. Save your ZIMRA details on the Fiscalisation page first.')
  return data
}

export function requireDeviceId(cfg: FiscalConfig): number {
  const id = Number(String(cfg.device_id ?? '').trim())
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'Device ID must be the number ZIMRA issued for this device (digits only).')
  }
  return id
}

// ── Dates and money ─────────────────────────────────────────────────────────

/** FDMS wants local (Zimbabwe, UTC+2, no DST) time without a zone suffix. */
export function fdmsDate(d: Date): string {
  return new Date(d.getTime() + 2 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, '')
}

export const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
export const cents = (n: number) => Math.round(round2(n) * 100)
const pct = (n: number) => Number(n).toFixed(2)

// ── Crypto ──────────────────────────────────────────────────────────────────

const b64 = (bytes: Uint8Array) => {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const pem = (label: string, der: Uint8Array) =>
  `-----BEGIN ${label}-----\n${(b64(der).match(/.{1,64}/g) || []).join('\n')}\n-----END ${label}-----`
const pemToDer = (p: string) => unb64(p.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''))

const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }

async function importPrivateKey(privateKeyPem: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey('pkcs8', pemToDer(privateKeyPem), RSA, false, ['sign'])
}

/** SignatureData per FDMS: hash = SHA-256 of the canonical string, signature
 *  = SHA256withRSA over the same string with the device private key. */
export async function signFiscalData(data: string, privateKeyPem: string): Promise<{ hash: string; signature: string }> {
  const bytes = new TextEncoder().encode(data)
  const hash = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
  const key = await importPrivateKey(privateKeyPem)
  const signature = b64(new Uint8Array(await crypto.subtle.sign(RSA.name, key, bytes)))
  return { hash, signature }
}

// Minimal DER encoder — just enough for a PKCS#10 request.
function derLen(n: number): number[] {
  if (n < 0x80) return [n]
  const out: number[] = []
  while (n > 0) { out.unshift(n & 0xff); n >>= 8 }
  return [0x80 | out.length, ...out]
}
function tlv(tag: number, ...parts: (Uint8Array | number[])[]): Uint8Array {
  const body = parts.flatMap((p) => Array.from(p))
  return Uint8Array.from([tag, ...derLen(body.length), ...body])
}
const oid = (bytes: number[]) => tlv(0x06, bytes)
const rdn = (typeOid: number[], value: string, tag = 0x0c) =>
  tlv(0x31, tlv(0x30, oid(typeOid), tlv(tag, new TextEncoder().encode(value))))

/** Device name ZIMRA expects in the CSR subject CN. */
export function deviceCommonName(serialNo: string, deviceId: number): string {
  return `ZIMRA-${serialNo}-${String(deviceId).padStart(10, '0')}`
}

/** Generates an RSA-2048 keypair and a PKCS#10 CSR (SHA256WithRSA). The
 *  private key stays server-side. */
export async function generateKeyAndCsr(commonName: string): Promise<{ privateKeyPem: string; csrPem: string }> {
  const pair = await crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify'],
  )
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))

  const subject = tlv(0x30,
    rdn([0x55, 0x04, 0x06], 'ZW', 0x13),                        // C
    rdn([0x55, 0x04, 0x08], 'Zimbabwe'),                        // ST
    rdn([0x55, 0x04, 0x0a], 'Zimbabwe Revenue Authority'),      // O
    rdn([0x55, 0x04, 0x03], commonName),                        // CN
  )
  const info = tlv(0x30, tlv(0x02, [0]), subject, spki, tlv(0xa0))
  const sig = new Uint8Array(await crypto.subtle.sign(RSA.name, pair.privateKey, info as BufferSource))
  const sha256WithRsa = tlv(0x30, oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), tlv(0x05))
  const csr = tlv(0x30, info, sha256WithRsa, tlv(0x03, [0], sig))

  return { privateKeyPem: pem('PRIVATE KEY', pkcs8), csrPem: pem('CERTIFICATE REQUEST', csr) }
}

export function normalizeCertPem(cert: string): string {
  const c = String(cert || '').trim()
  return c.includes('BEGIN CERTIFICATE') ? c : `-----BEGIN CERTIFICATE-----\n${(c.replace(/\s+/g, '').match(/.{1,64}/g) || []).join('\n')}\n-----END CERTIFICATE-----`
}

// ── HTTP ────────────────────────────────────────────────────────────────────

export class FdmsError extends Error {
  status: number
  code?: string
  constructor(status: number, message: string, code?: string) { super(message); this.status = status; this.code = code }
}

const FDMS_TIMEOUT_MS = 20_000

/** Calls FDMS. `mtls` presents the device certificate (all /Device/v1 calls). */
export async function fdmsFetch<T = Record<string, unknown>>(
  cfg: FiscalConfig, path: string,
  opts: { method?: 'GET' | 'POST'; body?: unknown; mtls?: boolean } = {},
): Promise<T> {
  const { method = 'POST', body, mtls = true } = opts
  let client: Deno.HttpClient | undefined
  if (mtls) {
    if (!cfg.is_registered || !cfg.device_certificate || !cfg.device_private_key) {
      throw new HttpError(400, 'Device not registered with ZIMRA. Register the device first.')
    }
    client = Deno.createHttpClient({ cert: normalizeCertPem(cfg.device_certificate), key: cfg.device_private_key })
  }
  try {
    const res = await fetch(`${fdmsBaseUrl(cfg)}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'DeviceModelName': cfg.device_model_name || 'tengaPOS-v2',
        'DeviceModelVersion': cfg.device_model_version_no || '2.0.0',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(FDMS_TIMEOUT_MS),
      // deno-lint-ignore no-explicit-any
      ...(client ? { client } as any : {}),
    })
    const text = await res.text()
    // deno-lint-ignore no-explicit-any
    let parsed: any = null
    try { parsed = text ? JSON.parse(text) : null } catch { /* non-JSON error body */ }
    if (!res.ok) {
      const detail = parsed?.detail || parsed?.title || text.slice(0, 300) || res.statusText
      const code = parsed?.errorCode
      throw new FdmsError(res.status, `ZIMRA returned ${res.status}${code ? ` (${code})` : ''}: ${detail}`, code)
    }
    return (parsed ?? {}) as T
  } catch (e) {
    if (e instanceof FdmsError || e instanceof HttpError) throw e
    throw new FdmsError(0, `Could not reach ZIMRA FDMS: ${(e as Error).message}`)
  } finally {
    client?.close()
  }
}

/** Turns any thrown error into the JSON error response. */
export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return json({ error: err.message }, err.status)
  if (err instanceof FdmsError) return json({ error: err.message, fdms_status: err.status, fdms_code: err.code }, 502)
  return json({ error: (err as Error)?.message || String(err) }, 500)
}

// ── Canonical signature strings ─────────────────────────────────────────────

export interface ReceiptTax { taxID: number; taxPercent?: number | null; taxCode?: string | null; taxAmount: number; salesAmountWithTax: number }

/** deviceID + RECEIPTTYPE + currency + globalNo + date + total(cents) +
 *  taxes (taxCode + percent "0.00" + taxAmount + salesAmountWithTax, by
 *  taxID) + previous receipt hash (omitted for the day's first receipt). */
export function buildReceiptSignatureData(p: {
  deviceID: number; receiptType: string; receiptCurrency: string; receiptGlobalNo: number
  receiptDate: string; receiptTotal: number; receiptTaxes: ReceiptTax[]; previousReceiptHash?: string | null
}): string {
  const taxes = [...p.receiptTaxes]
    .sort((a, b) => a.taxID - b.taxID || String(a.taxCode || '').localeCompare(String(b.taxCode || '')))
    .map((t) => `${t.taxCode || ''}${t.taxPercent == null ? '' : pct(t.taxPercent)}${cents(t.taxAmount)}${cents(t.salesAmountWithTax)}`)
    .join('')
  return `${p.deviceID}${p.receiptType.toUpperCase()}${p.receiptCurrency.toUpperCase()}${p.receiptGlobalNo}` +
    `${p.receiptDate}${cents(p.receiptTotal)}${taxes}${p.previousReceiptHash || ''}`
}

export interface FiscalCounter {
  fiscalCounterType: string; fiscalCounterCurrency: string
  fiscalCounterTaxPercent?: number | null; fiscalCounterTaxID?: number | null
  fiscalCounterMoneyType?: string | null; fiscalCounterValue: number
}

const COUNTER_ORDER = ['SaleByTax', 'SaleTaxByTax', 'CreditNoteByTax', 'CreditNoteTaxByTax', 'DebitNoteByTax', 'DebitNoteTaxByTax', 'BalanceByMoneyType', 'PayoutByTax', 'PayoutTaxByTax']
const MONEY_ORDER = ['Cash', 'Card', 'MobileWallet', 'Coupon', 'Credit', 'BankTransfer', 'Other']

export function sortCounters(counters: FiscalCounter[]): FiscalCounter[] {
  return counters.filter((c) => cents(c.fiscalCounterValue) !== 0).sort((a, b) =>
    COUNTER_ORDER.indexOf(a.fiscalCounterType) - COUNTER_ORDER.indexOf(b.fiscalCounterType) ||
    a.fiscalCounterCurrency.localeCompare(b.fiscalCounterCurrency) ||
    (a.fiscalCounterTaxID ?? 0) - (b.fiscalCounterTaxID ?? 0) ||
    MONEY_ORDER.indexOf(a.fiscalCounterMoneyType || '') - MONEY_ORDER.indexOf(b.fiscalCounterMoneyType || ''))
}

/** deviceID + fiscalDayNo + fiscalDayDate (YYYY-MM-DD) + non-zero counters
 *  (TYPE + currency + percent-or-MONEYTYPE + value in cents). */
export function buildFiscalDaySignatureData(p: {
  deviceID: number; fiscalDayNo: number; fiscalDayDate: string; counters: FiscalCounter[]
}): string {
  const body = sortCounters(p.counters).map((c) => {
    const key = c.fiscalCounterType === 'BalanceByMoneyType'
      ? String(c.fiscalCounterMoneyType || '').toUpperCase()
      : (c.fiscalCounterTaxPercent == null ? '' : pct(c.fiscalCounterTaxPercent))
    return `${c.fiscalCounterType.toUpperCase()}${c.fiscalCounterCurrency.toUpperCase()}${key}${cents(c.fiscalCounterValue)}`
  }).join('')
  return `${p.deviceID}${p.fiscalDayNo}${p.fiscalDayDate}${body}`
}

/** Adds `value` to the matching counter (creating it if needed). */
export function addCounter(counters: FiscalCounter[], c: FiscalCounter): FiscalCounter[] {
  const same = (x: FiscalCounter) =>
    x.fiscalCounterType === c.fiscalCounterType && x.fiscalCounterCurrency === c.fiscalCounterCurrency &&
    (x.fiscalCounterTaxID ?? null) === (c.fiscalCounterTaxID ?? null) &&
    (x.fiscalCounterMoneyType ?? null) === (c.fiscalCounterMoneyType ?? null)
  const hit = counters.find(same)
  if (hit) { hit.fiscalCounterValue = round2(hit.fiscalCounterValue + c.fiscalCounterValue); return counters }
  return [...counters, { ...c, fiscalCounterValue: round2(c.fiscalCounterValue) }]
}

// ── QR / verification code ──────────────────────────────────────────────────

/** First 16 hex chars of MD5 over the device signature bytes. */
export function receiptQrData(signatureB64: string): string {
  return createHash('md5').update(unb64(signatureB64)).digest('hex').slice(0, 16).toUpperCase()
}

/** qrUrl/ + deviceID(10) + receiptDate(ddMMyyyy) + receiptGlobalNo(10) + qrData(16) */
export function buildReceiptQrUrl(p: { qrUrl: string; deviceID: number; receiptDate: string; receiptGlobalNo: number; signature: string }): string {
  const [y, m, d] = p.receiptDate.slice(0, 10).split('-')
  const base = (p.qrUrl || 'https://fdms.zimra.co.zw').replace(/\/+$/, '')
  return `${base}/${String(p.deviceID).padStart(10, '0')}${d}${m}${y}${String(p.receiptGlobalNo).padStart(10, '0')}${receiptQrData(p.signature)}`
}

export function verificationCode(signatureB64: string): string {
  return (receiptQrData(signatureB64).match(/.{4}/g) || []).join('-')
}

// ── Short lease so two tills can't take the same receipt number ─────────────

// The lease outlives the longest locked operation (close day: ~12 FDMS calls
// of at most FDMS_TIMEOUT_MS would be cut off by the edge function limit first).
const FISCAL_LOCK_MS = 150_000

export async function withFiscalLock<T>(admin: SupabaseClient, tenantId: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const now = new Date()
    const lease = new Date(now.getTime() + FISCAL_LOCK_MS).toISOString()
    const { data } = await admin.from('tenant_fiscal_configs')
      .update({ fiscal_lock_until: lease })
      .eq('tenant_id', tenantId)
      .or(`fiscal_lock_until.is.null,fiscal_lock_until.lt.${now.toISOString()}`)
      .select('tenant_id')
    if (data?.length) {
      try { return await fn() } finally {
        // Only release our own lease, never one another request took over.
        await admin.from('tenant_fiscal_configs').update({ fiscal_lock_until: null })
          .eq('tenant_id', tenantId).eq('fiscal_lock_until', lease)
      }
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new HttpError(409, 'Another fiscal operation is in progress — try again in a moment.')
}

/** Pulls taxpayer/device configuration from FDMS and stores it. */
export async function syncDeviceConfig(admin: SupabaseClient, cfg: FiscalConfig): Promise<FiscalConfig> {
  const deviceId = requireDeviceId(cfg)
  // deno-lint-ignore no-explicit-any
  const c = await fdmsFetch<any>(cfg, `/Device/v1/${deviceId}/GetConfig`, { method: 'GET' })
  const addr = c.deviceBranchAddress || {}
  const patch = {
    taxpayer_name: c.taxPayerName ?? null,
    tin: c.taxPayerTIN ?? cfg.tin,
    vat_number: c.vatNumber ?? cfg.vat_number,
    branch_name: c.deviceBranchName ?? cfg.branch_name,
    branch_address: [addr.houseNo, addr.street, addr.district, addr.city, addr.province].filter(Boolean).join(', ') || cfg.branch_address,
    branch_contacts: [c.deviceBranchContacts?.phoneNo, c.deviceBranchContacts?.email].filter(Boolean).join(' / ') || cfg.branch_contacts,
    applicable_taxes: c.applicableTaxes ?? [],
    certificate_valid_till: c.certificateValidTill ?? null,
    qr_url: c.qrUrl || cfg.qr_url,
    device_operating_mode: c.deviceOperatingMode ?? null,
    taxpayer_day_max_hrs: c.taxPayerDayMaxHrs ?? null,
    updated_at: new Date().toISOString(),
  }
  await admin.from('tenant_fiscal_configs').update(patch).eq('tenant_id', cfg.tenant_id)
  return { ...cfg, ...patch }
}
