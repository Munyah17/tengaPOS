/**
 * Deno/Supabase-edge runtime adapters for the vendored zimra-fdms core.
 *
 * The core is platform-neutral: it never sees key material and never touches
 * the network directly. Everything platform-specific lives here:
 *
 *   WebCryptoSigner   — Signer over a PEM PKCS#8 device key (WebCrypto is the
 *                       only crypto the edge runtime offers). publicKeySpki is
 *                       recovered from the SEC1 public key WebCrypto embeds in
 *                       its PKCS#8 export, which is what every device key in
 *                       the database is.
 *   DenoMtlsTransport — Transport over Deno.createHttpClient({cert,key}), the
 *                       exact mechanism fdms.ts's fdmsFetch already proved in
 *                       production. Network failures throw TransportError so
 *                       the offline queue can tell them from FDMS rejections.
 *   KvStorage         — Storage over the fiscal_sdk_state table (one row per
 *                       tenant+key, each UPDATE atomic per key).
 *   PgJournal         — Journal over the fiscal_journal table; the bigserial
 *                       id IS the cursor, append-only by construction.
 */

import {
  p1363ToDer, pemToDer, derToPem,
  TransportError,
} from './zimrafdms/index.js'

// The SDK's public interface contracts, declared locally: Deno does not
// resolve type-only re-exports through the vendored .js/.d.ts pair, and the
// interfaces are stable documented shapes. Structural typing checks our
// implementations against the real thing at every SDK call site.
export interface Signer {
  sign(data: Uint8Array): Promise<Uint8Array>
  publicKeySpki(): Promise<Uint8Array>
}
export interface TransportRequest {
  method: 'GET' | 'POST'
  url: string
  headers: Record<string, string>
  body?: string
  timeoutMs: number
}
export interface TransportResponse {
  status: number
  headers: Record<string, string>
  text: string
}
export interface Transport {
  request(req: TransportRequest): Promise<TransportResponse>
}
export interface Storage {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}
export interface JournalEntry {
  cursor: number
  record: string
}
export interface Journal {
  append(record: string): Promise<void>
  readFrom(cursor: number): Promise<JournalEntry[]>
  commit(cursor: number): Promise<void>
  committed(): Promise<number>
  replace?(cursor: number, record: string): Promise<void>
}

// deno-lint-ignore no-explicit-any
type AnyClient = any

// ── Signer ──────────────────────────────────────────────────────────────────

/**
 * Walk the DER of a WebCrypto-exported PKCS#8 and lift out the SEC1 public
 * key BIT STRING, then rewrap it as a SubjectPublicKeyInfo for
 * id-ecPublicKey/secp256r1. WebCrypto always embeds the public key in its
 * EC PKCS#8 export; a key that lacks it throws rather than signing receipts
 * whose CSR we could never rebuild.
 */
function spkiFromPkcs8(der: Uint8Array): Uint8Array {
  const readLen = (b: Uint8Array, o: number): [number, number] => {
    let len = b[o]
    if (len < 0x80) return [len, o + 1]
    const n = len & 0x7f
    len = 0
    for (let i = 0; i < n; i++) len = (len << 8) | b[o + 1 + i]
    return [len, o + 1 + n]
  }
  const readTlv = (b: Uint8Array, o: number): { tag: number; start: number; end: number; next: number } => {
    const tag = b[o]
    const [len, start] = readLen(b, o + 1)
    return { tag, start, end: start + len, next: start + len }
  }
  // PKCS#8: SEQ { INTEGER version, SEQ algorithm, OCTET STRING privateKey }
  const outer = readTlv(der, 0)
  let o = outer.start
  const version = readTlv(der, o); o = version.next
  const alg = readTlv(der, o); o = alg.next
  const pkOctets = readTlv(der, o)
  // SEC1 ECPrivateKey ::= SEQ { INTEGER 1, OCTET STRING key, [0] params?, [1] BIT STRING publicKey? }
  const sec1 = readTlv(der, pkOctets.start)
  let p = sec1.start
  const v1 = readTlv(der, p); p = v1.next
  const priv = readTlv(der, p); p = priv.next
  let publicBits: Uint8Array | null = null
  while (p < sec1.end) {
    const tlv = readTlv(der, p)
    if (tlv.tag === 0xa1) {
      const bits = readTlv(der, tlv.start)
      publicBits = der.slice(bits.start + 1, bits.end) // skip unused-bits byte
      break
    }
    p = tlv.next
  }
  if (!publicBits) throw new Error('Device private key has no embedded public key — cannot build SPKI')

  // SPKI ::= SEQ { SEQ { OID ecPublicKey, OID secp256r1 }, BIT STRING point }
  const OID_EC_PUBLIC_KEY = [0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]
  const OID_P256 = [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]
  const lenBytes = (n: number): number[] => {
    if (n < 0x80) return [n]
    if (n < 0x100) return [0x81, n]
    return [0x82, (n >> 8) & 0xff, n & 0xff]
  }
  const tlvBytes = (tag: number, content: number[] | Uint8Array): number[] => [
    tag, ...lenBytes(content.length), ...Array.from(content),
  ]
  const algSeq = tlvBytes(0x30, [...OID_EC_PUBLIC_KEY, ...OID_P256])
  const bitString = tlvBytes(0x03, [0, ...Array.from(publicBits)])
  return new Uint8Array(tlvBytes(0x30, [...algSeq, ...bitString]))
}

export class WebCryptoSigner implements Signer {
  private constructor(
    private readonly key: CryptoKey,
    private readonly spki: Uint8Array,
  ) {}

  static async fromPrivateKeyPem(privateKeyPem: string): Promise<WebCryptoSigner> {
    const der = pemToDer(privateKeyPem)
    const key = await crypto.subtle.importKey(
      'pkcs8',
      der.buffer as ArrayBuffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
    return new WebCryptoSigner(key, spkiFromPkcs8(der))
  }

  /** Fresh keypair for device registration; export both PEMs and persist them. */
  static async generate(): Promise<{ signer: WebCryptoSigner; privateKeyPem: string; publicKeyPem: string }> {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign'],
    )
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))
    return {
      signer: new WebCryptoSigner(pair.privateKey, spki),
      privateKeyPem: derToPem(pkcs8, 'PRIVATE KEY'),
      publicKeyPem: derToPem(spki, 'PUBLIC KEY'),
    }
  }

  async sign(data: Uint8Array): Promise<Uint8Array> {
    // WebCrypto emits raw P1363 (r||s); FDMS verifies ASN.1 DER only.
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      this.key,
      data.buffer as ArrayBuffer,
    )
    return p1363ToDer(new Uint8Array(sig))
  }

  async publicKeySpki(): Promise<Uint8Array> {
    return this.spki
  }
}

// ── Transport ───────────────────────────────────────────────────────────────

/**
 * mTLS transport for the edge runtime. One cached HttpClient per certificate
 * pair — creating one per request leaks resources in a long-lived isolate,
 * and the cert pair never changes for a device.
 */
export class DenoMtlsTransport implements Transport {
  private client: Deno.HttpClient | null = null

  constructor(
    private readonly certificatePem?: string | null,
    private readonly privateKeyPem?: string | null,
  ) {}

  private httpClient(): Deno.HttpClient | null {
    if (this.client) return this.client
    if (!this.certificatePem || !this.privateKeyPem) return null
    try {
      this.client = Deno.createHttpClient({ cert: this.certificatePem, key: this.privateKeyPem })
    } catch {
      this.client = null
    }
    return this.client
  }

  async request(req: TransportRequest): Promise<TransportResponse> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), req.timeoutMs)
    try {
      const client = this.httpClient()
      const init: RequestInit & { client?: Deno.HttpClient } = {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: controller.signal,
      }
      if (client) init.client = client
      const res = await fetch(req.url, init)
      const headers: Record<string, string> = {}
      res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v })
      return { status: res.status, headers, text: await res.text() }
    } catch (err) {
      // Abort timeouts and connect/DNS failures are all network-class: the
      // offline queue keeps the receipt; FDMS rejections never reach here.
      throw new TransportError(err instanceof Error ? err.message : String(err), err)
    } finally {
      clearTimeout(timer)
    }
  }
}

// ── Postgres Storage (fiscal_sdk_state) ─────────────────────────────────────

/**
 * Storage over fiscal_sdk_state — one row per (tenant_id, key), so a set is
 * atomic for its key by plain row UPDATE semantics. The whole crash-safety
 * argument rests on never reading half a value; Postgres rows guarantee that.
 */
export class KvStorage implements Storage {
  constructor(
    private readonly db: AnyClient,
    private readonly tenantId: string,
  ) {}

  async get(key: string): Promise<string | null> {
    const { data, error } = await this.db.from('fiscal_sdk_state')
      .select('value').eq('tenant_id', this.tenantId).eq('key', key).maybeSingle()
    if (error) throw new Error(`fiscal_sdk_state read failed: ${error.message}`)
    return data?.value ?? null
  }

  async set(key: string, value: string): Promise<void> {
    const { error } = await this.db.from('fiscal_sdk_state').upsert({
      tenant_id: this.tenantId,
      key,
      value,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'tenant_id,key' })
    if (error) throw new Error(`fiscal_sdk_state write failed: ${error.message}`)
  }

  async delete(key: string): Promise<void> {
    const { error } = await this.db.from('fiscal_sdk_state')
      .delete().eq('tenant_id', this.tenantId).eq('key', key)
    if (error) throw new Error(`fiscal_sdk_state delete failed: ${error.message}`)
  }
}

// ── Postgres Journal (fiscal_journal) ───────────────────────────────────────

/**
 * Journal over fiscal_journal. The bigserial id is the cursor position;
 * rows are insert-only and never rewritten, and the commit cursor lives in
 * fiscal_sdk_state as the 'journal-cursor' key so it shares the atomic
 * storage model as the rest of the device state.
 */
export class PgJournal implements Journal {
  private readonly cursorStore: KvStorage

  constructor(
    private readonly db: AnyClient,
    private readonly tenantId: string,
    cursorStore?: KvStorage,
  ) {
    this.cursorStore = cursorStore ?? new KvStorage(db, tenantId)
  }

  async append(record: string): Promise<void> {
    const { error } = await this.db.from('fiscal_journal').insert({
      tenant_id: this.tenantId,
      record,
    })
    if (error) throw new Error(`fiscal_journal append failed: ${error.message}`)
  }

  async readFrom(cursor: number): Promise<JournalEntry[]> {
    const { data, error } = await this.db.from('fiscal_journal')
      .select('id, record')
      .eq('tenant_id', this.tenantId)
      .gte('id', cursor)
      .order('id', { ascending: true })
    if (error) throw new Error(`fiscal_journal read failed: ${error.message}`)
    return (data || []).map((row: { id: number; record: string }) => ({ cursor: row.id, record: row.record }))
  }

  async commit(cursor: number): Promise<void> {
    // "Everything before cursor" is submitted — delete it. The journal is a
    // queue, not an audit log (fiscal_receipts is the audit trail); without
    // deletion the table grows by one row per offline receipt forever.
    const { error } = await this.db.from('fiscal_journal')
      .delete()
      .eq('tenant_id', this.tenantId)
      .lt('id', cursor)
    if (error) console.error('fiscal_journal commit-delete failed:', error.message)
    await this.cursorStore.set('journal-cursor', String(cursor))
  }

  async committed(): Promise<number> {
    const v = await this.cursorStore.get('journal-cursor')
    return v ? parseInt(v, 10) : 1
  }
}
