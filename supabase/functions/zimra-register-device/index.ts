/**
 * ZIMRA FDMS v7.2, Register Device
 *
 * Spec: POST /Public/v1/{deviceID}/RegisterDevice
 *   Headers: DeviceModelName, DeviceModelVersion
 *   Body:    { activationKey, certificateRequest }
 *
 * certificateRequest is a PEM PKCS#10 CSR whose Subject CN must be
 *   ZIMRA-<deviceSerialNo>-<deviceID zero-padded to 10 digits>
 * e.g. ZIMRA-ZIMRAVD-4295-0000049426.
 *
 * ZIMRA returns { operationID, certificate }, the PEM cert is stored
 * server-side for mTLS on all subsequent /Device/v1 calls; the private
 * key never leaves the server and signs every receipt/day signature.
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
    const body = await req.json()
    const { tenant_id } = body
    // Copy-pasted keys often carry stray whitespace, FDMS caps the field
    // at 8 chars, so a trailing space alone is a guaranteed 400.
    const activation_key = String(body.activation_key || '').trim()

    if (!tenant_id || !activation_key) {
      return new Response(
        JSON.stringify({ error: 'tenant_id and activation_key are required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )

    // Caller must be a signed-in member of this tenant, device
    // registration writes fiscal credentials against ZIMRA.
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const { data: { user: caller } } = await supabase.auth.getUser(jwt)
    if (!caller) {
      return new Response(
        JSON.stringify({ error: 'Not authenticated' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    const { data: callerRow } = await supabase
      .from('users').select('tenant_id, is_active').eq('id', caller.id).maybeSingle()
    if (!callerRow?.is_active || callerRow.tenant_id !== tenant_id) {
      return new Response(
        JSON.stringify({ error: 'Not authorized for this tenant' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 1. Get tenant fiscal config, device ID + serial must be saved first
    const { data: cfg, error: cfgErr } = await supabase
      .from('tenant_fiscal_configs')
      .select('*')
      .eq('tenant_id', tenant_id)
      .maybeSingle()

    if (cfgErr) throw cfgErr
    if (!cfg) {
      return new Response(
        JSON.stringify({ error: 'Fiscal configuration not found. Save the device details first.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (cfg.is_registered && cfg.device_certificate) {
      return new Response(
        JSON.stringify({
          warning: 'Device already registered. Use test connection to verify status.',
          device_id: cfg.device_id,
          is_registered: true
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (!cfg.device_id) {
      return new Response(
        JSON.stringify({ error: 'Device ID not configured. Save the ZIMRA device details first.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    if (!cfg.device_serial_no) {
      return new Response(
        JSON.stringify({ error: 'Device serial number not configured, it is required for the CSR subject.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 2. Fresh ECDSA P-256 keypair + PKCS#10 CSR (CN per FDMS spec). A new pair
    //    is generated on each registration attempt, keys are only ever
    //    persisted together with the certificate ZIMRA returns.
    const deviceId = String(cfg.device_id).trim()
    const serialNo = String(cfg.device_serial_no).trim()
    const cn = `ZIMRA-${serialNo}-${deviceId.padStart(10, '0')}`

    let privateKeyPem: string, csrPem: string
    try {
      ({ privateKeyPem, csrPem } = await generateDeviceCsr(cn))
    } catch (e: unknown) {
      return new Response(
        JSON.stringify({ error: `Could not generate device keypair/CSR: ${(e as Error).message}` }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 3. Register with ZIMRA
    const zimraUrl = `${fdmsBaseUrl(cfg?.fdms_environment)}/Public/v1/${deviceId}/RegisterDevice`

    let zimraSuccess = false
    let zimraError: string | null = null
    let deviceCertificate: string | null = null

    try {
      const res = await fdmsFetch(zimraUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...fdmsHeaders(cfg),
        },
        body: JSON.stringify({
          activationKey: activation_key,
          certificateRequest: csrPem,
        }),
      })

      if (res.ok) {
        const responseData = await res.json() as Record<string, unknown>
        zimraSuccess = true
        deviceCertificate = (responseData.certificate || responseData.deviceCertificate) as string
      } else {
        zimraError = await fdmsErrorMessage(res)
      }
    } catch (e: unknown) {
      zimraError = `Network error reaching ZIMRA: ${(e as Error).message}`
    }

    if (!zimraSuccess) {
      return new Response(
        JSON.stringify({
          error: zimraError || 'Device registration failed',
          suggestion: 'Check activation key, device ID and serial number, then try again. Activation keys expire, re-order on the ZIMRA portal if it has lapsed.',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 4. Store private key + ZIMRA-issued certificate, mark as registered
    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        is_registered: true,
        activation_key: activation_key,
        device_private_key: privateKeyPem,
        device_certificate: deviceCertificate || cfg.device_certificate || null,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)

    if (updateErr) throw updateErr

    return new Response(
      JSON.stringify({
        success: true,
        message: 'Device registered successfully with ZIMRA',
        device_id: cfg.device_id,
        is_registered: true,
        next_step: 'Fetch device config (getConfig), then open a fiscal day to start processing sales',
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (err: unknown) {
    return new Response(
      JSON.stringify({
        error: (err as Error).message,
        type: 'server_error'
      }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
