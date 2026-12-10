/**
 * ZIMRA FDMS v7.2 — Verify Taxpayer Information
 *
 * Spec: POST /Public/v1/{deviceID}/VerifyTaxpayerInformation
 *   Body: { activationKey, deviceSerialNo }
 *
 * Public pre-registration check — returns the taxpayer/branch record the
 * device will be linked to, so the operator can confirm it before burning
 * the (time-limited) activation key. The key is NOT consumed by this call.
 * Retrieved values are written back to the tenant's fiscal config.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { fdmsBaseUrl, fdmsHeaders } from '../_shared/fdms.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

interface FdmsAddress { province?: string; city?: string; street?: string; houseNo?: string; district?: string }
interface FdmsContacts { phoneNo?: string; email?: string }

function fmtAddress(a?: FdmsAddress | null): string | null {
  if (!a) return null
  const parts = [a.houseNo, a.street, a.district, a.city, a.province].filter(Boolean)
  return parts.length ? parts.join(', ') : null
}

function fmtContacts(c?: FdmsContacts | null): string | null {
  if (!c) return null
  const parts = [c.phoneNo, c.email].filter(Boolean)
  return parts.length ? parts.join(', ') : null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { tenant_id, activation_key, device_serial_no } = await req.json()

    if (!tenant_id || !activation_key || !device_serial_no) {
      return new Response(
        JSON.stringify({ error: 'tenant_id, activation_key and device_serial_no are required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      )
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
      return new Response(JSON.stringify({ error: 'Device ID not configured. Save the device details first.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const res = await fetch(
      `${fdmsBaseUrl()}/Public/v1/${cfg.device_id}/VerifyTaxpayerInformation`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...fdmsHeaders(cfg) },
        body: JSON.stringify({ activationKey: activation_key, deviceSerialNo: device_serial_no }),
      },
    )

    if (!res.ok) {
      const text = await res.text()
      return new Response(JSON.stringify({ error: `ZIMRA returned ${res.status}: ${text}` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const data = await res.json() as Record<string, unknown>

    // Persist the authoritative taxpayer/branch details FDMS has on record
    await supabase
      .from('tenant_fiscal_configs')
      .update({
        tin:             (data.taxPayerTIN as string) || cfg.tin,
        vat_number:      (data.vatNumber as string)   || cfg.vat_number,
        branch_name:     (data.deviceBranchName as string) || cfg.branch_name,
        branch_address:  fmtAddress(data.deviceBranchAddress as FdmsAddress) || cfg.branch_address,
        branch_contacts: fmtContacts(data.deviceBranchContacts as FdmsContacts) || cfg.branch_contacts,
        updated_at:      new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)

    return new Response(JSON.stringify({ success: true, ...data }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
