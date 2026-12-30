import { authorizeFiscalCall } from '../_shared/fdms-device.ts'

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
    const activationKey = (body.activation_key as string) || (cfg.activation_key as string)
    const serialNo = (body.device_serial_no as string) || (cfg.device_serial_no as string)
    if (!activationKey || !serialNo) {
      return json({ error: 'activation_key and device_serial_no required' }, 400)
    }

    // Public pre-registration check — no client certificate needed and the
    // activation key is NOT consumed by this call.
    const base = cfg.fdms_environment === 'test' ? 'https://fdmsapitest.zimra.co.zw' : 'https://fdmsapi.zimra.co.zw'
    const res = await fetch(`${base}/Public/v1/${cfg.device_id}/VerifyTaxpayerInformation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'DeviceModelName': (cfg.device_model_name as string) || 'tengaPOS-v2',
        'DeviceModelVersion': (cfg.device_model_version_no as string) || '2.0.0',
      },
      body: JSON.stringify({ activationKey, deviceSerialNo: serialNo }),
    })
    const text = await res.text()
    if (!res.ok) return json({ error: text.slice(0, 400) }, 400)
    const data = JSON.parse(text) as Record<string, unknown>

    // Same write-back as the legacy function — retrieved values let the
    // operator confirm the taxpayer record before burning the key.
    await supabase.from('tenant_fiscal_configs').update({
      tin: (data.taxPayerTIN as string) || cfg.tin,
      vat_number: (data.vatNumber as string) || cfg.vat_number,
      branch_name: (data.deviceBranchName as string) || cfg.branch_name,
      updated_at: new Date().toISOString(),
    }).eq('tenant_id', cfg.tenant_id)

    return json({ success: true, ...data })
  } catch (err) {
    return json({ error: (err as Error).message }, 500)
  }
})
