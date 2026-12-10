/**
 * ZIMRA FDMS — Open Fiscal Day. The day is only marked open here once ZIMRA
 * has accepted it.
 */
import {
  authorizeFiscalCaller, corsHeaders, errorResponse, fdmsDate, fdmsFetch, FISCAL_DAY_ROLES, HttpError, json,
  loadFiscalConfig, requireDeviceId, syncDeviceConfig, withFiscalLock,
} from '../_shared/fdms.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const { tenant_id } = await req.json()
    if (!tenant_id) throw new HttpError(400, 'tenant_id required')
    const { admin } = await authorizeFiscalCaller(req, tenant_id, FISCAL_DAY_ROLES)

    return await withFiscalLock(admin, tenant_id, async () => {
      let cfg = await loadFiscalConfig(admin, tenant_id)
      if (!cfg.is_enabled) throw new HttpError(400, 'Fiscalisation is not enabled for this account.')
      const deviceId = requireDeviceId(cfg)
      cfg = await syncDeviceConfig(admin, cfg)

      // deno-lint-ignore no-explicit-any
      const status = await fdmsFetch<any>(cfg, `/Device/v1/${deviceId}/GetStatus`, { method: 'GET' })
      if (status.fiscalDayStatus === 'FiscalDayOpened' || status.fiscalDayStatus === 'FiscalDayCloseFailed') {
        await admin.from('tenant_fiscal_configs').update({
          fiscal_day_status: 'open', fiscal_day_no: status.lastFiscalDayNo,
          fiscal_day_opened_at: cfg.fiscal_day_opened_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }).eq('tenant_id', tenant_id)
        return json({ success: true, alreadyOpen: true, fiscalDayNo: status.lastFiscalDayNo })
      }
      if (status.fiscalDayStatus === 'FiscalDayCloseInitiated') {
        throw new HttpError(409, 'ZIMRA is still closing the previous fiscal day — try again shortly.')
      }

      const openedAt = new Date()
      const res = await fdmsFetch<{ fiscalDayNo: number }>(cfg, `/Device/v1/${deviceId}/OpenDay`, {
        body: { fiscalDayNo: (status.lastFiscalDayNo || 0) + 1, fiscalDayOpened: fdmsDate(openedAt) },
      })

      const { error } = await admin.from('tenant_fiscal_configs').update({
        fiscal_day_status: 'open',
        fiscal_day_no: res.fiscalDayNo,
        fiscal_day_opened_at: openedAt.toISOString(),
        receipt_counter: 0,
        fiscal_day_counters: [],
        last_receipt_hash: null,
        last_receipt_global_no: status.lastReceiptGlobalNo ?? cfg.last_receipt_global_no ?? 0,
        updated_at: openedAt.toISOString(),
      }).eq('tenant_id', tenant_id)
      if (error) throw error

      return json({ success: true, fiscalDayNo: res.fiscalDayNo })
    })
  } catch (err) { return errorResponse(err) }
})
