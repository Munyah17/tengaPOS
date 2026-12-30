import { authorizeFiscalCall } from '../_shared/fdms-device.ts'
import { buildCsr, deviceCommonName } from '../_shared/zimrafdms/index.js'
import { WebCryptoSigner, DenoMtlsTransport } from '../_shared/fdms-runtime.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const auth = await authorizeFiscalCall(req, json)
    if (auth instanceof Response) return auth
    const { supabase, cfg } = auth

    const deviceId = String(cfg.device_id).trim()
    const serialNo = String(cfg.device_serial_no || '').trim()
    if (!serialNo) return json({ error: 'Device serial number not configured, it is required for the CSR.' }, 400)

    // Fresh keypair + CSR (same CN rules as registerDevice). IssueCertificate
    // is mTLS with the CURRENT certificate — the SDK has no wrapper for it,
    // so the request goes through the same proven transport directly.
    const { signer, privateKeyPem } = await WebCryptoSigner.generate()
    const cn = deviceCommonName(serialNo, Number(deviceId))
    const csrPem = await buildCsr(signer, cn)

    const transport = new DenoMtlsTransport(
      cfg.device_certificate as string,
      cfg.device_private_key as string,
    )
    const base = cfg.fdms_environment === 'test' ? 'https://fdmsapitest.zimra.co.zw' : 'https://fdmsapi.zimra.co.zw'
    const res = await transport.request({
      method: 'POST',
      url: `${base}/Device/v1/${deviceId}/IssueCertificate`,
      headers: {
        'Content-Type': 'application/json',
        'DeviceModelName': (cfg.device_model_name as string) || 'tengaPOS-v2',
        'DeviceModelVersion': (cfg.device_model_version_no as string) || '2.0.0',
      },
      body: JSON.stringify({ certificateRequest: csrPem }),
      timeoutMs: 30000,
    })
    if (res.status >= 400) return json({ error: res.text.slice(0, 400) }, 400)
    const data = JSON.parse(res.text) as { certificate?: string; deviceCertificate?: string }
    const cert = data.certificate || data.deviceCertificate
    if (!cert) return json({ error: 'No certificate returned by FDMS' }, 400)

    // The new cert only becomes usable with its paired key — persist both
    // atomically; if this write fails the fresh keypair is simply discarded.
    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        device_private_key: privateKeyPem,
        device_certificate: cert,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', cfg.tenant_id)
    if (updateErr) throw updateErr
    return json({ success: true, certificate: cert })
  } catch (err) {
    return json({ error: (err as Error).message }, 500)
  }
})
