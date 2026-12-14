// Pushes a PDF receipt to a customer's WhatsApp via the WhatsApp Business
// Cloud API (Meta). Paid metered add-on -- tenants.features.whatsapp_receipts
// unlocks it, consume_whatsapp_receipt() decides which pool pays for each
// send: the tier's monthly quota first, then prepaid top-up credits.
//
// IMPORTANT -- how the message is actually delivered: business-initiated
// WhatsApp messages outside the 24h customer window MUST go through a
// pre-approved Meta template, and the PDF rides inside that template as a
// "document" header parameter. The old version sent a free-form document
// message which Meta rejected every time a customer hadn't messaged the
// business first -- i.e. almost always. Template name comes from
// WHATSAPP_TEMPLATE_RECEIPT (env or platform_secrets). If no template is
// configured yet we still try the free-form send (it works inside the 24h
// window, e.g. a customer who just WhatsApp'd the shop) and surface
// Meta's own error when it doesn't.
//
// The PDF is generated client-side (src/utils/receiptPdf.js -- fiscal QR/
// verification codes included, so fiscalised receipts go through the same
// pipe unchanged) and uploaded to the private 'receipts' bucket before
// this runs; this function mints a short-lived signed URL for Meta to
// fetch once.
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

// WhatsApp Cloud API wants E.164 digits, no leading '+'. Doesn't attempt to
// guess a missing country code -- the phone field's own placeholder/label
// in the UI is where that guidance belongs, not a silent guess here that
// could send someone else's number a stranger's receipt.
function normalizePhone(raw: string): string | null {
  const digits = String(raw || '').replace(/[^\d+]/g, '').replace(/^\+/, '')
  return digits.length >= 9 ? digits : null
}

// Credentials resolve env first, then platform_secrets (Communications
// hub plug-and-play store) -- same pattern as send-tenant-email.
async function channelConfig(admin: ReturnType<typeof createClient>, envName: string) {
  const env = Deno.env.get(envName)
  if (env) return env
  const { data } = await admin.from('platform_secrets').select('value').eq('name', envName.toLowerCase()).maybeSingle()
  return data?.value || null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '')
    const { data: { user: caller }, error: authErr } = await admin.auth.getUser(jwt)
    if (authErr || !caller) return json({ error: 'Not authenticated' }, 401)

    const { tenant_id, phone, storage_path, filename, receipt_number, business_name } = await req.json()
    if (!tenant_id || !phone || !storage_path) {
      return json({ error: 'tenant_id, phone, and storage_path are required' }, 400)
    }

    // Caller must actually belong to this tenant -- never trust a
    // client-supplied tenant_id alone (a cashier's own JWT proves who
    // they are, not which tenant they're allowed to send receipts for).
    const { data: callerRow } = await admin.from('users').select('tenant_id').eq('id', caller.id).maybeSingle()
    if (!callerRow || callerRow.tenant_id !== tenant_id) return json({ error: 'Not authorized for this tenant' }, 403)

    // Meter first: this stamps the send row and picks the pool
    // (monthly quota -> top-up credits) atomically, so racing sends
    // can't overspend either side.
    const { data: consume, error: consumeErr } = await admin.rpc('consume_whatsapp_receipt', {
      p_tenant_id: tenant_id,
      p_phone: phone,
      p_receipt_number: receipt_number || null,
      p_storage_path: storage_path,
    })
    if (consumeErr) return json({ error: consumeErr.message }, 500)
    if (!consume?.ok) {
      if (consume?.error === 'whatsapp_receipts_inactive') {
        return json({ error: 'WhatsApp Receipts isn\'t active for this business, subscribe in Settings to turn it on.' }, 403)
      }
      if (consume?.error === 'quota_exhausted') {
        return json({
          error: `Monthly receipt limit reached (${consume.used}/${consume.quota}) and no top-up credits left. Top up or upgrade in Settings.`,
          quota_exhausted: true,
        }, 402)
      }
      return json({ error: consume?.error || 'Could not send the receipt' }, 403)
    }

    const accessToken = await channelConfig(admin, 'WHATSAPP_ACCESS_TOKEN')
    const phoneNumberId = await channelConfig(admin, 'WHATSAPP_PHONE_NUMBER_ID')
    const templateName = await channelConfig(admin, 'WHATSAPP_TEMPLATE_RECEIPT')
    if (!accessToken || !phoneNumberId) {
      await admin.rpc('record_whatsapp_send', { p_send_id: consume.send_id, p_status: 'failed', p_error: 'WhatsApp not configured' })
      return json({ error: 'WhatsApp isn\'t connected yet. Contact tengaPOS support to finish setup.' }, 503)
    }

    const to = normalizePhone(phone)
    if (!to) {
      await admin.rpc('record_whatsapp_send', { p_send_id: consume.send_id, p_status: 'failed', p_error: 'invalid phone' })
      return json({ error: 'That phone number doesn\'t look valid' }, 400)
    }

    // 10 minutes is generous for WhatsApp to fetch it once; the bucket
    // itself stays private the whole time either way.
    const { data: signed, error: signErr } = await admin.storage.from('receipts').createSignedUrl(storage_path, 600)
    if (signErr || !signed?.signedUrl) {
      await admin.rpc('record_whatsapp_send', { p_send_id: consume.send_id, p_status: 'failed', p_error: signErr?.message || 'signed url failed' })
      return json({ error: signErr?.message || 'Could not prepare the receipt file' }, 500)
    }

    const docFilename = filename || `Receipt-${receipt_number || 'tengaPOS'}.pdf`

    // Template send is the reliable path -- works business-initiated, any
    // time. Free-form document is the fallback for the 24h window.
    const waBody = templateName
      ? {
          messaging_product: 'whatsapp',
          to,
          type: 'template',
          template: {
            name: templateName,
            language: { code: 'en_US' },
            components: [
              {
                type: 'header',
                parameters: [{ type: 'document', document: { link: signed.signedUrl, filename: docFilename } }],
              },
              {
                type: 'body',
                parameters: [
                  { type: 'text', text: String(business_name || 'Your store') },
                  { type: 'text', text: String(receipt_number || '-') },
                ],
              },
            ],
          },
        }
      : {
          messaging_product: 'whatsapp',
          to,
          type: 'document',
          document: { link: signed.signedUrl, filename: docFilename },
        }

    const waRes = await fetch(`https://graph.facebook.com/v20.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(waBody),
    })
    const waJson = await waRes.json()
    if (!waRes.ok) {
      const metaMsg = waJson?.error?.message || 'WhatsApp declined to send this message'
      await admin.rpc('record_whatsapp_send', { p_send_id: consume.send_id, p_status: 'failed', p_error: metaMsg })
      return json({ error: metaMsg }, 502)
    }

    await admin.rpc('record_whatsapp_send', { p_send_id: consume.send_id, p_status: 'sent' })

    return json({
      sent: true,
      via: templateName ? 'template' : 'session',
      billed_from: consume.source,
      quota_used: consume.used,
      quota: consume.quota,
      credits_left: consume.credits,
    })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
