import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { fdmsBaseUrl, fdmsHeaders, fdmsFetch, fdmsErrorMessage } from '../_shared/fdms.ts'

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

    // Spec: POST /Device/v1/{deviceID}/Ping, no body.
    const res = await fdmsFetch(
      `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${device_id}/Ping`,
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
      JSON.stringify({ error: await fdmsErrorMessage(res) }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
