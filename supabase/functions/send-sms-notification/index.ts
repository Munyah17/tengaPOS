// Generic SMS sender for automated notifications (support-ticket alerts
// today, same shape as send-whatsapp-notification for when automated
// sends need an SMS leg too).
//
// SMS gateways differ wildly, so this speaks the common denominator:
//   POST {SMS_API_URL}  { to, from, message }  Bearer {SMS_API_KEY}
// Set SMS_API_URL + SMS_API_KEY (and optionally SMS_SENDER_ID) in
// Supabase secrets when a provider is chosen; until then this no-ops
// (skipped:true, not an error) exactly like the WhatsApp templates do,
// so crons and triggers can call it unconditionally.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

function normalizePhone(raw: string): string | null {
  const digits = String(raw || '').replace(/[^\d+]/g, '').replace(/^\+/, '')
  return digits.length >= 9 ? digits : null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    // Same caller rules as send-whatsapp-notification: platform staff JWT
    // or the service-role bearer (pg_cron / SECURITY DEFINER triggers).
    // An open relay here lets strangers text anyone from the business's
    // sender account.
    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '')
    const { data: { user: caller } } = await admin.auth.getUser(jwt)
    if (!caller) {
      if (jwt !== Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) {
        return json({ error: 'Not authenticated' }, 401)
      }
    } else {
      const { data: appUser } = await admin.from('app_users').select('role').eq('id', caller.id).maybeSingle()
      if (!appUser || !['super_admin', 'admin'].includes(appUser.role)) {
        return json({ error: 'Not authorized' }, 403)
      }
    }

    const { phone, message } = await req.json()
    if (!phone || !message) return json({ error: 'phone and message are required' }, 400)

    const to = normalizePhone(phone)
    if (!to) return json({ error: 'Invalid phone number', skipped: true }, 200)

    // platform_secrets first, then env (Communications hub plug-and-play,
    // service-role only) -- portal-typed config is authoritative; a stale
    // env secret must never shadow it. Env remains the fallback.
    const secret = async (envName: string) => {
      const { data } = await admin.from('platform_secrets').select('value').eq('name', envName.toLowerCase()).maybeSingle()
      if (data?.value) return data.value
      return Deno.env.get(envName) || null
    }
    const apiUrl = await secret('SMS_API_URL')
    const apiKey = await secret('SMS_API_KEY')
    const senderId = (await secret('SMS_SENDER_ID')) || 'tengaPOS'
    if (!apiUrl || !apiKey) {
      // Not an error -- the expected state until an SMS provider is
      // chosen and its secrets are set. Callers treat skipped as a
      // successful no-op.
      return json({ skipped: true, reason: 'SMS provider not configured yet' }, 200)
    }

    const smsRes = await fetch(apiUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, from: senderId, message: String(message).slice(0, 480) }),
    })
    if (!smsRes.ok) {
      const text = await smsRes.text()
      return json({ error: `SMS provider returned ${smsRes.status}: ${text.slice(0, 200)}` }, 502)
    }

    return json({ sent: true })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
