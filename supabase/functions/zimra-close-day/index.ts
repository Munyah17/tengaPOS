/**
 * ZIMRA FDMS — Close Fiscal Day. Sends the counters accumulated from the
 * receipts ZIMRA accepted, then waits for ZIMRA's (asynchronous) verdict.
 */
import {
  authorizeFiscalCaller, buildFiscalDaySignatureData, corsHeaders, errorResponse, fdmsDate, fdmsFetch,
  type FiscalCounter, FISCAL_DAY_ROLES, HttpError, json, loadFiscalConfig, requireDeviceId, round2,
  signFiscalData, sortCounters, withFiscalLock,
} from '../_shared/fdms.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const { tenant_id } = await req.json()
    if (!tenant_id) throw new HttpError(400, 'tenant_id required')
    const { admin } = await authorizeFiscalCaller(req, tenant_id, FISCAL_DAY_ROLES)

    return await withFiscalLock(admin, tenant_id, async () => {
      const cfg = await loadFiscalConfig(admin, tenant_id)
      if (cfg.fiscal_day_status !== 'open') throw new HttpError(400, 'No fiscal day is currently open.')
      const deviceId = requireDeviceId(cfg)

      const counters = sortCounters((cfg.fiscal_day_counters || []) as FiscalCounter[])
      const receiptCounter = cfg.receipt_counter || 0
      const fiscalDayDate = fdmsDate(new Date(cfg.fiscal_day_opened_at || Date.now())).slice(0, 10)
      const { hash, signature } = await signFiscalData(
        buildFiscalDaySignatureData({ deviceID: deviceId, fiscalDayNo: cfg.fiscal_day_no, fiscalDayDate, counters }),
        cfg.device_private_key,
      )

      await fdmsFetch(cfg, `/Device/v1/${deviceId}/CloseDay`, {
        body: {
          fiscalDayNo: cfg.fiscal_day_no,
          fiscalDayCounters: counters,
          fiscalDayDeviceSignature: { hash, signature },
          receiptCounter,
        },
      })

      // deno-lint-ignore no-explicit-any
      let status: any = {}
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 1500))
        status = await fdmsFetch(cfg, `/Device/v1/${deviceId}/GetStatus`, { method: 'GET' })
        if (status.fiscalDayStatus !== 'FiscalDayCloseInitiated') break
      }
      if (status.fiscalDayStatus === 'FiscalDayCloseFailed') {
        throw new HttpError(502, `ZIMRA rejected the day close (${status.fiscalDayClosingErrorCode || 'unknown reason'}). The fiscal day is still open.`)
      }
      const closed = status.fiscalDayStatus === 'FiscalDayClosed'

      const { error } = await admin.from('tenant_fiscal_configs').update({
        fiscal_day_status: closed ? 'closed' : 'closing',
        ...(closed ? { fiscal_day_opened_at: null } : {}),
        updated_at: new Date().toISOString(),
      }).eq('tenant_id', tenant_id)
      if (error) throw error

      const totalSales = round2(counters.filter((c) => c.fiscalCounterType === 'SaleByTax')
        .reduce((s, c) => s + c.fiscalCounterValue, 0))
      return json({
        success: true, fiscalDayNo: cfg.fiscal_day_no, receiptCount: receiptCounter, totalSales,
        ...(closed ? {} : { pending: true }),
      })
    })
  } catch (err) { return errorResponse(err) }
})
