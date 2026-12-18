// Inbound email webhook: receives mail pushed by a provider (Mailgun
// Routes, Resend inbound, cPanel forward-to-script, etc.) and stores it
// in inbound_emails for the Communications hub. Alternative to IMAP pull
// for providers that push.
//
// Auth: shared secret -- the provider posts to
//   /functions/v1/inbound-email?key=<INBOUND_EMAIL_SECRET>
// Secret resolves env first, then platform_secrets ('inbound_email_secret').
//
// Accepted fields (providers name these differently -- all common
// spellings covered):
//   from / sender / From, to / recipient / To, subject / Subject,
//   body-plain / text / stripped-text / TextBody, Message-Id / message_id
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const pick = (obj: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    // Portal-typed value wins over env, consistent with every other
    // channel on the Communications hub.
    let secret: string | null = null
    {
      const { data } = await admin.from('platform_secrets').select('value').eq('name', 'inbound_email_secret').maybeSingle()
      secret = data?.value || Deno.env.get('INBOUND_EMAIL_SECRET') || null
    }
    const key = new URL(req.url).searchParams.get('key')
    if (!secret || key !== secret) return json({ error: 'Unauthorized' }, 401)

    let fields: Record<string, unknown> = {}
    const ctype = req.headers.get('Content-Type') || ''
    if (ctype.includes('application/x-www-form-urlencoded') || ctype.includes('multipart/form-data')) {
      const form = await req.formData()
      for (const [k, v] of form.entries()) if (typeof v === 'string') fields[k] = v
    } else {
      fields = await req.json().catch(() => ({}))
    }

    const from = pick(fields, 'from', 'sender', 'From', 'envelope-from')
    const to = pick(fields, 'to', 'recipient', 'To', 'envelope-to')
    const subject = pick(fields, 'subject', 'Subject')
    const text = pick(fields, 'body-plain', 'stripped-text', 'text', 'TextBody', 'plain')
    const messageId = pick(fields, 'Message-Id', 'message-id', 'message_id', 'MessageID')

    if (!from && !subject && !text) return json({ error: 'No recognizable email fields' }, 400)

    const { error } = await admin.from('inbound_emails').insert({
      provider: 'webhook',
      message_id: messageId || null,
      from_addr: from,
      to_addr: to,
      subject,
      body_text: text || null,
    })
    if (error && !error.message.includes('duplicate')) return json({ error: 'Store failed' }, 500)
    return json({ stored: true })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
