import { authorizeFiscalCall } from '../_shared/fdms-device.ts'
import { registerDevice } from '../_shared/zimrafdms/index.js'
import { WebCryptoSigner } from '../_shared/fdms-runtime.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const auth = await authorizeFiscalCall(req, json, { requireRegistered: false })
    if (auth instanceof Response) return auth
    const { supabase, cfg, body } = auth
    const key = (body.activation_key as string) || (cfg.activation_key as string)
    if (!key) return json({ error: 'activation_key required' }, 400)
    if (!cfg.device_serial_no) {
      return json({ error: 'Device serial number not configured, it is required for the CSR.' }, 400)
    }

    const deviceId = String(cfg.device_id).trim()
    // Fresh ECDSA P-256 keypair on every attempt; the SDK builds the
    // ZIMRA-format CSR from the signer's public key.
    const { signer, privateKeyPem } = await WebCryptoSigner.generate()
    const registered = await registerDevice(
      {
        deviceId: Number(deviceId),
        serialNumber: String(cfg.device_serial_no).trim(),
        modelName: (cfg.device_model_name as string) || 'tengaPOS-v2',
        modelVersion: (cfg.device_model_version_no as string) || '2.0.0',
      },
      String(key),
      signer,
      { environment: cfg.fdms_environment === 'test' ? 'test' : 'production' },
    )

    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        is_registered: true,
        activation_key: key,
        device_private_key: privateKeyPem,
        device_certificate: registered.certificatePem,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', cfg.tenant_id)
    if (updateErr) throw updateErr
    return json({ success: true, certificate: registered.certificatePem })
  } catch (err) {
    return json({ error: (err as Error).message }, 500)
  }
})
