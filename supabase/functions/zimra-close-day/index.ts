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

    // ── Load today's completed transactions for fiscal counters ─────────────
    const dayStart = cfg.fiscal_day_opened_at
      ? new Date(cfg.fiscal_day_opened_at)
      : (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d })()

    const { data: txData } = await supabase
      .from('transactions')
      .select('amount, method')
      .eq('tenant_id', tenant_id)
      .eq('status', 'completed')
      .gte('created_at', dayStart.toISOString())

    const transactions = txData || []

    // ── Build fiscalDayCounters ──────────────────────────────────────────────
    // Spec requires three counter families:
    //   SaleByTax         , gross sales incl. tax, per (currency, tax)
    //   SaleTaxByTax      , tax portion, per (currency, tax)
    //   BalanceByMoneyType, payments received, per (currency, moneyType)
    // Zero-value counters must NOT be submitted.
    const byMoneyType: Record<string, number> = {}
    let grossSales = 0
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

    const fiscalDayCounters: FdmsCounter[] = []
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
    // Spec ordering (§13.3): type enum order → taxID/moneyType → currency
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

    const zimraUrl = `${fdmsBaseUrl()}/Device/v1/${cfg.device_id}/CloseDay`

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

    // Always close locally
    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        fiscal_day_status:    'closed',
        fiscal_day_opened_at: null,
        updated_at:           new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)

    if (updateErr) throw updateErr

    const result = {
      fiscalDayNo:  cfg.fiscal_day_no,
      receiptCount: receiptCounter,
      totalSales:   Math.round(grossSales * 100) / 100,
    }

    if (!zimraSuccess) {
      // Note: FDMS processes closeDay asynchronously, even a 200 means
      // "accepted"; the real result comes from a later getStatus poll.
      return new Response(JSON.stringify({ warning: zimraError, ...result }), {
        status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    return new Response(JSON.stringify({ success: true, ...result }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
