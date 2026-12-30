import { buildDevice, mirrorFiscalStatus, authorizeFiscalCall } from '../_shared/fdms-device.ts'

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
    const { device } = await buildDevice(supabase, cfg)
    const st = await device.getStatus()

    // Mirror the live truth onto the legacy columns — the UI reads those.
    await mirrorFiscalStatus(supabase, cfg.tenant_id, {
      fiscalDayStatus: st.fiscalDayStatus === 'FiscalDayOpened' ? 'open'
        : st.fiscalDayStatus === 'FiscalDayClosed' ? 'closed' : undefined,
      fiscalDayNo: st.lastFiscalDayNo ?? undefined,
      lastReceiptGlobalNo: st.lastReceiptGlobalNo,
    })

    return json({ success: true, ...st })
  } catch (err) {
    return json({ error: (err as Error).message }, 500)
  }
})
