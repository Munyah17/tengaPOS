// Active fallback for the ZeePay confirmation loop -- same job as
// paynow-poll-status: when the webhook is dropped in transit the session
// would sit on "pending" forever even though ZeePay knows the outcome.
// PaymentReturn.jsx calls this once if passive polling times out; the
// EcoCash direct-PIN flow polls it continuously.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const ZEEPAY_BASE = 'https://api.zeepay.co.zw'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

// ZeePay payment.status -> our internal status
const STATUS_MAP: Record<string, string> = {
  'succeeded':  'paid',
  'processing': 'pending',
  'pending':    'pending',
  'failed':     'failed',
  'expired':    'cancelled',
  'cancelled':  'cancelled',
  'refunded':   'failed',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const { reference } = await req.json()
    if (!reference) return json({ error: 'Missing reference' }, 400)

    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '')
    const { data: { user: caller }, error: authErr } = await supabase.auth.getUser(jwt)
    if (authErr || !caller) return json({ error: 'Not authenticated' }, 401)

    const { data: session } = await supabase
      .from('payment_sessions')
      .select('id, tenant_id, provider, status, paynow_reference, tenants(zeepay_api_key)')
      .eq('reference', reference)
      .maybeSingle()

    if (!session || session.provider !== 'zeepay') {
      return json({ error: 'Session not found' }, 404)
    }

    const { data: callerRow } = await supabase
      .from('users')
      .select('tenant_id')
      .eq('id', caller.id)
      .maybeSingle()
    if (callerRow?.tenant_id !== session.tenant_id) {
      return json({ error: 'Not authorized for this tenant' }, 403)
    }

    if (!session.paynow_reference) {
      // No ZeePay payment id recorded yet -- nothing to poll.
      return json({ status: session.status })
    }

    const apiKey = (session.tenants as any)?.zeepay_api_key
    if (!apiKey) return json({ error: 'ZeePay not configured for this tenant' }, 400)

    const zres = await fetch(`${ZEEPAY_BASE}/v1/payments/${session.paynow_reference}`, {
      headers: { 'X-API-Key': apiKey },
    })
    const zbody = await zres.json().catch(() => ({}))
    if (!zres.ok) {
      return json({ error: `ZeePay lookup failed (${zres.status})`, status: session.status }, 502)
    }

    const payment = zbody?.payment || zbody
    const ourStatus = STATUS_MAP[String(payment?.status || '').toLowerCase()] ?? session.status

    if (ourStatus !== session.status) {
      await supabase
        .from('payment_sessions')
        .update({ status: ourStatus, updated_at: new Date().toISOString() })
        .eq('id', session.id)
    }

    return json({ status: ourStatus })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
