import { buildDevice, authorizeFiscalCall } from '../_shared/fdms-device.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

interface FdmsAddress { province?: string; city?: string; street?: string; houseNo?: string; district?: string }
interface FdmsContacts { phoneNo?: string; email?: string }
const fmtAddress = (a?: FdmsAddress | null) => {
  if (!a) return null
  const parts = [a.houseNo, a.street, a.district, a.city, a.province].filter(Boolean)
  return parts.length ? parts.join(', ') : null
}
const fmtContacts = (c?: FdmsContacts | null) => {
  if (!c) return null
  const parts = [c.phoneNo, c.email].filter(Boolean)
  return parts.length ? parts.join(' / ') : null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const auth = await authorizeFiscalCall(req, json)
    if (auth instanceof Response) return auth
    const { supabase, cfg } = auth
    const { device } = await buildDevice(supabase, cfg)
    const data = await device.getConfig()

    // Same persistence contract as the legacy function — these columns feed
    // receipt QR links, the cert-renewal reminder and the tax picker.
    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        tin:                    data.taxPayerTIN || cfg.tin,
        vat_number:             data.vatNumber   || cfg.vat_number,
        branch_name:            data.deviceBranchName || cfg.branch_name,
        branch_address:         fmtAddress(data.deviceBranchAddress as FdmsAddress) || cfg.branch_address,
        branch_contacts:        fmtContacts(data.deviceBranchContacts as FdmsContacts) || cfg.branch_contacts,
        qr_url:                 data.qrUrl || cfg.qr_url,
        certificate_valid_till: data.certificateValidTill || cfg.certificate_valid_till,
        applicable_taxes:       data.applicableTaxes ?? cfg.applicable_taxes ?? null,
        device_operating_mode:  data.deviceOperatingMode || cfg.device_operating_mode,
        taxpayer_day_max_hrs:            data.taxPayerDayMaxHrs ?? cfg.taxpayer_day_max_hrs,
        taxpayer_day_end_notification_hrs: data.taxpayerDayEndNotificationHrs ?? cfg.taxpayer_day_end_notification_hrs,
        updated_at:             new Date().toISOString(),
      })
      .eq('tenant_id', cfg.tenant_id)
    if (updateErr) throw updateErr

    return json({ success: true, ...data })
  } catch (err) {
    return json({ error: (err as Error).message }, 500)
  }
})
