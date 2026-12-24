/**
 * Full live fiscal-day cycle against the ZIMRA FDMS test environment through
 * the Deno edge runtime adapters + vendored core. This is the end-to-end proof
 * required before the edge functions are rebuilt on the SDK:
 *
 *   1. close any day left open (server-counters recovery, date search)
 *   2. openDay -> submit two chained receipts -> closeDay -> poll to Closed
 *
 * Run: deno run --allow-net --allow-read scripts/zimra-live-cycle.ts
 */
import {
  FiscalDevice, FdmsClient, cents,
  fiscalDaySigningString, signCanonicalString, toCents,
} from '../supabase/functions/_shared/zimrafdms/index.js'
import { WebCryptoSigner, DenoMtlsTransport } from '../supabase/functions/_shared/fdms-runtime.ts'

// Harness state must survive process restarts exactly like production's does —
// a memory-only device loses the hash chain between runs. Tiny atomic-write
// file storage over Deno APIs (write-temp-then-rename, same as the SDK's Node
// FileStorage contract).
class DenoFileStorage {
  constructor(private readonly dir: string) {}
  private path(key: string) { return `${this.dir}/${key}.json` }
  async get(key: string): Promise<string | null> {
    try { return new TextDecoder().decode(Deno.readFileSync(this.path(key))) }
    catch { return null }
  }
  async set(key: string, value: string): Promise<void> {
    const tmp = `${this.path(key)}.tmp`
    Deno.writeTextFileSync(tmp, value)
    Deno.renameSync(tmp, this.path(key))
  }
  async delete(key: string): Promise<void> {
    try { Deno.removeSync(this.path(key)) } catch { /* absent is fine */ }
  }
}
try { Deno.mkdirSync('.zimra-harness') } catch { /* exists */ }

const certificatePem = new TextDecoder().decode(Deno.readFileSync('device-cert.pem'))
const privateKeyPem = new TextDecoder().decode(Deno.readFileSync('device-key.pem'))

const identity = {
  deviceId: 40760,
  serialNumber: 'ZIMRAVD-4295',
  modelName: 'tengaPOS-v2',
  modelVersion: '2.0.0',
}

const signer = await WebCryptoSigner.fromPrivateKeyPem(privateKeyPem)
const transport = new DenoMtlsTransport(certificatePem, privateKeyPem)
const device = new FiscalDevice(identity, { signer, transport, storage: new DenoFileStorage('.zimra-harness') }, { environment: 'test' })
const http = new FdmsClient(identity, transport, { environment: 'test' })

function fdmsDateOnly(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// deno-lint-ignore no-explicit-any
type Counter = any

let st = await device.getStatus()
console.log('start status:', st.fiscalDayStatus, 'lastDay', st.lastFiscalDayNo, 'lastGlobal', st.lastReceiptGlobalNo)

// ── Recovery close of whatever day is open ─────────────────────────────────
if (st.fiscalDayStatus === 'FiscalDayOpened' || st.fiscalDayStatus === 'FiscalDayCloseFailed') {
  const dayNo = st.lastFiscalDayNo
  const counters: Counter[] = (st.fiscalDayCounter || []).filter((c: Counter) => toCents(c.fiscalCounterValue) !== 0)
  console.log(`day ${dayNo} open, ${counters.length} non-zero server counters — attempting recovery close`)
  // deno-lint-ignore no-explicit-any
  const dq: any = st.fiscalDayDocumentQuantities
  const receiptCounter = Array.isArray(dq)
    ? dq.reduce((n: number, x: { quantity?: number }) => n + (x.quantity || 0), 0)
    : undefined
  console.log('document quantities:', JSON.stringify(dq), '-> receiptCounter guess', receiptCounter)

  let closed = false
  for (let back = 0; back <= 30 && !closed; back++) {
    const d = new Date(Date.now() - back * 86400000)
    const dateStr = fdmsDateOnly(d)
    const canonical = fiscalDaySigningString(identity.deviceId, dayNo, dateStr, counters)
    const signature = await signCanonicalString(signer, canonical)
    try {
      await http.request('POST', http.devicePath('CloseDay'), {
        fiscalDayNo: dayNo,
        fiscalDayCounters: counters,
        fiscalDayDeviceSignature: signature,
        ...(receiptCounter ? { receiptCounter } : {}),
      })
      console.log(`recovery close accepted with date ${dateStr}`)
      closed = true
    } catch (e) {
      const msg = (e as Error).message
      if (msg.includes('BadCertificateSignature') || msg.includes('signature')) {
        console.log(`  date ${dateStr}: wrong date (signature mismatch)`)
        continue
      }
      console.error(`  date ${dateStr}: unexpected error:`, msg)
      break
    }
  }
  if (!closed) {
    console.error('could not recovery-close the open day — manual portal intervention needed')
    Deno.exit(1)
  }
  // let the close settle
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    st = await device.getStatus()
    if (st.fiscalDayStatus === 'FiscalDayClosed') break
    console.log('  close settling:', st.fiscalDayStatus)
  }
  if (st.fiscalDayStatus !== 'FiscalDayClosed') {
    console.error('recovery close did not settle:', st.fiscalDayStatus, st.fiscalDayClosingErrorCode || '')
    Deno.exit(1)
  }
  console.log('recovery close settled: FiscalDayClosed')
}

// ── Clean full cycle ───────────────────────────────────────────────────────
await device.reconcile()
const cfg = await device.getConfig()
// deno-lint-ignore no-explicit-any
const taxes: any[] = cfg.applicableTaxes || []
const stdTax = taxes.find((t) => t.taxPercent != null && t.taxPercent > 0) || taxes[0]
console.log('using tax:', JSON.stringify(stdTax))

let dayNo = 0
const curStatus = await device.getStatus()
if (curStatus.fiscalDayStatus === 'FiscalDayOpened') {
  console.log('day already open server-side:', curStatus.lastFiscalDayNo, '— adopting (state restored from harness storage)')
  dayNo = curStatus.lastFiscalDayNo ?? 0
} else {
  const opened = await device.openDay()
  dayNo = opened.fiscalDayNo
  console.log('day opened:', dayNo)
}

const sale1 = await device.submitReceipt({
  currency: 'USD',
  invoiceNo: `CYCLE-${Date.now()}-1`,
  lines: [
    { name: 'Cycle test item A', price: 10, quantity: 2, taxId: stdTax.taxID, taxPercent: stdTax.taxPercent ?? null },
  ],
  payments: [{ moneyType: 'Cash', amount: 20 }],
})
console.log('receipt 1 accepted: global', sale1.receipt.receiptGlobalNo, 'counter', sale1.receipt.receiptCounter,
  'validationErrors:', JSON.stringify(sale1.response.validationErrors || []))
console.log('  qrData:', sale1.qrData)

const sale2 = await device.submitReceipt({
  currency: 'USD',
  invoiceNo: `CYCLE-${Date.now()}-2`,
  lines: [
    { name: 'Cycle test item B', price: cents('5.50'), quantity: 1, taxId: stdTax.taxID, taxPercent: stdTax.taxPercent ?? null },
    { name: 'Cycle test item C', price: cents('4.50'), quantity: 2, taxId: stdTax.taxID, taxPercent: stdTax.taxPercent ?? null },
  ],
  payments: [
    { moneyType: 'Cash', amount: cents('10.00') },
    { moneyType: 'Card', amount: cents('4.50') },
  ],
})
console.log('receipt 2 accepted: global', sale2.receipt.receiptGlobalNo, 'counter', sale2.receipt.receiptCounter,
  'validationErrors:', JSON.stringify(sale2.response.validationErrors || []))

// hash chain continuity: receipt 2 must chain on receipt 1's hash
console.log('chain check: r1 hash =', sale1.receipt.receiptDeviceSignature.hash.slice(0, 16),
  '| r2 prev chain embedded in canonical (verified server-side by acceptance)')

await device.closeDay()
console.log('close submitted, polling...')
let finalStatus = 'FiscalDayCloseInitiated'
for (let i = 0; i < 12 && finalStatus !== 'FiscalDayClosed'; i++) {
  await new Promise((r) => setTimeout(r, 3000))
  const s2 = await device.getStatus()
  finalStatus = s2.fiscalDayStatus
  if (s2.fiscalDayClosingErrorCode) {
    console.error('close failed server-side:', s2.fiscalDayClosingErrorCode)
    break
  }
}
console.log(finalStatus === 'FiscalDayClosed' ? 'FULL CYCLE PASSED — FiscalDayClosed' : `cycle incomplete: ${finalStatus}`)
Deno.exit(finalStatus === 'FiscalDayClosed' ? 0 : 1)
