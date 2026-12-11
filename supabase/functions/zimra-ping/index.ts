import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { fdmsBaseUrl, fdmsHeaders, fdmsFetch, fdmsErrorMessage, pemToDer } from '../_shared/fdms.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { tenant_id, deviceID } = await req.json()

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // Caller must be signed in; when a tenant_id is supplied it must be
    // their own (the ping reads that tenant's fiscal device config).
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const { data: { user: caller } } = await supabase.auth.getUser(jwt)
    if (!caller) {
      return new Response(JSON.stringify({ error: 'Not authenticated' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    if (tenant_id) {
      const { data: callerRow } = await supabase
        .from('users').select('tenant_id, is_active').eq('id', caller.id).maybeSingle()
      if (!callerRow?.is_active || callerRow.tenant_id !== tenant_id) {
        return new Response(JSON.stringify({ error: 'Not authorized for this tenant' }), {
          status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        })
      }
    }

    let device_id = deviceID
    let cfg: Record<string, unknown> | null = null

    if (tenant_id) {
      const { data } = await supabase
        .from('tenant_fiscal_configs')
        .select('device_id, device_model_name, device_model_version_no, device_certificate, device_private_key')
        .eq('tenant_id', tenant_id)
        .maybeSingle()
      cfg = data
      if (cfg) device_id = (cfg.device_id as string) || device_id
    }

    if (!device_id) {
      return new Response(JSON.stringify({ error: 'Device ID not configured' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // /Device/v1 endpoints are mTLS-secured: without the issued certificate
    // the request dies at the TLS layer with an unreadable error. Say so.
    if (cfg && !cfg.device_certificate) {
      return new Response(
        JSON.stringify({ error: 'Device is not registered with ZIMRA yet — register the device first, then test the connection.' }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      )
    }

    // TEMP DIAGNOSTIC: 401s give no clue whether the mTLS client was even
    // built. Probe createHttpClient directly so the response can say
    // whether the stored PEM loads and which FDMS host was called.
    let mtls: string
    if (cfg?.device_certificate && cfg?.device_private_key) {
      try {
        const probe = Deno.createHttpClient({
          cert: cfg.device_certificate as string,
          key: cfg.device_private_key as string,
        })
        try { probe.close() } catch { /* best effort */ }
        mtls = 'ok'
      } catch (e) {
        mtls = `createHttpClient failed: ${(e as Error).message}`
      }
    } else {
      mtls = `no cert material (cert=${!!cfg?.device_certificate} key=${!!cfg?.device_private_key})`
    }

    // TEMP DIAGNOSTIC 2: raw mTLS via Deno.connectTls (note: takes
    // certChain/privateKey, unlike createHttpClient's cert/key). If this
    // probe returns 200 while fetch() 401s, the runtime's fetch(client)
    // never presents the cert and fdmsFetch can be rebuilt on connectTls.
    let rawTls = 'skipped'
    let certFp = 'none'
    if (cfg?.device_certificate && cfg?.device_private_key) {
      try {
        const der = pemToDer(cfg.device_certificate as string)
        const dg = await crypto.subtle.digest('SHA-256', der.buffer as ArrayBuffer)
        certFp = btoa(String.fromCharCode(...new Uint8Array(dg))).slice(0, 16)
      } catch { certFp = 'hash failed' }
      try {
        const host = new URL(fdmsBaseUrl()).hostname
        const conn = await Deno.connectTls({
          hostname: host,
          port: 443,
          certChain: cfg.device_certificate as string,
          privateKey: cfg.device_private_key as string,
        })
        const reqText =
          `POST /Device/v1/${device_id}/Ping HTTP/1.1\r\n` +
          `Host: ${host}\r\n` +
          `DeviceModelName: ${(cfg.device_model_name as string) || 'tengaPOS-v2'}\r\n` +
          `DeviceModelVersion: ${(cfg.device_model_version_no as string) || '2.0.0'}\r\n` +
          `Content-Length: 0\r\nConnection: close\r\n\r\n`
        await conn.write(new TextEncoder().encode(reqText))
        const buf = new Uint8Array(4096)
        const n = await conn.read(buf)
        rawTls = n
          ? new TextDecoder().decode(buf.subarray(0, n)).split('\r\n')[0]
          : 'empty response'
        conn.close()
      } catch (e) {
        rawTls = `connectTls failed: ${(e as Error).message}`
      }
    }

    // Spec: POST /Device/v1/{deviceID}/Ping, no body.
    const res = await fdmsFetch(
      `${fdmsBaseUrl()}/Device/v1/${device_id}/Ping`,
      { method: 'POST', headers: fdmsHeaders(cfg || {}) },
      cfg ? { certificate: cfg.device_certificate, privateKey: cfg.device_private_key } as { certificate?: string | null; privateKey?: string | null } : undefined,
    )

    if (res.ok) {
      const data = await res.json().catch(() => ({}))
      return new Response(
        JSON.stringify({ success: true, status: 'reachable', ...data }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      )
    }

    return new Response(
      JSON.stringify({
        error: `${await fdmsErrorMessage(res)} [diag: base=${fdmsBaseUrl()} device=${device_id} mtls=${mtls} rawTls=${rawTls} certFp=${certFp}]`,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
