import { buildDevice, authorizeFiscalCall } from '../_shared/fdms-device.ts'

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
    const { device } = await buildDevice(auth.supabase, auth.cfg)
    const ping = await device.ping()
    return json({ success: true, status: 'reachable', ...ping })
  } catch (err) {
    return json({ error: (err as Error).message }, 500)
  }
})
