/**
 * Shared FDMS (ZIMRA Fiscal Device Management System) helpers for the
 * zimra-* edge functions.
 *
 * Contracts verified against the official "Fiscal Device Gateway API
 * Specification" v7.2 and the live swagger at fdmsapitest.zimra.co.zw:
 *
 *   - Base URLs: https://fdmsapitest.zimra.co.zw (test),
 *     https://fdmsapi.zimra.co.zw (production).
 *   - Every request needs DeviceModelName + DeviceModelVersion headers.
 *   - registerDevice/verifyTaxpayerInformation/getServerCertificate live
 *     under /Public/v1; everything else under /Device/v1/{deviceID} and
 *     requires the issued client certificate (mTLS). The test gateway
 *     does not enforce mTLS; we attach the cert when the runtime allows.
 *   - Signatures: fields are converted to strings, concatenated with NO
 *     separator, SHA-256 hashed, then signed with the device private key
 *     (spec §13). Amounts in the signature are integer cents; taxPercent
 *     is always rendered with two decimals ("15.00", "14.50"); text is
 *     upper-cased.
 */

import { md5 } from 'https://esm.sh/js-md5@0.8.3'

/** FDMS gateways. Each issued device certificate is bound to ONE of them —
 *  a test-issued cert 401s on production and vice versa, so the gateway a
 *  tenant uses must come from THEIR config (fdms_environment), not a global. */
export const FDMS_PROD_URL = 'https://fdmsapi.zimra.co.zw'
export const FDMS_TEST_URL = 'https://fdmsapitest.zimra.co.zw'
/** @deprecated kept for back-compat, use FDMS_PROD_URL */
export const FDMS_BASE_URL = FDMS_PROD_URL

export function fdmsBaseUrl(env?: string | null): string {
  // Per-tenant fdms_environment is authoritative (the device cert is
  // environment-bound). ZIMRA_BASE_URL only fills in for configs that
  // predate the column — it must never override an explicit tenant choice.
  if (env === 'test') return FDMS_TEST_URL
  if (env === 'production') return FDMS_PROD_URL
  try { return Deno.env.get('ZIMRA_BASE_URL') || FDMS_PROD_URL } catch { return FDMS_PROD_URL }
}

/** FDMS wants local datetime without a timezone suffix (YYYY-MM-DDTHH:mm:ss).
 *  Edge functions run in UTC; all FDMS taxpayers are in Zimbabwe (CAT,
 *  UTC+2 year-round, no DST) so we shift the instant before formatting. */
const CAT_OFFSET_MS = 2 * 60 * 60 * 1000

export function fdmsDate(d: Date): string {
  return new Date(d.getTime() + CAT_OFFSET_MS).toISOString().replace(/\.\d+Z$/, '')
}

/** YYYY-MM-DD (fiscalDayDate in the fiscal-day signature). */
export function fdmsDateOnly(d: Date): string {
  return new Date(d.getTime() + CAT_OFFSET_MS).toISOString().slice(0, 10)
}

/** Standard per-request headers required by every FDMS endpoint. */
export function fdmsHeaders(cfg: { device_model_name?: string | null; device_model_version_no?: string | null }): Record<string, string> {
  return {
    'DeviceModelName':    cfg.device_model_name       || 'tengaPOS-v2',
    'DeviceModelVersion': cfg.device_model_version_no || '2.0.0',
  }
}

/**
 * Fetch against FDMS, attaching the issued device certificate as an mTLS
 * client cert when available. Deno.createHttpClient takes the PEM pair as
 * { cert, key } (TlsCertifiedKeyPem) — passing certChain/privateKey (Node
 * option names) is silently ignored and produces a client with NO cert,
 * which is exactly what FDMS answers with 401 Unauthorized (verified live:
 * the TEST gateway rejects certless /Device/v1 calls too, it is not lax
 * about mTLS). Where client creation fails (or no cert is stored yet) we
 * fall back to a plain fetch.
 */
export async function fdmsFetch(
  url: string,
  init: RequestInit,
  cert?: { certificate?: string | null; privateKey?: string | null },
): Promise<Response> {
  if (cert?.certificate && cert?.privateKey) {
    let client: Deno.HttpClient | undefined
    try {
      client = Deno.createHttpClient({
        cert: cert.certificate,
        key: cert.privateKey,
      })
    } catch {
      // Runtime doesn't support client certs, fall through to plain fetch.
      client = undefined
    }
    // Only the client *creation* is guarded — an mTLS fetch failure must
    // surface to the caller, not be silently retried without a certificate.
    if (client) return fetch(url, { ...init, client })
  }
  return fetch(url, init)
}

/**
 * FDMS failures come back as ASP.NET ProblemDetails:
 *   { title, status, detail, errorCode }       , business errors (e.g. DEV01)
 *   { title, status, errors: { field: [msg] } }, validation errors
 * Extract the readable part so callers/users don't see a raw JSON blob.
 */
export async function fdmsErrorMessage(res: Response): Promise<string> {
  const text = await res.text()
  try {
    const pd = JSON.parse(text) as {
      detail?: string
      title?: string
      errorCode?: string
      errors?: Record<string, unknown>
    }
    const code = pd.errorCode ? ` [${pd.errorCode}]` : ''
    if (pd.detail) return `ZIMRA returned ${res.status}${code}: ${pd.detail}`
    if (pd.errors && typeof pd.errors === 'object') {
      const fields = Object.entries(pd.errors)
        .map(([f, msgs]) => `${f}: ${(Array.isArray(msgs) ? msgs : [msgs]).join(', ')}`)
        .join('; ')
      return `ZIMRA returned ${res.status}${code}: ${fields}`
    }
    if (pd.title) return `ZIMRA returned ${res.status}${code}: ${pd.title}`
  } catch { /* non-JSON body, fall through */ }
  return `ZIMRA returned ${res.status}: ${text.slice(0, 300)}`
}

// ── ASN.1 DER helpers (for PKCS#10 CSR generation) ─────────────────────────

function derLen(n: number): number[] {
  if (n < 128) return [n]
  const out: number[] = []
  while (n > 0) { out.unshift(n & 0xff); n = Math.floor(n / 256) }
  return [0x80 | out.length, ...out]
}

function tlv(tag: number, content: Uint8Array | number[]): Uint8Array {
  const c = content instanceof Uint8Array ? content : new Uint8Array(content)
  const len = derLen(c.length)
  const out = new Uint8Array(1 + len.length + c.length)
  out[0] = tag
  out.set(len, 1)
  out.set(c, 1 + len.length)
  return out
}

function derConcat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}

const derSeq  = (...p: Uint8Array[]) => tlv(0x30, derConcat(...p))
const derSet  = (...p: Uint8Array[]) => tlv(0x31, derConcat(...p))
const derOid  = (bytes: number[])    => tlv(0x06, bytes)

/** PrintableString where the value allows it (FDMS's own CSR examples use
 *  it for the CN), UTF8String otherwise. */
const PRINTABLE_RE = /^[A-Za-z0-9 '()+,\-./:=?]*$/
const derString = (s: string) =>
  PRINTABLE_RE.test(s)
    ? tlv(0x13, new TextEncoder().encode(s))
    : tlv(0x0c, new TextEncoder().encode(s))
const DER_NULL      = new Uint8Array([0x05, 0x00])
const OID_CN        = [0x55, 0x04, 0x03]                                       // 2.5.4.3
const OID_SHA256RSA = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]   // 1.2.840.113549.1.1.11
const OID_ECDSASHA256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]       // 1.2.840.10045.4.3.2

/** DER INTEGER — strips redundant leading zeros, pads when the high bit is
 *  set so the value stays positive. */
function derInteger(bytes: Uint8Array): Uint8Array {
  let i = 0
  while (i < bytes.length - 1 && bytes[i] === 0 && (bytes[i + 1] & 0x80) === 0) i++
  let v = bytes.slice(i)
  if (v[0] & 0x80) {
    const padded = new Uint8Array(v.length + 1)
    padded.set(v, 1)
    v = padded
  }
  return tlv(0x02, v)
}

/**
 * WebCrypto emits ECDSA signatures as raw IEEE P1363 (fixed-width r||s).
 * X.509 and FDMS both expect the ASN.1 DER ECDSA-Sig-Value — FDMS rejects
 * raw P1363 (RCPT020 / BadCertificateSignature). Convert.
 */
function p1363ToDer(sig: Uint8Array): Uint8Array {
  const half = sig.length / 2
  return derSeq(derInteger(sig.slice(0, half)), derInteger(sig.slice(half)))
}

function toPem(label: string, der: Uint8Array): string {
  let b64 = ''
  for (let i = 0; i < der.length; i++) b64 += String.fromCharCode(der[i])
  const lines = (btoa(b64).match(/.{1,64}/g) || [])
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`
}

export function pemToDer(pem: string): Uint8Array {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

export async function sha256b64(data: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
}

/**
 * Generate an ECDSA P-256 device keypair and a PKCS#10 CSR (PEM) for it.
 * FDMS device signatures are ECDSA/SHA-256 — an RSA CSR produces a
 * certificate whose signatures FDMS cannot verify, so every downstream
 * call fails. CN format required by FDMS registerDevice:
 *   ZIMRA-<deviceSerialNo>-<deviceID zero-padded to 10 digits>
 * Returns the PKCS#8 private key PEM for server-side storage plus the CSR.
 */
export async function generateDeviceCsr(
  cn: string,
): Promise<{ privateKeyPem: string; csrPem: string }> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )

  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
  const spki  = new Uint8Array(await crypto.subtle.exportKey('spki',  keyPair.publicKey))

  // CertificationRequestInfo ::= SEQUENCE { version, subject, subjectPKInfo, attributes[0] }
  const subject = derSeq(derSet(derSeq(derOid(OID_CN), derString(cn))))
  const cri = derSeq(
    tlv(0x02, [0x00]),        // version INTEGER 0
    subject,
    spki,                     // already DER SEQUENCE
    tlv(0xa0, new Uint8Array(0)), // [0] attributes, empty
  )

  const signature = p1363ToDer(new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, cri),
  ))

  const csr = derSeq(
    cri,
    // RFC 5758: ecdsa-with-SHA256 AlgorithmIdentifier carries NO parameters.
    derSeq(derOid(OID_ECDSASHA256)),
    tlv(0x03, derConcat(new Uint8Array([0x00]), signature)), // signature BIT STRING
  )

  return {
    privateKeyPem: toPem('PRIVATE KEY', pkcs8),
    csrPem:        toPem('CERTIFICATE REQUEST', csr),
  }
}

// ── Signature input builders (spec §13) ────────────────────────────────────

/** Integer cents, with an epsilon to avoid float drift (12.34 → 1234). */
const toCents = (v: number) => Math.round(v * 100 + (v >= 0 ? 1e-9 : -1e-9) * 100)

/** Order two short ASCII strings by code point, unlike localeCompare this
 *  cannot depend on the runtime's locale. Missing value sorts first. */
function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** taxPercent: integers → "15.00", fractions → "14.50", absent → "" */
function taxPercentStr(p: number | null | undefined): string {
  return p == null ? '' : p.toFixed(2)
}

export interface FdmsTaxLine {
  taxID: number
  taxCode?: string | null
  taxPercent?: number | null
  taxAmount: number
  salesAmountWithTax: number
}

export interface FdmsCounter {
  fiscalCounterType: string
  fiscalCounterCurrency: string
  fiscalCounterTaxPercent?: number | null
  fiscalCounterTaxID?: number | null
  fiscalCounterMoneyType?: string | null
  fiscalCounterValue: number
}

const COUNTER_TYPE_ORDER = [
  'SaleByTax', 'SaleTaxByTax', 'CreditNoteByTax', 'CreditNoteTaxByTax',
  'DebitNoteByTax', 'DebitNoteTaxByTax', 'BalanceByMoneyType',
  'PayoutByTax', 'PayoutTaxByTax',
]
const MONEY_TYPE_ORDER = ['Cash', 'Card', 'MobileWallet', 'Coupon', 'Credit', 'BankTransfer', 'Other']
const ord = (list: string[], v: string | null | undefined) =>
  v == null ? -1 : (list.indexOf(v) === -1 ? list.length : list.indexOf(v))

/** Spec 13.3 ordering: counter type (enum order) → currency → taxID /
 *  moneyType. Matches implementations that pass ZIMRA's own validation. */
export function sortFiscalCounters(counters: FdmsCounter[]): FdmsCounter[] {
  return [...counters]
    .filter(c => toCents(c.fiscalCounterValue) !== 0)
    .sort((a, b) =>
      ord(COUNTER_TYPE_ORDER, a.fiscalCounterType) - ord(COUNTER_TYPE_ORDER, b.fiscalCounterType) ||
      compareCodePoints(String(a.fiscalCounterCurrency).toUpperCase(), String(b.fiscalCounterCurrency).toUpperCase()) ||
      (a.fiscalCounterTaxID ?? -1) - (b.fiscalCounterTaxID ?? -1) ||
      ord(MONEY_TYPE_ORDER, a.fiscalCounterMoneyType) - ord(MONEY_TYPE_ORDER, b.fiscalCounterMoneyType)
    )
}

function countersToString(counters: FdmsCounter[]): string {
  return sortFiscalCounters(counters)
    .map(c =>
      c.fiscalCounterType.toUpperCase() +
      c.fiscalCounterCurrency.toUpperCase() +
      (c.fiscalCounterTaxPercent != null ? taxPercentStr(c.fiscalCounterTaxPercent) : '') +
      (c.fiscalCounterMoneyType || '').toUpperCase() +
      toCents(c.fiscalCounterValue)
    )
    .join('')
}

/**
 * Spec 13.2.1, canonical string for the receipt device signature:
 * deviceID|type|currency|globalNo|date|totalCents|taxLines|prevHash,
 * concatenated with NO separators; taxes sorted by taxID then taxCode.
 */
export function buildReceiptSignatureData(parts: {
  deviceID: string | number
  receiptType: string
  receiptCurrency: string
  receiptGlobalNo: number
  receiptDate: string
  receiptTotal: number
  receiptTaxes: FdmsTaxLine[]
  previousReceiptHash?: string | null
}): string {
  const taxes = [...parts.receiptTaxes]
    .sort((a, b) =>
      a.taxID - b.taxID ||
      compareCodePoints(a.taxCode || '', b.taxCode || '')
    )
    .map(t =>
      (t.taxCode || '').toUpperCase() +
      taxPercentStr(t.taxPercent) +
      toCents(t.taxAmount) +
      toCents(t.salesAmountWithTax)
    )
    .join('')

  return [
    parts.deviceID,
    parts.receiptType.toUpperCase(),
    parts.receiptCurrency.toUpperCase(),
    parts.receiptGlobalNo,
    parts.receiptDate,
    toCents(parts.receiptTotal),
    taxes,
    parts.previousReceiptHash || '',
  ].join('')
}

/**
 * Spec 13.3.1, canonical string for the fiscal day device signature:
 * deviceID + fiscalDayNo + fiscalDayDate(YYYY-MM-DD) + counter lines.
 */
export function buildFiscalDaySignatureData(parts: {
  deviceID: string | number
  fiscalDayNo: number
  fiscalDayDate: string
  fiscalDayCounters: FdmsCounter[]
}): string {
  return [
    parts.deviceID,
    parts.fiscalDayNo,
    parts.fiscalDayDate,
    countersToString(parts.fiscalDayCounters),
  ].join('')
}

let cachedKey: CryptoKey | null = null
let cachedPem = ''
let cachedIsRsa = false

async function importPrivateKey(pem: string): Promise<{ key: CryptoKey; isRsa: boolean }> {
  if (cachedKey && cachedPem === pem) return { key: cachedKey, isRsa: cachedIsRsa }
  const der = pemToDer(pem).buffer as ArrayBuffer
  // Current registrations store ECDSA P-256 keys. Devices registered before
  // the ECDSA fix carry RSA keys — try ECDSA first and fall back so the
  // import doesn't throw; their signatures will fail FDMS-side either way
  // until the device is re-registered.
  let key: CryptoKey
  let isRsa = false
  try {
    key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  } catch {
    key = await crypto.subtle.importKey(
      'pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
    isRsa = true
  }
  cachedKey = key
  cachedPem = pem
  cachedIsRsa = isRsa
  return { key, isRsa }
}

/**
 * Returns { hash, signature } for a spec-canonical signature string.
 * hash = base64(SHA-256(data)); signature = base64 of the DER-encoded
 * ECDSA/SHA-256 signature over the data (FDMS rejects raw P1363). Hash-only
 * fallback keeps the test gateway working when no private key is stored.
 */
export async function signFiscalData(
  signatureData: string,
  privateKeyPem: string | null | undefined,
): Promise<{ hash: string; signature: string; signatureBytes: Uint8Array }> {
  const hash = await sha256b64(signatureData)
  if (!privateKeyPem) return { hash, signature: hash, signatureBytes: new Uint8Array(0) }

  const { key, isRsa } = await importPrivateKey(privateKeyPem)
  const dataBytes = new TextEncoder().encode(signatureData)
  const sig = isRsa
    ? await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, dataBytes)
    : await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, dataBytes)
  const signatureBytes = isRsa ? new Uint8Array(sig) : p1363ToDer(new Uint8Array(sig))
  let b64 = ''
  for (let i = 0; i < signatureBytes.length; i++) b64 += String.fromCharCode(signatureBytes[i])
  return { hash, signature: btoa(b64), signatureBytes }
}

// ── Receipt QR code (spec §11) ─────────────────────────────────────────────

/**
 * QR deep link printed on receipts:
 *   {qrUrl}/{deviceID:10d}{receiptDate:ddMMyyyy}{receiptGlobalNo:10d}{qrData}
 * qrData = first 16 hex chars of MD5 over the raw signature bytes
 * (ReceiptDeviceSignature.signature), upper-cased.
 */
export function buildReceiptQrUrl(parts: {
  qrUrl: string
  deviceID: string | number
  receiptDate: string   // YYYY-MM-DDTHH:mm:ss
  receiptGlobalNo: number
  signatureBytes: Uint8Array
  signatureB64: string  // fallback when signatureBytes empty
}): string {
  const sigBytes = parts.signatureBytes.length
    ? parts.signatureBytes
    : Uint8Array.from(atob(parts.signatureB64), c => c.charCodeAt(0))
  const qrData = md5(sigBytes.buffer as ArrayBuffer).slice(0, 16).toUpperCase()
  const [date] = parts.receiptDate.split('T')
  const [y, m, d] = date.split('-')
  return [
    parts.qrUrl.replace(/\/+$/, '') + '/',
    String(parts.deviceID).padStart(10, '0'),
    `${d}${m}${y}`,
    String(parts.receiptGlobalNo).padStart(10, '0'),
    qrData,
  ].join('')
}
