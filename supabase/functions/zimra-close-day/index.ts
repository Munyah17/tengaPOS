/**
 * ZIMRA FDMS v7.2, Close Fiscal Day
 *
 * Spec: POST /Device/v1/{deviceID}/CloseDay
 *   Body: { fiscalDayNo, fiscalDayCounters[], fiscalDayDeviceSignature,
 *           receiptCounter, fiscalDayClosed }
 *
 * fiscalDayCounters are built per spec: for each (currency, taxID) a
 * SaleByTax counter (gross incl. tax) and a SaleTaxByTax counter (the tax
 * portion), plus one BalanceByMoneyType counter per payment method.
 * Zero-value counters are excluded. fiscalDayDeviceSignature follows
 * spec §13.3.1 (deviceID + fiscalDayNo + fiscalDayDate + counter lines).
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  signFiscalData, fdmsDate, fdmsBaseUrl, fdmsHeaders, fdmsFetch,
  buildFiscalDaySignatureData, sortFiscalCounters, fdmsErrorMessage,
  type FdmsCounter,
} from '../_shared/fdms.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// FDMS v7.2 MoneyType enum (must match submitReceipt moneyTypeCode values)
const MONEY_TYPE_MAP: Record<string, string> = {
  cash:         'Cash',
  ecocash:      'MobileWallet',
  innbucks:     'MobileWallet',
  omari:        'MobileWallet',
  onemoney:     'MobileWallet',
  zipit:        'BankTransfer',
  visa:         'Card',
  mastercard:   'Card',
  pos_terminal: 'Card',
  paynow:       'MobileWallet',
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

    // Caller must be a signed-in member of this tenant, closing a fiscal
    // day against ZIMRA is a regulatory action, not a free endpoint.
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
    if (!cfg) {
      return new Response(JSON.stringify({ error: 'Fiscal device not configured.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    if (cfg.fiscal_day_status !== 'open') {
      return new Response(JSON.stringify({ error: 'No fiscal day is currently open.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Rate/currency were hardcoded to the pre-2026 15% and USD here, out of
    // sync with the tenant's actual configured rate (rose to 15.5% on 1 Jan
    // 2026) and with submitReceipt's taxID 2. Pull the real values instead.
    const { data: tenantRow } = await supabase
      .from('tenants')
      .select('vat_rate, currency')
      .eq('id', tenant_id)
      .maybeSingle()
    const vatRate  = tenantRow?.vat_rate ?? 15.5
    const currency = tenantRow?.currency || 'USD'

    // ── Build fiscalDayCounters ──────────────────────────────────────────────
    // FDMS validates counters against the receipts IT received — so the
    // counters MUST be aggregated from the fiscal_receipts ledger (what we
    // actually submitted), not from the transactions table (which includes
    // sales whose receipts never reached FDMS → counter mismatch →
    // FiscalDayCloseFailed). Three counter families per spec:
    //   <ReceiptType>ByTax      , gross incl. tax, per (currency, tax)
    //   <ReceiptType>TaxByTax   , tax portion, per (currency, tax)
    //   BalanceByMoneyType      , payments received, per (currency, moneyType)
    // Zero-value counters must NOT be submitted.
    const { data: ledgerRows, error: ledgerErr } = await supabase
      .from('fiscal_receipts')
      .select('receipt_type, receipt_currency, receipt_taxes, receipt_payments, receipt_total, fdms_submitted, fdms_validation_errors')
      .eq('tenant_id', tenant_id)
      .eq('fiscal_day_no', cfg.fiscal_day_no)
    // A failed read previously fell through with zero counters — FDMS then
    // rejected the close for a counter mismatch with no hint the real cause
    // was our own ledger (this exact failure ran during the missing-column
    // incident: ledger inserts died on absent columns for days).
    if (ledgerErr) {
      return new Response(JSON.stringify({
        error: `Could not read fiscal receipt ledger: ${ledgerErr.message} — counters were NOT sent.`,
      }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    const fiscalDayCounters: FdmsCounter[] = []
    let grossSales = 0
    let unsubmittedCount = 0
    let flaggedCount = 0

    const dayStart = cfg.fiscal_day_opened_at
      ? new Date(cfg.fiscal_day_opened_at)
      : (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d })()

    if (ledgerRows && ledgerRows.length > 0) {
      const byTax: Record<string, { value: number; taxAmount: number; taxPercent?: number | null; taxID?: number | null; prefix: string }> = {}
      const byMoney: Record<string, number> = {}
      for (const r of ledgerRows) {
        if (!r.fdms_submitted) { unsubmittedCount++; continue }
        if (Array.isArray(r.fdms_validation_errors) && r.fdms_validation_errors.length) flaggedCount++
        const prefix = r.receipt_type === 'CreditNote' ? 'CreditNote' : r.receipt_type === 'DebitNote' ? 'DebitNote' : 'Sale'
        const ctrCurrency = r.receipt_currency || currency
        for (const t of (r.receipt_taxes || [])) {
          const key = `${prefix}|${ctrCurrency}|${t.taxID}|${t.taxPercent ?? 'x'}`
          const g = byTax[key] || { value: 0, taxAmount: 0, taxPercent: t.taxPercent ?? null, taxID: t.taxID, prefix }
          g.value += Number(t.salesAmountWithTax) || 0
          g.taxAmount += Number(t.taxAmount) || 0
          byTax[key] = g
        }
        for (const p of (r.receipt_payments || [])) {
          const key = `${ctrCurrency}|${p.moneyTypeCode}`
          byMoney[key] = (byMoney[key] || 0) + (Number(p.paymentAmount) || 0)
        }
        grossSales += Number(r.receipt_total) || 0
      }
      for (const [key, g] of Object.entries(byTax)) {
        const [prefix, ctrCurrency] = key.split('|')
        fiscalDayCounters.push({
          fiscalCounterType:       `${prefix}ByTax`,
          fiscalCounterCurrency:   ctrCurrency,
          fiscalCounterTaxPercent: g.taxPercent,
          fiscalCounterTaxID:      g.taxID,
          fiscalCounterValue:      Math.round(g.value * 100) / 100,
        })
        fiscalDayCounters.push({
          fiscalCounterType:       `${prefix}TaxByTax`,
          fiscalCounterCurrency:   ctrCurrency,
          fiscalCounterTaxPercent: g.taxPercent,
          fiscalCounterTaxID:      g.taxID,
          fiscalCounterValue:      Math.round(g.taxAmount * 100) / 100,
        })
      }
      for (const [key, value] of Object.entries(byMoney)) {
        const [ctrCurrency, moneyType] = key.split('|')
        fiscalDayCounters.push({
          fiscalCounterType:      'BalanceByMoneyType',
          fiscalCounterCurrency:  ctrCurrency,
          fiscalCounterMoneyType: moneyType,
          fiscalCounterValue:     Math.round(value * 100) / 100,
        })
      }
    } else {
      // Legacy fallback: day opened before the receipt ledger existed —
      // aggregate from completed transactions as before (counters may then
      // mismatch FDMS if any receipt failed to reach it, unavoidable here).
      // dayStart is hoisted above this block — the signature section below
      // references it whenever fiscal_day_opened_at is unset, and a
      // block-scoped const threw "dayStart is not defined" (found via live
      // probe 2026-12-30).
      const { data: txData } = await supabase
        .from('transactions')
        .select('amount, method')
        .eq('tenant_id', tenant_id)
        .eq('status', 'completed')
        .gte('created_at', dayStart.toISOString())

      const transactions = txData || []
      const byMoneyType: Record<string, number> = {}
      for (const tx of transactions) {
        const moneyType = MONEY_TYPE_MAP[tx.method] || 'Cash'
        const key = `${currency}|${moneyType}`
        const amount = parseFloat(tx.amount)
        byMoneyType[key] = (byMoneyType[key] || 0) + amount
        grossSales += amount
      }

      // Prices are VAT-inclusive → tax portion = gross × rate/(100+rate)
      const taxPortion = vatRate > 0 ? grossSales * vatRate / (100 + vatRate) : 0

      // Counter taxID must come from the device's applicable tax table — FDMS
      // rejects ids the device isn't registered for (non-VAT devices use e.g.
      // taxID 513 at 0%, not the standard-rated taxID 2).
      const applicableTaxes: { taxID?: number; taxPercent?: number }[] =
        Array.isArray(cfg.applicable_taxes) ? cfg.applicable_taxes : []
      const closeTaxID = applicableTaxes.find(t => t.taxPercent === vatRate)?.taxID ?? 2

      if (grossSales > 0) {
        fiscalDayCounters.push({
          fiscalCounterType:       'SaleByTax',
          fiscalCounterCurrency:   currency,
          fiscalCounterTaxPercent: vatRate,
          fiscalCounterTaxID:      closeTaxID,
          fiscalCounterValue:      Math.round(grossSales * 100) / 100,
        })
        fiscalDayCounters.push({
          fiscalCounterType:       'SaleTaxByTax',
          fiscalCounterCurrency:   currency,
          fiscalCounterTaxPercent: vatRate,
          fiscalCounterTaxID:      closeTaxID,
          fiscalCounterValue:      Math.round(taxPortion * 100) / 100,
        })
      }
      for (const [key, value] of Object.entries(byMoneyType)) {
        if (value <= 0) continue
        const [ctrCurrency, moneyType] = key.split('|')
        fiscalDayCounters.push({
          fiscalCounterType:      'BalanceByMoneyType',
          fiscalCounterCurrency:  ctrCurrency,
          fiscalCounterMoneyType: moneyType,
          fiscalCounterValue:     Math.round(value * 100) / 100,
        })
      }
    }
    // Spec ordering (§13.3): type enum order → currency → taxID/moneyType
    const sortedCounters = sortFiscalCounters(fiscalDayCounters)

    // ── Device signature (spec §13.3.1) ─────────────────────────────────────
    // deviceID + fiscalDayNo + fiscalDayDate(YYYY-MM-DD of opening) +
    // counter lines, concatenated with no separators.
    const closedAt   = new Date()
    const openedAt   = cfg.fiscal_day_opened_at
      ? new Date(cfg.fiscal_day_opened_at)
      : dayStart
    const fiscalDayDate = fdmsDate(openedAt).slice(0, 10)

    const signatureData = buildFiscalDaySignatureData({
      deviceID:           cfg.device_id,
      fiscalDayNo:        cfg.fiscal_day_no,
      fiscalDayDate,
      fiscalDayCounters:  sortedCounters,
    })
    const { hash, signature } = await signFiscalData(signatureData, cfg.device_private_key)

    // ── FDMS v7.2 CloseDayRequest (flat) ─────────────────────────────────────
    const closeDayBody = {
      fiscalDayNo:              cfg.fiscal_day_no,
      fiscalDayCounters:        sortedCounters,
      fiscalDayDeviceSignature: { hash, signature },
      receiptCounter:           cfg.fiscal_day_receipt_counter || 0,
      fiscalDayClosed:          fdmsDate(closedAt),
    }

    const zimraUrl = `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${cfg.device_id}/CloseDay`

    let zimraSuccess = false
    let zimraError: string | null = null

    try {
      const res = await fdmsFetch(zimraUrl, {
        method:  'POST',
        headers: {
          'Content-Type': 'application/json',
          ...fdmsHeaders(cfg),
        },
        body: JSON.stringify(closeDayBody),
      }, { certificate: cfg.device_certificate, privateKey: cfg.device_private_key })
      if (res.ok) {
        zimraSuccess = true
      } else {
        zimraError  = await fdmsErrorMessage(res)
      }
    } catch (e: unknown) {
      zimraError = `Network error reaching ZIMRA FDMS: ${(e as Error).message}`
    }

    const receiptCounter = cfg.fiscal_day_receipt_counter || 0

    const result = {
      fiscalDayNo:  cfg.fiscal_day_no,
      receiptCount: receiptCounter,
      totalSales:   Math.round(grossSales * 100) / 100,
      ...(unsubmittedCount > 0 ? { unsubmittedReceipts: unsubmittedCount } : {}),
      ...(flaggedCount > 0 ? { flaggedReceipts: flaggedCount } : {}),
    }

    if (!zimraSuccess) {
      // closeDay never reached FDMS or was rejected outright — the day stays
      // open locally so the user can retry; receipts keep working.
      const warning = [
        zimraError,
        unsubmittedCount > 0 ? `${unsubmittedCount} receipt(s) never reached ZIMRA — counters exclude them` : null,
      ].filter(Boolean).join('; ')
      return new Response(JSON.stringify({ warning, ...result }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // closeDay is ASYNC: 200 means "accepted", validation happens after.
    // Poll getStatus for the real outcome (FiscalDayCloseInitiated →
    // Closed | CloseFailed). Spec: a failed close keeps the day open
    // (receipts still accepted) and the close must be corrected + retried.
    let finalStatus: string | null = null
    let closingError: string | null = null
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 1500))
      try {
        const st = await fdmsFetch(
          `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${cfg.device_id}/GetStatus`,
          { method: 'GET', headers: fdmsHeaders(cfg) },
          { certificate: cfg.device_certificate, privateKey: cfg.device_private_key })
        if (!st.ok) continue
        const stData = await st.json().catch(() => ({}))
        finalStatus = stData.fiscalDayStatus || null
        if (finalStatus === 'FiscalDayClosed') break
        if (finalStatus === 'FiscalDayCloseFailed') {
          closingError = stData.fiscalDayClosingErrorCode || 'fiscal day validation failed'
          break
        }
      } catch { /* keep polling */ }
    }

    if (finalStatus === 'FiscalDayCloseFailed') {
      // Day remains open server-side — keep local 'open' so receipts stay
      // legal, and surface the failure so the user can correct and retry.
      return new Response(JSON.stringify({
        error: `ZIMRA rejected the day close [${closingError}]. The fiscal day stays open — fix the flagged data and close again.`,
        ...result,
      }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    if (finalStatus !== 'FiscalDayClosed') {
      // Still processing (or getStatus unreachable) — mark 'closing' rather
      // than 'closed': submitReceipt reconciles via GetStatus on its next
      // call, so a stale local state can't deadlock the till.
      await supabase
        .from('tenant_fiscal_configs')
        .update({
          fiscal_day_status:    'closing',
          fiscal_day_counters:  sortedCounters,
          updated_at:           new Date().toISOString(),
        })
        .eq('tenant_id', tenant_id)

      return new Response(JSON.stringify({
        warning: `Close accepted by ZIMRA and still processing (status: ${finalStatus || 'unknown'}). Run "Test Connection" in a moment to confirm the day closed.`,
        ...result,
      }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        fiscal_day_status:    'closed',
        fiscal_day_opened_at: null,
        fiscal_day_counters:  sortedCounters,
        updated_at:           new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)

    if (updateErr) throw updateErr

    return new Response(JSON.stringify({ success: true, ...result }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
