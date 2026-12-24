/**
 * Live FDMS test-environment probe for device 40760 (cert on this machine).
 * Proves the DenoMtlsTransport + WebCryptoSigner + vendored core against the
 * real ZIMRA test server: ping, getConfig, getStatus.
 *
 * Run: deno run --allow-net --allow-read scripts/zimra-live-probe.ts
 */
import { FiscalDevice, MemoryStorage } from '../supabase/functions/_shared/zimrafdms/index.js'
import { WebCryptoSigner, DenoMtlsTransport } from '../supabase/functions/_shared/fdms-runtime.ts'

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
const device = new FiscalDevice(identity, { signer, transport, storage: new MemoryStorage() }, { environment: 'test' })

console.log('machine TZ offset (min):', new Date().getTimezoneOffset())

try {
  const ping = await device.ping()
  console.log('PING ok:', JSON.stringify(ping))
} catch (e) {
  console.error('PING failed:', (e as Error).message)
  Deno.exit(1)
}

try {
  const cfg = await device.getConfig()
  console.log('CONFIG ok: taxpayer', cfg.taxPayerName, '| operatingMode', cfg.deviceOperatingMode,
    '| certValidTill', cfg.certificateValidTill, '| taxes', JSON.stringify((cfg.applicableTaxes || []).map((t: { taxID: number; taxPercent: number | null }) => ({ id: t.taxID, pct: t.taxPercent }))))
} catch (e) {
  console.error('CONFIG failed:', (e as Error).message)
}

try {
  const st = await device.getStatus()
  console.log('STATUS:', JSON.stringify({
    fiscalDayStatus: st.fiscalDayStatus,
    lastReceiptGlobalNo: st.lastReceiptGlobalNo,
    lastFiscalDayNo: st.lastFiscalDayNo,
    closingError: st.fiscalDayClosingErrorCode,
    counters: Array.isArray(st.fiscalDayCounter) ? st.fiscalDayCounter.length : st.fiscalDayCounter,
  }))
} catch (e) {
  console.error('STATUS failed:', (e as Error).message)
}
