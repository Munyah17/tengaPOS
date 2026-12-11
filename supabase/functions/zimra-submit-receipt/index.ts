/**
 * ZIMRA FDMS v7.2, Submit Receipt (Virtual Fiscal Device)
 *
 * Builds a compliant FDMS SubmitReceipt payload:
 *   POST /Device/v1/{deviceID}/SubmitReceipt
 *   Headers: DeviceModelName, DeviceModelVersion (+mTLS cert when issued)
 *   Body:    { receipt: ReceiptDto }
 *
 * Falls back gracefully if FDMS is unreachable (offline-tolerant).
 * Always increments both counters in DB so the sequences stay correct:
 *   - receiptGlobalNo, running total across the device's life
 *   - receiptCounter , receipts within the current fiscal day
 *
 * receiptDeviceSignature follows spec §13.2.1 (fields concatenated without
 * separators, amounts in cents, SHA-256 + ECDSA sign with the device key).
 * The hash chains to the previous receipt's device hash.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  buildReceiptSignatureData, signFiscalData, fdmsDate,
  fdmsBaseUrl, fdmsHeaders, fdmsFetch, buildReceiptQrUrl, fdmsErrorMessage,
} from '../_shared/fdms.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// FDMS v7.2 MoneyType enum
const MONEY_TYPE_MAP: Record<string, string> = {
  cash:        'Cash',
  ecocash:     'MobileWallet',
  innbucks:    'MobileWallet',
  omari:       'MobileWallet',
  onemoney:    'MobileWallet',
  zipit:       'BankTransfer',
  visa:        'Card',
  mastercard:  'Card',
  pos_terminal:'Card',
  paynow:      'MobileWallet',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const body = await req.json()
    const { tenant_id, receipt: receiptInput } = body

    if (!tenant_id || !receiptInput) {
      return new Response(JSON.stringify({ error: 'tenant_id and receipt are required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // Caller must be a signed-in member of this tenant, submitting a
    // receipt to ZIMRA under a business's fiscal device is a regulatory
    // action; an unauthenticated tenant_id here was a fake-receipt vector.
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

    // Load tenant fiscal config
    const { data: cfg, error: cfgErr } = await supabase
      .from('tenant_fiscal_configs')
      .select('*')
      .eq('tenant_id', tenant_id)
      .maybeSingle()

    if (cfgErr) throw cfgErr
    if (!cfg) {
      return new Response(JSON.stringify({ error: 'Fiscal device not configured. Set up ZIMRA credentials in Settings → Fiscalisation.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    if (!cfg.is_enabled) {
      return new Response(JSON.stringify({ error: 'Fiscalisation is not enabled for this account.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    if (!cfg.is_registered) {
      return new Response(JSON.stringify({ error: 'Device not registered with ZIMRA. Complete device registration first.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    // A fiscal day must be open to accept receipts. If it isn't, reconcile
    // with FDMS first (a day may already be open server-side), then open one
    // automatically — a sale must never dead-end on day status. Mirrors
    // zimra-open-day: local state goes open either way, an FDMS failure is a
    // warning, not a blocker (offline-tolerant, day close reconciles later).
    let autoDayNo: number | null = null
    let dayWarning: string | null = null
    let dayOpenedAt: Date | null = null
    if (cfg.fiscal_day_status !== 'open') {
      const mtls = { certificate: cfg.device_certificate, privateKey: cfg.device_private_key }
      let serverDayNo: number | null = null
      let serverDayOpen = false
      try {
        const st = await fdmsFetch(
          `${fdmsBaseUrl()}/Device/v1/${cfg.device_id}/GetStatus`,
          { method: 'GET', headers: fdmsHeaders(cfg) }, mtls)
        if (st.ok) {
          const stData = await st.json().catch(() => ({}))
          serverDayOpen = stData.fiscalDayStatus === 'FiscalDayOpened'
          if (typeof stData.lastFiscalDayNo === 'number') serverDayNo = stData.lastFiscalDayNo
        }
      } catch { /* unreachable — the open attempt below carries the warning */ }

      if (!serverDayOpen) {
        const wantNo = (serverDayNo ?? cfg.fiscal_day_no ?? 0) + 1
        try {
          const op = await fdmsFetch(
            `${fdmsBaseUrl()}/Device/v1/${cfg.device_id}/OpenDay`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...fdmsHeaders(cfg) },
              body: JSON.stringify({ fiscalDayNo: wantNo, fiscalDayOpened: fdmsDate(new Date()) }),
            }, mtls)
          if (op.ok) {
            const data = await op.json().catch(() => null)
            serverDayNo = typeof data?.fiscalDayNo === 'number' ? data.fiscalDayNo : wantNo
            // Receipts can't predate the day open (RCPT014). FDMS stamps the
            // open on ITS clock — take the server Date header as the day's
            // start so local clock skew can't put a receipt "before" it.
            const serverTs = op.headers.get('date')
            dayOpenedAt = serverTs ? new Date(serverTs) : new Date()
          } else {
            dayWarning = await fdmsErrorMessage(op)
          }
        } catch (e: unknown) {
          dayWarning = `Network error reaching ZIMRA FDMS: ${(e as Error).message}`
        }
      }

      autoDayNo = serverDayNo ?? (cfg.fiscal_day_no || 0) + 1
      // When ADOPTING a day FDMS already had open, keep the local per-day
      // counter — receipts may already exist under it. Only a day we opened
      // ourselves starts the counter fresh.
      const { error: dayErr } = await supabase
        .from('tenant_fiscal_configs')
        .update({
          fiscal_day_status:    'open',
          fiscal_day_no:        autoDayNo,
          fiscal_day_opened_at: new Date().toISOString(),
          ...(serverDayOpen ? {} : { fiscal_day_receipt_counter: 0 }),
          updated_at:           new Date().toISOString(),
        })
        .eq('tenant_id', tenant_id)
      if (dayErr) throw dayErr
      if (!serverDayOpen) cfg.fiscal_day_receipt_counter = 0
    }

    const newGlobalNo    = (cfg.last_receipt_global_no || 0) + 1
    const newCounterNo   = (cfg.fiscal_day_receipt_counter || 0) + 1
    // If this call just opened the day, the receipt must sit AFTER the
    // server-side open timestamp, +1s margin.
    const receiptInstant = dayOpenedAt
      ? new Date(Math.max(new Date(receiptInput.date || Date.now()).getTime(), dayOpenedAt.getTime() + 1000))
      : new Date(receiptInput.date || Date.now())
    const receiptDate    = fdmsDate(receiptInstant)
    const moneyType      = MONEY_TYPE_MAP[receiptInput.paymentMethod] || 'Cash'
    const currency       = receiptInput.currency || 'USD'
    const deviceId       = String(cfg.device_id)

    // ── Tax summary ──────────────────────────────────────────────────────────
    // Shelf prices in POS are VAT-INCLUSIVE (the customer-facing price already
    // contains VAT, never added on top), so receiptLinesTaxInclusive must be
    // true. The taxID must come from the device's OWN applicable tax table
    // (synced by getConfig into applicable_taxes) — FDMS rejects taxIDs the
    // device isn't registered for. Standard-rated VAT is taxID 2/code D;
    // non-VAT devices carry their own 0% tax (e.g. taxID 513, no code).
    const vatRate = receiptInput.vatRate ?? 15.5
    const applicableTaxes: { taxID?: number; taxPercent?: number }[] =
      Array.isArray(cfg.applicable_taxes) ? cfg.applicable_taxes : []
    const matchedTax = applicableTaxes.find(t => t.taxPercent === vatRate) ?? null
    const taxID = matchedTax?.taxID ?? 2
    // taxCode is optional in the spec — only claim 'D' for the standard
    // VAT id we know; other ids get no guessed code.
    const taxCode = taxID === 2 ? 'D' : undefined

    const receiptTaxes = [
      {
        ...(taxCode ? { taxCode } : {}),
        taxPercent:         vatRate,
        taxID,
        taxAmount:          Math.round((receiptInput.tax || 0) * 100) / 100,
        salesAmountWithTax: Math.round((receiptInput.subtotal || 0) * 100) / 100,
      },
    ]

    // ── Device signature (spec §13.2.1) ─────────────────────────────────────
    // Field order: deviceID, receiptType, currency, globalNo, date,
    // totalCents, taxLines (sorted by taxID), previousReceiptHash, joined
    // with no separators, SHA-256 hashed, ECDSA-signed with the device key.
    const firstOfDay = newCounterNo === 1
    const signatureData = buildReceiptSignatureData({
      deviceID:             deviceId,
      receiptType:          'FiscalInvoice',
      receiptCurrency:      currency,
      receiptGlobalNo:      newGlobalNo,
      receiptDate,
      receiptTotal:         receiptInput.total || 0,
      receiptTaxes,
      previousReceiptHash:  firstOfDay ? null : cfg.last_receipt_hash,
    })
    const { hash, signature, signatureBytes } = await signFiscalData(signatureData, cfg.device_private_key)

    // ── Full FDMS v7.2 ReceiptDto ────────────────────────────────────────────
    const fdmsPayload = {
      receipt: {
        receiptType:            'FiscalInvoice',
        receiptCurrency:        currency,
        receiptCounter:         newCounterNo,
        receiptGlobalNo:        newGlobalNo,
        invoiceNo:              receiptInput.receiptNumber || `RCP-${newGlobalNo}`,
        receiptDate,
        receiptLinesTaxInclusive: true,
        receiptNotes:           receiptInput.notes || undefined,
        receiptLines: (receiptInput.items || []).map((item: {
          name: string; price: number; quantity: number; hsCode?: string
        }, i: number) => ({
          receiptLineType:      'Sale',
          receiptLineNo:        i + 1,
          receiptLineName:      item.name,
          receiptLineHSCode:    (item.hsCode || '00000000').slice(0, 8),
          receiptLineQuantity:  item.quantity,
          receiptLinePrice:     Math.round(item.price * 100) / 100,
          taxPercent:           vatRate,
          taxID,                // from the device's applicable tax table
          receiptLineTotal:     Math.round(item.price * item.quantity * 100) / 100,
        })),
        receiptTaxes,
        receiptPayments: [
          {
            moneyTypeCode:  moneyType,
            paymentAmount:  Math.round((receiptInput.total || 0) * 100) / 100,
          },
        ],
        receiptTotal:           Math.round((receiptInput.total || 0) * 100) / 100,
        receiptDeviceSignature: { hash, signature },
      },
    }

    // ── Submit to FDMS ───────────────────────────────────────────────────────
    const fdmsUrl = `${fdmsBaseUrl()}/Device/v1/${deviceId}/SubmitReceipt`

    let fdmsSuccess  = false
    let fdmsResponse: Record<string, unknown> | null = null
    let fdmsError: string | null = null

    try {
      const res = await fdmsFetch(fdmsUrl, {
        method:  'POST',
        headers: {
          'Content-Type': 'application/json',
          ...fdmsHeaders(cfg),
        },
        body: JSON.stringify(fdmsPayload),
      }, { certificate: cfg.device_certificate, privateKey: cfg.device_private_key })

      if (res.ok) {
        fdmsResponse = await res.json()
        fdmsSuccess  = true
      } else {
        fdmsError   = await fdmsErrorMessage(res)
      }
    } catch (e: unknown) {
      fdmsError = `Network error reaching ZIMRA FDMS: ${(e as Error).message}`
    }

    // ── Persist counters + hash chain to DB (always, even on FDMS failure) ──
    // The chain uses OUR device hash, FDMS's server signature is a separate
    // acknowledgement, not part of the chain.
    await supabase
      .from('tenant_fiscal_configs')
      .update({
        last_receipt_global_no:      newGlobalNo,
        fiscal_day_receipt_counter:  newCounterNo,
        last_receipt_hash:           hash,
        updated_at:                  new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)

    // ── Receipt QR verification deep link (spec §11) ────────────────────────
    const receiptQrUrl = buildReceiptQrUrl({
      qrUrl:          cfg.qr_url || 'https://invoice.zimra.co.zw',
      deviceID:       deviceId,
      receiptDate,
      receiptGlobalNo: newGlobalNo,
      signatureBytes,
      signatureB64:   signature,
    })

    // FDMS can accept the call but still flag receipt-level validation
    // problems ("Grey"/"Red" receipts), surface those.
    const validationErrors = fdmsResponse?.validationErrors
    if (Array.isArray(validationErrors) && validationErrors.length) {
      fdmsError = `FDMS validation: ${JSON.stringify(validationErrors)}`
    }

    const warning = [dayWarning, fdmsError].filter(Boolean).join('; ') || null

    return new Response(JSON.stringify({
      success:         fdmsSuccess && !validationErrors?.length,
      receiptGlobalNo: newGlobalNo,
      receiptCounter:  newCounterNo,
      receiptQrUrl,
      fdmsHash:        hash,
      ...(autoDayNo != null ? { fiscalDayOpened: true, fiscalDayNo: autoDayNo } : {}),
      ...(warning ? { warning } : {}),
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

  } catch (err: unknown) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
