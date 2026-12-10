/**
 * ZIMRA FDMS v7.2 — Get Status
 *
 * Spec: GET /Device/v1/{deviceID}/GetStatus (mTLS).
 *
 * Returns the server's fiscal day state (FiscalDayOpened / FiscalDayClosed /
 * FiscalDayCloseFailed / FiscalDayCloseInProgress). closeDay is processed
 * asynchronously on FDMS — clients poll this until the day reports closed.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { fdmsBaseUrl, fdmsHeaders, fdmsFetch } from '../_shared/fdms.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { tenant_id } = await req.json()
    if (!tenant_id) {
      return new Response(JSON.stringify({ error: 'tenant_id required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const { data: { user: caller } } = await supabase.auth.getUser(jwt)
    if (!caller) {
      return new Response(JSON.stringify({ error: 'Not authenticated' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    const { data: callerRow } = await supabase
      .from('users').select('tenant_id, is_active').eq('id', caller.id).maybeSingle()
    if (!callerRow?.is_active || callerRow.tenant_id !== tenant_id) {
      return new Response(JSON.stringify({ error: 'Not authorized for this tenant' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const { data: cfg, error: cfgErr } = await supabase
      .from('tenant_fiscal_configs')
      .select('*')
      .eq('tenant_id', tenant_id)
      .maybeSingle()
    if (cfgErr) throw cfgErr
    if (!cfg?.device_id) {
      return new Response(JSON.stringify({ error: 'Fiscal device not configured.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const res = await fdmsFetch(
      `${fdmsBaseUrl()}/Device/v1/${cfg.device_id}/GetStatus`,
      { method: 'GET', headers: fdmsHeaders(cfg) },
      { certificate: cfg.device_certificate, privateKey: cfg.device_private_key },
    )

    if (!res.ok) {
      const text = await res.text()
      return new Response(JSON.stringify({ error: `ZIMRA returned ${res.status}: ${text}` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const data = await res.json() as Record<string, unknown>
    return new Response(JSON.stringify({ success: true, ...data }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
