/**
 * Shared FDMS (ZIMRA Fiscal Device Management System) helpers for the
 * zimra-* edge functions.
 *
 * Signing: production FDMS validates receiptDeviceSignature on every
 * receipt — hash must be SHA-256 over the spec-defined canonical string and
 * signature must be RSA-2048/SHA-256 over that hash using the device's
 * private key (issued during registration, stored in tenant_fiscal_configs).
 * When no private key is stored we fall back to hash-only, which the test
 * environment (fdmsapitest) accepts.
 */

export function fdmsDate(d: Date): string {
  return d.toISOString().replace(/\.\d+Z$/, '')
}

export async function sha256b64(data: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
}

function pemToDer(pem: string): Uint8Array {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

let cachedKey: CryptoKey | null = null
let cachedPem = ''

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  if (cachedKey && cachedPem === pem) return cachedKey
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(pem).buffer as ArrayBuffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  cachedKey = key
  cachedPem = pem
  return key
}

/**
 * Canonical signature input for a receipt.
 *
 * TODO verify field order/formatting against the FDMS Interface
 * Specification (receiptDeviceSignature section) for the exact contract —
 * this ordering follows the v7.2 doc: pipe-joined deviceID, day + global
 * counters, receipt date and total, chained to the previous receipt hash.
 */
export function buildReceiptSignatureData(parts: {
  deviceID: string
  fiscalDayNo: number
  receiptGlobalNo: number
  receiptDate: string
  receiptTotal: number
  previousReceiptHash?: string
}): string {
  return [
    parts.deviceID,
    parts.fiscalDayNo,
    parts.receiptGlobalNo,
    parts.receiptDate,
    parts.receiptTotal,
    parts.previousReceiptHash || '',
  ].join('|')
}

/** Returns { hash, signature } — real RSA signature when a private key is
 *  configured, hash-only fallback otherwise (test env). */
export async function signFiscalData(
  signatureData: string,
  privateKeyPem: string | null | undefined,
): Promise<{ hash: string; signature: string }> {
  const hash = await sha256b64(signatureData)
  if (!privateKeyPem) return { hash, signature: hash }

  const key = await importPrivateKey(privateKeyPem)
  const hashBytes = Uint8Array.from(atob(hash), (c) => c.charCodeAt(0))
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, hashBytes)
  const signature = btoa(String.fromCharCode(...new Uint8Array(sig)))
  return { hash, signature }
}
