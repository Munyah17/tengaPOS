// ZeePay webhook receiver (server-to-server)
// ZeePay POSTs signed events; we verify X-ZeePay-Signature (HMAC-SHA256 over
// the raw body, keyed with the tenant's webhook secret) then update the
// payment_sessions row. No money ever touches this function.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ZeePay event -> our internal session status
const EVENT_MAP: Record<string, string> = {
  'payment.succeeded': 'paid',
  'payment.failed':    'failed',
  'payment.expired':   'cancelled',
}

serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const body = await req.text()
    const signature = req.headers.get('x-zeepay-signature') || ''

    let event: any
    try {
      event = JSON.parse(body)
    } catch {
      return new Response('Invalid JSON', { status: 400 })
    }

    const data = event?.data || {}
    // Defensive: ZeePay's payload may carry the merchant reference under any
    // of these fields depending on the surface that created the payment.
    const reference = data.reference || data.merchantReference || data.externalReference || event?.reference
    if (!reference) return new Response('Missing reference', { status: 400 })

    const { data: session } = await supabase
      .from('payment_sessions')
      .select('id, tenant_id, provider, status, tenants(zeepay_webhook_secret)')
      .eq('reference', reference)
      .maybeSingle()

    if (!session || session.provider !== 'zeepay') {
      return new Response('Session not found', { status: 404 })
    }

    const secret = (session.tenants as any)?.zeepay_webhook_secret
    if (!secret) {
      // Can't verify an unsigned webhook -- drop it rather than trust it.
      return new Response('Webhook secret not configured', { status: 400 })
    }
    const expected = await hmacSha256Hex(secret, body)
    const received = signature.replace(/^sha256=/i, '')
    if (received.toLowerCase() !== expected) {
      return new Response('Signature verification failed', { status: 400 })
    }

    const ourStatus = EVENT_MAP[event?.type]
    if (!ourStatus) {
      // subscription.*, settlement.*, refund.* etc -- acknowledged, not ours.
      return new Response('OK', { status: 200 })
    }

    // Don't reopen a session that already reached a terminal state.
    if (['paid', 'failed', 'cancelled'].includes(session.status)) {
      return new Response('OK', { status: 200 })
    }

    const update: Record<string, unknown> = {
      status:     ourStatus,
      updated_at: new Date().toISOString(),
    }
    if (data.id) update.paynow_reference = data.id

    await supabase
      .from('payment_sessions')
      .update(update)
      .eq('id', session.id)

    return new Response('OK', { status: 200 })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return new Response(msg, { status: 500 })
  }
})
