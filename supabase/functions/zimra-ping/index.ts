/**
 * ZIMRA FDMS — Test connection. Pings FDMS with the device certificate and
 * syncs the fiscal day status ZIMRA holds for the device.
 */
import {
  authorizeFiscalCaller, corsHeaders, errorResponse, fdmsFetch, HttpError, json, loadFiscalConfig, requireDeviceId,
} from '../_shared/fdms.ts'

const localDayStatus = (s?: string) =>
  s === 'FiscalDayOpened' || s === 'FiscalDayCloseFailed' ? 'open' : s === 'FiscalDayCloseInitiated' ? 'closing' : 'closed'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const { tenant_id } = await req.json()
    if (!tenant_id) throw new HttpError(400, 'tenant_id required')
    const { admin } = await authorizeFiscalCaller(req, tenant_id)
    const cfg = await loadFiscalConfig(admin, tenant_id)
    const deviceId = requireDeviceId(cfg)

    const ping = await fdmsFetch<{ reportingFrequency?: number }>(cfg, `/Device/v1/${deviceId}/Ping`, { body: {} })
    // deno-lint-ignore no-explicit-any
    const status = await fdmsFetch<any>(cfg, `/Device/v1/${deviceId}/GetStatus`, { method: 'GET' })

    const fiscalDayStatus = localDayStatus(status.fiscalDayStatus)
    await admin.from('tenant_fiscal_configs').update({
      fiscal_day_status: fiscalDayStatus,
      ...(status.lastFiscalDayNo ? { fiscal_day_no: status.lastFiscalDayNo } : {}),
      updated_at: new Date().toISOString(),
    }).eq('tenant_id', tenant_id)

    return json({
      success: true,
      reportingFrequency: ping.reportingFrequency,
      fiscalDayStatus,
      zimraFiscalDayStatus: status.fiscalDayStatus,
      lastFiscalDayNo: status.lastFiscalDayNo ?? null,
      lastReceiptGlobalNo: status.lastReceiptGlobalNo ?? null,
      environment: cfg.fdms_environment || 'production',
    })
  } catch (err) { return errorResponse(err) }
})
