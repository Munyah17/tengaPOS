// ZeePay payment session initiator
// Creates a payment with ZeePay and returns either a hosted checkout URL
// (default) or, for EcoCash direct mode, the PIN-push instructions while the
// customer's handset gets the approval prompt.
// The vendor's own API key (tenants.zeepay_api_key) never leaves the server.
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

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const { tenant_id, amount, items, return_url, customer_phone, method } = await req.json()

    if (!tenant_id || !amount || !Array.isArray(items) || items.length === 0) {
      return json({ error: 'Missing required fields: tenant_id, amount, items' }, 400)
    }

    // Same membership check as paynow-initiate: a signed-in member of the
    // tenant the checkout is for.
    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '')
    const { data: { user: caller }, error: authErr } = await supabase.auth.getUser(jwt)
    if (authErr || !caller) return json({ error: 'Not authenticated' }, 401)

    const { data: callerRow } = await supabase
      .from('users')
      .select('tenant_id, is_active')
      .eq('id', caller.id)
      .maybeSingle()
    if (!callerRow?.is_active || callerRow.tenant_id !== tenant_id) {
      return json({ error: 'Not authorized for this tenant' }, 403)
    }

    if (!(Number(amount) > 0)) {
      return json({ error: 'Amount must be greater than zero' }, 400)
    }

    // Platform master switch -- the super admin toggles gateways in
    // platform_settings.payment_gateways; a disabled gateway can't open
    // sessions no matter what the vendor configured.
    const { data: gw } = await supabase
      .from('platform_settings')
      .select('value')
      .eq('key', 'payment_gateways')
      .maybeSingle()
    if (gw?.value?.zeepay?.enabled !== true) {
      return json({ error: 'ZeePay is currently disabled by the platform.' }, 403)
    }

    const { data: tenant } = await supabase
      .from('tenants')
      .select('zeepay_api_key, name')
      .eq('id', tenant_id)
      .single()

    if (!tenant?.zeepay_api_key) {
      return json({
        error: 'ZeePay is not configured. Go to Settings → Payments to add your ZeePay API key.',
      }, 400)
    }

    const reference = `TPOS-Z-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`
    const direct = method === 'ecocash' && !!customer_phone
    if (method === 'ecocash' && (!customer_phone || !/^\+?\d{9,15}$/.test(String(customer_phone)))) {
      return json({ error: 'EcoCash PIN push needs a valid customer phone number' }, 400)
    }

    const payload: Record<string, unknown> = {
      amount:    Number(amount),
      currency:  'USD',
      reference,
      returnUrl: return_url,
    }
    if (direct) {
      // EcoCash PIN push: approval prompt goes to the handset, no redirect.
      payload.customerPhone     = customer_phone
      payload.paymentMethodCode = 'ecocash'
      payload.checkoutMode      = 'direct'
    }

    const zres = await fetch(`${ZEEPAY_BASE}/v1/payments`, {
      method: 'POST',
      headers: {
        'Content-Type':  'application/json',
        'X-API-Key':     tenant.zeepay_api_key,
        'Idempotency-Key': reference,
      },
      body: JSON.stringify(payload),
    })
    const zbody = await zres.json().catch(() => ({}))
    if (!zres.ok) {
      // Keep the real status for diagnosis, but don't relay ZeePay's raw
      // body to the till -- generic message like the Paynow path.
      console.error('zeepay-initiate: ZeePay error', zres.status, JSON.stringify(zbody).slice(0, 500))
      return json({ error: zbody?.error || zbody?.message || `ZeePay rejected the payment (${zres.status})` }, 400)
    }

    const payment = zbody?.payment || zbody
    const checkoutUrl = payment?.checkoutUrl
    const paymentId   = payment?.id

    const { data: session } = await supabase
      .from('payment_sessions')
      .insert({
        tenant_id,
        reference,
        amount:           Number(amount).toFixed(2),
        browser_url:      checkoutUrl || null,
        paynow_reference: paymentId || null,
        status:           'pending',
        order_data:       { items, total: Number(amount) },
        provider:         'zeepay',
      })
      .select('id')
      .single()

    return json({
      reference,
      sessionId:   session?.id,
      mode:        direct ? 'direct' : 'hosted',
      checkoutUrl: checkoutUrl || null,
      instructions: payment?.customerAction?.instructions || null,
    })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
