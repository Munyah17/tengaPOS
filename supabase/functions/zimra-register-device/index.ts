/**
 * ZIMRA FDMS v7.2 — Register New Device
 *
 * Workflow:
 * 1. User has activation key from ZIMRA
 * 2. Sends activation key to this function
 * 3. Function calls ZIMRA to register device
 * 4. ZIMRA returns device certificate
 * 5. Certificate stored in DB for future mTLS
 * 6. Device marked as registered and ready to use
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

/** Generate the device's RSA-2048 keypair and return a PKCS#8 PEM of the
 *  private key for storage. The private key never leaves the server. */
async function generateDeviceKeyPem(): Promise<string> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
  let b64 = ''
  for (let i = 0; i < pkcs8.length; i++) b64 += String.fromCharCode(pkcs8[i])
  const b64full = btoa(b64)
  const lines = b64full.match(/.{1,64}/g) || []
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { tenant_id, activation_key, tin, vat_number } = await req.json()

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

    // Caller must be a signed-in member of this tenant — device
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

    // 1. Get tenant fiscal config
    const { data: cfg, error: cfgErr } = await supabase
      .from('tenant_fiscal_configs')
      .select('*')
      .eq('tenant_id', tenant_id)
      .maybeSingle()

    if (cfgErr) throw cfgErr
    if (!cfg) {
      return new Response(
        JSON.stringify({ error: 'Fiscal configuration not found. Set up ZIMRA config first.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (cfg.is_registered) {
      return new Response(
        JSON.stringify({
          warning: 'Device already registered. Use test connection to verify status.',
          device_id: cfg.device_id,
          is_registered: true
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 2. Ensure the device has a signing keypair — generated once, kept in DB.
    //    Production receipts are signed with this private key; ZIMRA verifies
    //    against the certificate they issue at registration.
    let privateKeyPem = cfg.device_private_key as string | null
    if (!privateKeyPem) {
      try {
        privateKeyPem = await generateDeviceKeyPem()
      } catch (e: unknown) {
        return new Response(
          JSON.stringify({ error: `Could not generate device keypair: ${(e as Error).message}` }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }
    }

    // 3. Call ZIMRA device registration endpoint
    const baseUrl = Deno.env.get('ZIMRA_BASE_URL') || 'https://fdms.zimra.co.zw'

    // ZIMRA register endpoint requires:
    // - POST /Device/v1/register
    // - Body: { activationKey, tin, vatNumber }
    // - Headers: DeviceID (if known), DeviceModelName, DeviceModelVersion

    let zimraSuccess = false
    let zimraError: string | null = null
    let deviceCertificate: string | null = null
    let registeredDeviceId: string | null = null

    try {
      const res = await fetch(`${baseUrl}/Device/v1/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'DeviceModelName': cfg.device_model_name || 'tengaPOS-v2',
          'DeviceModelVersion': cfg.device_model_version_no || '2.0.0',
        },
        body: JSON.stringify({
          activationKey: activation_key,
          tin: tin || cfg.tin,
          vatNumber: vat_number || cfg.vat_number,
        }),
      })

      if (res.ok) {
        const responseData = await res.json() as Record<string, unknown>
        zimraSuccess = true
        // ZIMRA typically returns device cert and device ID
        deviceCertificate = (responseData.deviceCertificate || responseData.certificate) as string
        registeredDeviceId = cfg.device_id // Device ID was already assigned, now registered
      } else {
        const text = await res.text()
        zimraError = `ZIMRA returned ${res.status}: ${text}`
      }
    } catch (e: unknown) {
      zimraError = `Network error reaching ZIMRA: ${(e as Error).message}`
    }

    if (!zimraSuccess) {
      return new Response(
        JSON.stringify({
          error: zimraError || 'Device registration failed',
          suggestion: 'Check activation key and try again. Contact ZIMRA support if issue persists.',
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
        tin: tin || cfg.tin,
        vat_number: vat_number || cfg.vat_number,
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
        device_id: registeredDeviceId,
        is_registered: true,
        next_step: 'Open a fiscal day to start processing sales',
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
