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

/** Picks the ZIMRA tax from the device's applicable taxes: `null` = exempt,
 *  0 = zero-rated (falling back to exempt), otherwise the matching percent. */
function pickTax(taxes: Tax[], rate: number | null): Tax {
  const exempt = taxes.find((t) => t.taxPercent == null)
  const hit = rate == null ? exempt
    : taxes.find((t) => t.taxPercent != null && Math.abs(Number(t.taxPercent) - rate) < 0.001) || (rate === 0 ? exempt : undefined)
  if (!hit) {
    const allowed = taxes.map((t) => (t.taxPercent == null ? 'exempt' : `${t.taxPercent}%`)).join(', ') || 'none loaded'
    throw new HttpError(400, `VAT rate ${rate == null ? 'exempt' : `${rate}%`} is not one of the tax rates ZIMRA allows for this device (${allowed}). Fix the VAT rate in Settings.`)
  }
  return hit
}

const taxFields = (t: Tax) => ({ taxID: t.taxID, ...(t.taxPercent == null ? {} : { taxPercent: Number(t.taxPercent) }) })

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
      const taxes = (cfg.applicable_taxes || []) as Tax[]
      // Zero-rated and exempt items keep their own tax even when VAT is on.
      // deno-lint-ignore no-explicit-any
      const taxFor = (it: any) => pickTax(taxes,
        it.vatTreatment === 'exempt' ? null : it.vatTreatment === 'zero_rated' ? 0 : rate)

      // Shelf prices are VAT-inclusive, so line totals already contain VAT.
      const groups = new Map<number, { tax: Tax; amount: number }>()
      // deno-lint-ignore no-explicit-any
      const lines: any[] = (input.items || []).map((it: any) => {
        const tax = taxFor(it)
        const lineTotal = round2(Number(it.price) * Number(it.quantity))
        const g = groups.get(tax.taxID) || { tax, amount: 0 }
        g.amount = round2(g.amount + lineTotal)
        groups.set(tax.taxID, g)
        return {
          receiptLineType: 'Sale',
          receiptLineName: String(it.name || 'Item').slice(0, 200),
          ...(it.hsCode ? { receiptLineHSCode: String(it.hsCode) } : {}),
          receiptLinePrice: round2(it.price),
          receiptLineQuantity: Number(it.quantity),
          receiptLineTotal: lineTotal,
          ...taxFields(tax),
        }
      })
      if (!lines.length) throw new HttpError(400, 'receipt.items is empty')

      // Discounts (or other adjustments) are spread over the tax groups by
      // their share of the sale, the last group taking the rounding remainder.
      const lineSum = round2(lines.reduce((s, l) => s + l.receiptLineTotal, 0))
      const diff = round2(total - lineSum)
      if (Math.abs(diff) >= 0.01) {
        // Fixed order, so the same cart always reports the same VAT.
        const list = [...groups.values()].sort((a, b) => a.tax.taxID - b.tax.taxID)
        let left = diff
        list.forEach((g, i) => {
          const part = i === list.length - 1 ? round2(left) : round2(lineSum ? diff * g.amount / lineSum : 0)
          left = round2(left - part)
          if (!part) return
          g.amount = round2(g.amount + part)
          lines.push({
            receiptLineType: part < 0 ? 'Discount' : 'Sale',
            receiptLineName: part < 0 ? 'Discount' : 'Other charges',
            receiptLineQuantity: 1, receiptLinePrice: part, receiptLineTotal: part, ...taxFields(g.tax),
          })
        })
      }
      lines.forEach((l, i) => { l.receiptLineNo = i + 1 })

      const receiptTaxes = [...groups.values()].filter((g) => g.amount !== 0).map((g) => {
        const pct = Number(g.tax.taxPercent || 0)
        return { ...taxFields(g.tax), taxAmount: round2(g.amount * pct / (100 + pct)), salesAmountWithTax: g.amount }
      })
      const moneyType = MONEY_TYPE_MAP[String(input.paymentMethod || '').toLowerCase()] || 'Other'

      const receiptGlobalNo = (cfg.last_receipt_global_no || 0) + 1
      const receiptCounter = (cfg.receipt_counter || 0) + 1
      // FDMS rejects a receipt dated in the same second as the previous one
      // (RCPT030, which also blocks closing the day), so wait out the second.
      const lastSecond = Math.floor((Date.parse(cfg.updated_at || '') || 0) / 1000)
      const wait = (lastSecond + 1) * 1000 - Date.now()
      if (wait > 0 && wait <= 2000) await new Promise((r) => setTimeout(r, wait))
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
        receiptLinesTaxInclusive: true,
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
      for (const t of receiptTaxes) {
        const byTax = { fiscalCounterCurrency: currency, fiscalCounterTaxID: t.taxID, ...('taxPercent' in t ? { fiscalCounterTaxPercent: t.taxPercent } : {}) }
        counters = addCounter(counters, { fiscalCounterType: 'SaleByTax', ...byTax, fiscalCounterValue: t.salesAmountWithTax })
        if (t.taxAmount) counters = addCounter(counters, { fiscalCounterType: 'SaleTaxByTax', ...byTax, fiscalCounterValue: t.taxAmount })
      }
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
