/**
 * ZIMRA FDMS v7.2, Get Config
 *
 * Spec: GET /Device/v1/{deviceID}/GetConfig (mTLS, requires the issued
 * device certificate; call after RegisterDevice).
 *
 * Retrieves the taxpayer/device configuration FDMS holds: applicable tax
 * rates, qrUrl (needed to build receipt QR codes), certificate validity,
 * operating mode. Retrieved values are written back to the tenant's
 * fiscal config.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { fdmsBaseUrl, fdmsHeaders, fdmsFetch, fdmsErrorMessage } from '../_shared/fdms.ts'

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
    if (!cfg.is_registered) {
      return new Response(JSON.stringify({ error: 'Device not registered with ZIMRA. Register the device first.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const res = await fdmsFetch(
      `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${cfg.device_id}/GetConfig`,
      { method: 'GET', headers: fdmsHeaders(cfg) },
      { certificate: cfg.device_certificate, privateKey: cfg.device_private_key },
    )

    if (!res.ok) {
      return new Response(JSON.stringify({ error: await fdmsErrorMessage(res) }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const data = await res.json() as Record<string, unknown>

    // Persist the values other flows depend on (qrUrl → receipt QR links,
    // certificateValidTill → renewal reminder, taxes → future rate lookup)
    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        tin:                    (data.taxPayerTIN as string) || cfg.tin,
        vat_number:             (data.vatNumber as string)   || cfg.vat_number,
        branch_name:            (data.deviceBranchName as string) || cfg.branch_name,
        branch_address:         fmtAddress(data.deviceBranchAddress as FdmsAddress) || cfg.branch_address,
        branch_contacts:        fmtContacts(data.deviceBranchContacts as FdmsContacts) || cfg.branch_contacts,
        qr_url:                 (data.qrUrl as string) || cfg.qr_url,
        certificate_valid_till: (data.certificateValidTill as string) || cfg.certificate_valid_till,
        applicable_taxes:       data.applicableTaxes ?? cfg.applicable_taxes ?? null,
        device_operating_mode:  (data.deviceOperatingMode as string) || cfg.device_operating_mode,
        taxpayer_day_max_hrs:            (data.taxPayerDayMaxHrs as number) ?? cfg.taxpayer_day_max_hrs,
        taxpayer_day_end_notification_hrs: (data.taxpayerDayEndNotificationHrs as number) ?? cfg.taxpayer_day_end_notification_hrs,
        updated_at:             new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)
    if (updateErr) throw updateErr

    return new Response(JSON.stringify({ success: true, ...data }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
