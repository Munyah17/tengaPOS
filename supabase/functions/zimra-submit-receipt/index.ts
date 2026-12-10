/**
 * ZIMRA FDMS — Submit Receipt. Receipt numbers, the hash chain and the day
 * counters only advance when ZIMRA accepts the receipt.
 */
import {
  addCounter, authorizeFiscalCaller, buildReceiptQrUrl, buildReceiptSignatureData, corsHeaders, errorResponse,
  FdmsError, fdmsDate, fdmsFetch, type FiscalCounter, HttpError, json, loadFiscalConfig, requireDeviceId, round2,
  signFiscalData, verificationCode, withFiscalLock,
} from '../_shared/fdms.ts'

const MONEY_TYPE_MAP: Record<string, string> = {
  cash: 'Cash', ecocash: 'MobileWallet', innbucks: 'MobileWallet', omari: 'MobileWallet', onemoney: 'MobileWallet',
  paynow: 'MobileWallet', zipit: 'BankTransfer', bank_transfer: 'BankTransfer', visa: 'Card', mastercard: 'Card',
  pos_terminal: 'Card', card: 'Card', credit: 'Credit',
}

interface Tax { taxID: number; taxPercent?: number | null; taxName?: string }

/** Picks the ZIMRA tax ID for the tenant's VAT rate from the device's
 *  applicable taxes (0% → zero-rated, falling back to exempt). */
function pickTax(taxes: Tax[], rate: number): Tax {
  const hit = taxes.find((t) => t.taxPercent != null && Math.abs(Number(t.taxPercent) - rate) < 0.001) ||
    (rate === 0 ? taxes.find((t) => t.taxPercent == null) : undefined)
  if (!hit) {
    const allowed = taxes.map((t) => (t.taxPercent == null ? 'exempt' : `${t.taxPercent}%`)).join(', ') || 'none loaded'
    throw new HttpError(400, `VAT rate ${rate}% is not one of the tax rates ZIMRA allows for this device (${allowed}). Fix the VAT rate in Settings.`)
  }
  return hit
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const { tenant_id, receipt: input } = await req.json()
    if (!tenant_id || !input) throw new HttpError(400, 'tenant_id and receipt are required')
    const { admin } = await authorizeFiscalCaller(req, tenant_id)
    const invoiceNo = String(input.receiptNumber || '').trim()
    if (!invoiceNo) throw new HttpError(400, 'receipt.receiptNumber is required')

    return await withFiscalLock(admin, tenant_id, async () => {
      const cfg = await loadFiscalConfig(admin, tenant_id)
      if (!cfg.is_enabled) throw new HttpError(400, 'Fiscalisation is not enabled for this account.')
      if (cfg.fiscal_day_status !== 'open') throw new HttpError(400, 'Fiscal day is not open. Open a fiscal day before processing sales.')
      const deviceId = requireDeviceId(cfg)

      const { data: done } = await admin.from('fiscal_receipts')
        .select('receipt_global_no, qr_url, verification_code, device_hash')
        .eq('tenant_id', tenant_id).eq('invoice_no', invoiceNo).eq('status', 'submitted').maybeSingle()
      if (done) {
        return json({ success: true, duplicate: true, receiptGlobalNo: done.receipt_global_no, receiptQrUrl: done.qr_url, verificationCode: done.verification_code, fdmsHash: done.device_hash })
      }

      const currency = String(input.currency || 'USD').toUpperCase()
      const total = round2(input.total)
      const rate = Number(input.vatRate ?? 0)
      const tax = pickTax((cfg.applicable_taxes || []) as Tax[], rate)
      const taxFields = { taxID: tax.taxID, ...(tax.taxPercent == null ? {} : { taxPercent: Number(tax.taxPercent) }) }

      // deno-lint-ignore no-explicit-any
      const lines: any[] = (input.items || []).map((it: any) => ({
        receiptLineType: 'Sale',
        receiptLineName: String(it.name || 'Item').slice(0, 200),
        ...(it.hsCode ? { receiptLineHSCode: String(it.hsCode) } : {}),
        receiptLinePrice: round2(it.price),
        receiptLineQuantity: Number(it.quantity),
        receiptLineTotal: round2(Number(it.price) * Number(it.quantity)),
        ...taxFields,
      }))
      const lineSum = round2(lines.reduce((s, l) => s + l.receiptLineTotal, 0))
      const inputTax = round2(input.tax || 0)
      // Shelf prices are VAT-inclusive; only when VAT was added on top of the
      // line totals are the lines reported as tax-exclusive.
      const taxExclusive = inputTax > 0 && Math.abs(lineSum + inputTax - total) < 0.011
      const diff = round2(total - lineSum - (taxExclusive ? inputTax : 0))
      if (Math.abs(diff) >= 0.01) {
        lines.push({
          receiptLineType: diff < 0 ? 'Discount' : 'Sale',
          receiptLineName: diff < 0 ? 'Discount' : 'Other charges',
          receiptLineQuantity: 1, receiptLinePrice: diff, receiptLineTotal: diff, ...taxFields,
        })
      }
      lines.forEach((l, i) => { l.receiptLineNo = i + 1 })

      const pct = Number(tax.taxPercent || 0)
      const taxAmount = taxExclusive ? round2(total - lineSum - diff) : round2(total * pct / (100 + pct))
      const receiptTaxes = [{ ...taxFields, taxAmount, salesAmountWithTax: total }]
      const moneyType = MONEY_TYPE_MAP[String(input.paymentMethod || '').toLowerCase()] || 'Other'

      const receiptGlobalNo = (cfg.last_receipt_global_no || 0) + 1
      const receiptCounter = (cfg.receipt_counter || 0) + 1
      const receiptDate = fdmsDate(new Date())
      const { hash, signature } = await signFiscalData(buildReceiptSignatureData({
        deviceID: deviceId, receiptType: 'FiscalInvoice', receiptCurrency: currency, receiptGlobalNo,
        receiptDate, receiptTotal: total, receiptTaxes, previousReceiptHash: receiptCounter === 1 ? null : cfg.last_receipt_hash,
      }), cfg.device_private_key)

      const receipt = {
        receiptType: 'FiscalInvoice',
        receiptCurrency: currency,
        receiptCounter,
        receiptGlobalNo,
        invoiceNo,
        receiptDate,
        receiptLinesTaxInclusive: !taxExclusive,
        receiptLines: lines,
        receiptTaxes,
        receiptPayments: [{ moneyTypeCode: moneyType, paymentAmount: total }],
        receiptTotal: total,
        receiptPrintForm: 'Receipt48',
        receiptDeviceSignature: { hash, signature },
      }

      const record = {
        tenant_id, invoice_no: invoiceNo, fiscal_day_no: cfg.fiscal_day_no, receipt_counter: receiptCounter,
        receipt_global_no: receiptGlobalNo, receipt_total: total, currency, device_hash: hash,
      }
      // deno-lint-ignore no-explicit-any
      let res: any
      try {
        res = await fdmsFetch(cfg, `/Device/v1/${deviceId}/SubmitReceipt`, { body: { receipt } })
      } catch (e) {
        if (e instanceof FdmsError) {
          await admin.from('fiscal_receipts').upsert(
            { ...record, status: 'failed', error: e.message }, { onConflict: 'tenant_id,invoice_no' })
        }
        throw e
      }

      const qrUrl = buildReceiptQrUrl({ qrUrl: cfg.qr_url, deviceID: deviceId, receiptDate, receiptGlobalNo, signature })
      const code = verificationCode(signature)

      let counters = (cfg.fiscal_day_counters || []) as FiscalCounter[]
      const byTax = { fiscalCounterCurrency: currency, fiscalCounterTaxID: tax.taxID, ...(tax.taxPercent == null ? {} : { fiscalCounterTaxPercent: Number(tax.taxPercent) }) }
      counters = addCounter(counters, { fiscalCounterType: 'SaleByTax', ...byTax, fiscalCounterValue: total })
      if (taxAmount) counters = addCounter(counters, { fiscalCounterType: 'SaleTaxByTax', ...byTax, fiscalCounterValue: taxAmount })
      counters = addCounter(counters, { fiscalCounterType: 'BalanceByMoneyType', fiscalCounterCurrency: currency, fiscalCounterMoneyType: moneyType, fiscalCounterValue: total })

      const { error } = await admin.from('tenant_fiscal_configs').update({
        last_receipt_global_no: receiptGlobalNo, receipt_counter: receiptCounter, last_receipt_hash: hash,
        fiscal_day_counters: counters, updated_at: new Date().toISOString(),
      }).eq('tenant_id', tenant_id)
      if (error) throw error

      await admin.from('fiscal_receipts').upsert({
        ...record, status: 'submitted', error: null, fdms_receipt_id: res.receiptID ?? null,
        qr_url: qrUrl, verification_code: code, validation_errors: res.validationErrors || [],
      }, { onConflict: 'tenant_id,invoice_no' })

      return json({
        success: true, receiptGlobalNo, receiptID: res.receiptID, receiptQrUrl: qrUrl, verificationCode: code,
        fdmsHash: hash, validationErrors: res.validationErrors || [],
      })
    })
  } catch (err) { return errorResponse(err) }
})
