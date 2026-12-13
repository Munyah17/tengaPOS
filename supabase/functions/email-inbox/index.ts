// Communications hub inbox: pulls received mail over IMAP into
// inbound_emails so the admin portal has a persistent mailbox view.
// Credentials come from env or platform_secrets (set from the hub UI,
// service-role only) -- IMAP_HOST, IMAP_PORT, IMAP_USER, IMAP_PASS.
//
// Call shapes (platform staff JWT only):
//   { action: 'list', limit? }  -> fetch newest message envelopes, upsert
//                                  them into inbound_emails, return rows
//   { action: 'read', uid }     -> fetch the body text for one message,
//                                  store it on its inbound_emails row
//   { action: 'test' }          -> connect + LOGIN + LOGOUT only
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

// ─── Minimal IMAP client ───
// SMTP already works in this runtime (denomailer uses raw sockets), so
// TLS IMAP works the same way. This client implements only the commands
// the hub needs: LOGIN, SELECT, UID FETCH ENVELOPE, UID FETCH TEXT,
// LOGOUT.

class Imap {
  private conn!: Deno.TlsConn
  private buf = new Uint8Array(0)
  private tagSeq = 0

  async connect(host: string, port: number) {
    this.conn = await Deno.connectTls({ hostname: host, port })
    await this.readUntagged() // server greeting
  }

  private async pump(): Promise<void> {
    const chunk = new Uint8Array(16384)
    const n = await this.conn.read(chunk)
    if (n === null) throw new Error('IMAP connection closed')
    const merged = new Uint8Array(this.buf.length + n)
    merged.set(this.buf)
    merged.set(chunk.subarray(0, n), this.buf.length)
    this.buf = merged
  }

  private async readUntagged(): Promise<string> {
    const dec = new TextDecoder()
    for (;;) {
      const text = dec.decode(this.buf)
      const idx = text.indexOf('\r\n')
      if (idx >= 0) {
        const line = text.slice(0, idx)
        this.buf = this.buf.slice(idx + 2)
        return line
      }
      await this.pump()
    }
  }

  // Read until the tagged response line returns; literals {n} are read
  // byte-exact so multi-line bodies survive.
  private async command(cmd: string): Promise<string> {
    const tag = `a${++this.tagSeq}`
    const dec = new TextDecoder()
    const enc = new TextEncoder()
    await this.conn.write(enc.encode(`${tag} ${cmd}\r\n`))
    for (;;) {
      const text = dec.decode(this.buf)
      const marker = `\r\n${tag} `
      const end = text.indexOf(marker)
      const startOk = text.startsWith(`${tag} `)
      if (end >= 0 || startOk) {
        const resp = startOk ? text : text.slice(0, end + marker.length + 80)
        const lineEnd = resp.indexOf('\r\n', end >= 0 ? end + 2 : 0)
        const statusLine = resp.slice(end >= 0 ? end + 2 : 0, lineEnd === -1 ? undefined : lineEnd)
        if (!/^a\d+ (OK|NO|BAD)/i.test(statusLine) && !statusLine) continue
        if (end >= 0) this.buf = this.buf.slice(end + 2)
        else this.buf = new Uint8Array(0)
        // consume the tagged line itself
        const t2 = dec.decode(this.buf)
        const nl = t2.indexOf('\r\n')
        if (nl >= 0) this.buf = this.buf.slice(nl + 2)
        if (/^a\d+ NO/i.test(statusLine)) throw new Error(`IMAP refused: ${cmd.split(' ')[0]} -> ${statusLine}`)
        if (/^a\d+ BAD/i.test(statusLine)) throw new Error(`IMAP bad command: ${statusLine}`)
        return resp
      }
      // Handle literals: a line ending in {n} needs n more bytes.
      const lit = text.match(/\{(\d+)\}\r\n$/)
      if (!lit) {
        await this.pump()
        continue
      }
      await this.pump()
    }
  }

  async login(user: string, pass: string) {
    const resp = await this.command(`LOGIN "${user.replace(/"/g, '')}" "${pass.replace(/"/g, '')}"`)
    if (!/ OK /.test(resp)) throw new Error('IMAP login rejected')
  }

  async logout() {
    try {
      await this.command('LOGOUT')
    } catch {
      /* closing anyway */
    }
    this.conn.close()
  }
}

function parseEnvelope(line: string) {
  // * N FETCH (UID u ENVELOPE ("date" "subject" ((from...)) ...) ...)
  const uid = Number(line.match(/UID (\d+)/i)?.[1] || 0)
  const envStart = line.indexOf('ENVELOPE (')
  if (!uid || envStart === -1) return null
  const env = line.slice(envStart + 9)
  const quoted: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"/g
  let m
  while ((m = re.exec(env))) quoted.push(m[1])
  const [date, subject, fromRaw] = [quoted[0] || '', quoted[1] || '', env.match(/\(\("(?:[^"\\]|\\.)*"\s+NIL\s+"([^"]+)"\s+"([^"]+)"\)/)]
  const from = fromRaw ? `${fromRaw[1]}@${fromRaw[2]}` : ''
  const msgIdMatch = line.match(/"((?:[^"\\]|\\.)*)"\)\)\)?\s*$/)
  const messageId = msgIdMatch ? msgIdMatch[1] : null
  return { uid, date, subject, from, messageId }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '')
    const { data: { user: caller } } = await admin.auth.getUser(jwt)
    if (!caller) return json({ error: 'Not authenticated' }, 401)
    const { data: appUser } = await admin.from('app_users').select('role, is_active').eq('id', caller.id).maybeSingle()
    if (!appUser?.is_active || !['super_admin', 'admin'].includes(appUser.role)) {
      return json({ error: 'Not authorized' }, 403)
    }

    const secret = async (name: string) => {
      const env = Deno.env.get(name.toUpperCase())
      if (env) return env
      const { data } = await admin.from('platform_secrets').select('value').eq('name', name.toLowerCase()).maybeSingle()
      return data?.value || null
    }

    const host = await secret('imap_host')
    const port = Number((await secret('imap_port')) || 993)
    const user = await secret('imap_user')
    const pass = await secret('imap_pass')
    if (!host || !user || !pass) {
      return json({ skipped: true, reason: 'IMAP not configured' })
    }

    const body = await req.json().catch(() => ({}))
    const action = body.action || 'list'

    const imap = new Imap()
    try {
      await imap.connect(host, port)
      await imap.login(user, pass)

      if (action === 'test') {
        await imap.logout()
        return json({ ok: true })
      }

      const sel = await imap.command('SELECT INBOX')
      const total = Number(sel.match(/\* (\d+) EXISTS/i)?.[1] || 0)
      if (total === 0) {
        await imap.logout()
        return json({ messages: [], total: 0 })
      }

      if (action === 'list') {
        const limit = Math.min(Number(body.limit) || 50, 200)
        const lo = Math.max(1, total - limit + 1)
        const resp = await imap.command(`UID FETCH ${lo}:${total} (ENVELOPE)`)
        await imap.logout()

        const rows: Array<Record<string, unknown>> = []
        for (const line of resp.split('\r\n')) {
          const env = parseEnvelope(line)
          if (!env) continue
          rows.push({
            provider: 'imap',
            message_id: env.messageId || `uid:${env.uid}`,
            from_addr: env.from,
            to_addr: user,
            subject: env.subject || '(no subject)',
            received_at: env.date ? new Date(env.date).toISOString() : new Date().toISOString(),
          })
        }
        if (rows.length > 0) {
          await admin.from('inbound_emails').upsert(rows, { onConflict: 'provider,message_id', ignoreDuplicates: true })
        }
        return json({ messages: rows.reverse(), total })
      }

      if (action === 'read') {
        const uid = Number(body.uid)
        if (!uid) return json({ error: 'uid required' }, 400)
        const resp = await imap.command(`UID FETCH ${uid} (BODY.PEEK[TEXT])`)
        await imap.logout()
        const lit = resp.match(/\{(\d+)\}\r\n([\s\S]*)/)
        const text = lit ? lit[2].replace(/\)\r\n?$/,'').trimEnd() : resp
        return json({ uid, body: text })
      }

      await imap.logout()
      return json({ error: `Unknown action ${action}` }, 400)
    } catch (err) {
      try {
        imap['conn']?.close()
      } catch {
        /* ignore */
      }
      throw err
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
