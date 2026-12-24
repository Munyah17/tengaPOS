/**
 * Conformance harness for the vendored zimra-fdms core + the Deno edge
 * runtime adapters. Offline — proves the vendored bytes and the
 * WebCryptoSigner produce byte-identical canonical strings, hashes and
 * verifiable DER signatures against the published conformance vectors.
 *
 * Run: deno run --allow-read scripts/zimra-conformance.ts
 */
import {
  receiptSigningString, fiscalDaySigningString, receiptQrData, sha256Base64,
} from '../supabase/functions/_shared/zimrafdms/index.js'
import { WebCryptoSigner } from '../supabase/functions/_shared/fdms-runtime.ts'

const vectors = JSON.parse(
  new TextDecoder().decode(Deno.readFileSync('supabase/functions/_shared/zimrafdms/zimra-fdms-vectors.json')),
)

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  ok  ${name}`) }
  else { failed++; console.error(`FAIL  ${name} ${detail}`) }
}

// ── Receipt canonical strings + hashes ─────────────────────────────────────
for (const v of vectors.receipts) {
  const canonical = receiptSigningString(v.deviceId, v.receipt, v.previousReceiptHash ?? undefined)
  check(`receipt canonical: ${v.name}`, canonical === v.canonical,
    `\n    got     ${JSON.stringify(canonical)}\n    expected${JSON.stringify(v.canonical)}`)
  const hash = sha256Base64(canonical)
  check(`receipt hash: ${v.name}`, hash === v.hash)
}

// ── Fiscal day canonical strings + hashes ──────────────────────────────────
for (const v of vectors.fiscalDays) {
  const canonical = fiscalDaySigningString(v.deviceId, v.fiscalDayNo, v.fiscalDayDate, v.counters)
  check(`fiscalDay canonical: ${v.name}`, canonical === v.canonical)
  check(`fiscalDay hash: ${v.name}`, sha256Base64(canonical) === v.hash)
}

// ── QR strings ─────────────────────────────────────────────────────────────
for (const v of vectors.qr) {
  const qr = receiptQrData({
    qrUrl: v.qrUrl,
    deviceId: v.deviceId,
    receiptDate: new Date(v.receiptDate),
    receiptGlobalNo: v.receiptGlobalNo,
    deviceSignatureBase64: v.deviceSignatureBase64,
  })
  check(`qr: ${v.name}`, qr === v.expected, `\n    got      ${qr}\n    expected ${v.expected}`)
}

// ── SHA-256 primitives ─────────────────────────────────────────────────────
for (const v of vectors.sha256) {
  check(`sha256: ${JSON.stringify(v.input).slice(0, 40)}`, sha256Base64(v.input) === v.sha256Base64)
}

// ── WebCryptoSigner: signatures verify against the vector public key ───────
// Signs each receipt vector's canonical string with the vector's PRIVATE key
// through our edge-runtime signer, then verifies with WebCrypto against the
// vector public key. This is the exact path receipts take in production.
{
  const signer = await WebCryptoSigner.fromPrivateKeyPem(vectors.privateKeyPem)
  const spki = await signer.publicKeySpki()
  check('spki parses from vector pkcs8', spki.length > 0)

  const pubKey = await crypto.subtle.importKey(
    'spki',
    pemToUint8(vectors.publicKeyPem),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  )

  const v0 = vectors.receipts[0]
  const canonical = receiptSigningString(v0.deviceId, v0.receipt, v0.previousReceiptHash ?? undefined)
  const derSig = await signer.sign(new TextEncoder().encode(canonical))

  // WebCrypto verifies P1363, our signer emits DER — convert for verification.
  const p1363 = derToP1363Local(derSig, 32)
  const verifies = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    pubKey,
    p1363.buffer as ArrayBuffer,
    new TextEncoder().encode(canonical).buffer as ArrayBuffer,
  )
  check('WebCryptoSigner signature verifies against vector public key', verifies)

  // The vector's own published signature must also verify — sanity on the key pair.
  const vecSig = derToP1363Local(base64ToUint8(v0.signature), 32)
  const vecVerifies = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    pubKey,
    vecSig.buffer as ArrayBuffer,
    new TextEncoder().encode(canonical).buffer as ArrayBuffer,
  )
  check('published vector signature verifies (key pair sanity)', vecVerifies)

  // Fresh key generation path — the registration flow.
  const gen = await WebCryptoSigner.generate()
  const sig2 = await gen.signer.sign(new TextEncoder().encode('probe'))
  const spki2 = await gen.signer.publicKeySpki()
  const pub2 = await crypto.subtle.importKey('spki', spki2.buffer as ArrayBuffer, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  const ver2 = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    pub2,
    derToP1363Local(sig2, 32).buffer as ArrayBuffer,
    new TextEncoder().encode('probe').buffer as ArrayBuffer,
  )
  check('generated signer: signature verifies, spki consistent', ver2)
  // The recovered SPKI from a re-imported private key must match the original export.
  const reimported = await WebCryptoSigner.fromPrivateKeyPem(gen.privateKeyPem)
  const spkiRe = await reimported.publicKeySpki()
  check('spki recovered from exported pkcs8 matches original', bytesEq(spkiRe, spki2))
}

function pemToUint8(pem: string): Uint8Array {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  return base64ToUint8(b64)
}
function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
function bytesEq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
/** DER ECDSA -> fixed-width P1363, minimal copy for verification only. */
function derToP1363Local(der: Uint8Array, size: number): Uint8Array {
  let o = 0
  if (der[o++] !== 0x30) throw new Error('not DER seq')
  o++ // seq len (short form assumed for P-256)
  if (der[o++] !== 0x02) throw new Error('expected int r')
  const rLen = der[o++]
  let r = der.slice(o, o + rLen); o += rLen
  if (der[o++] !== 0x02) throw new Error('expected int s')
  const sLen = der[o++]
  let s = der.slice(o, o + sLen)
  const trim = (v: Uint8Array) => { while (v.length > size && v[0] === 0) v = v.slice(1); return v }
  r = trim(r); s = trim(s)
  const out = new Uint8Array(size * 2)
  out.set(r, size - r.length)
  out.set(s, size * 2 - s.length)
  return out
}

console.log(`\n${passed} passed, ${failed} failed`)
Deno.exit(failed ? 1 : 0)
