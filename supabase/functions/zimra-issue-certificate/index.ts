/**
 * ZIMRA FDMS v7.2, Issue Certificate (renewal)
 *
 * Spec: POST /Device/v1/{deviceID}/IssueCertificate (mTLS)
 *   Body: { certificateRequest }
 *
 * Renews the device certificate before expiry, ZIMRA recommends renewing
 * about a month out. A fresh keypair + CSR is generated (same CN rules as
 * registerDevice) and the returned cert replaces the stored one.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { generateDeviceCsr, fdmsBaseUrl, fdmsHeaders, fdmsFetch, fdmsErrorMessage } from '../_shared/fdms.ts'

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
    if (!cfg?.is_registered) {
      return new Response(JSON.stringify({ error: 'Device not registered with ZIMRA.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const deviceId = String(cfg.device_id)
    const cn = `ZIMRA-${cfg.device_serial_no}-${deviceId.padStart(10, '0')}`
    const { privateKeyPem, csrPem } = await generateDeviceCsr(cn)

    let zimraError: string | null = null
    let certificate: string | null = null

    try {
      const res = await fdmsFetch(
        `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${deviceId}/IssueCertificate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...fdmsHeaders(cfg) },
          body: JSON.stringify({ certificateRequest: csrPem }),
        },
        { certificate: cfg.device_certificate, privateKey: cfg.device_private_key },
      )
      if (res.ok) {
        const data = await res.json() as Record<string, unknown>
        certificate = (data.certificate || data.deviceCertificate) as string
      } else {
        zimraError = await fdmsErrorMessage(res)
      }
    } catch (e: unknown) {
      zimraError = `Network error reaching ZIMRA: ${(e as Error).message}`
    }

    if (!certificate) {
      return new Response(JSON.stringify({ error: zimraError || 'Certificate renewal failed' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        device_private_key: privateKeyPem,
        device_certificate: certificate,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)
    if (updateErr) throw updateErr

    return new Response(JSON.stringify({ success: true, message: 'Device certificate renewed' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
