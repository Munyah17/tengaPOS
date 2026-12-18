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
 *
 * Supports receiptType FiscalInvoice (default), CreditNote and DebitNote.
 * Credit/debit notes require receiptNotes + creditDebitNote (RCPT015/034)
 * and carry negative amounts (RCPT028/040); positive inputs are negated.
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
  // Unpaid invoices are issued on credit — a real FDMS MoneyType.
  credit:      'Credit',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const body = await req.json()
    const { tenant_id, receipt: receiptInput, document_id, order_id } = body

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

    // ZIMRA sequences (day number AND receipt globalNo) are the source of
    // truth — local counters drift whenever a call ran during an outage.
    // Always ask GetStatus when reachable; fall back to local counters
    // only when it isn't. Costs one cheap GET per receipt.
    const mtls = { certificate: cfg.device_certificate, privateKey: cfg.device_private_key }
    let serverDayNo: number | null = null
    let serverDayOpen = false
    let serverGlobalNo: number | null = null
    let serverDayStatus: string | null = null
    let statusReachable = false
    try {
      const st = await fdmsFetch(
        `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${cfg.device_id}/GetStatus`,
        { method: 'GET', headers: fdmsHeaders(cfg) }, mtls)
      if (st.ok) {
        statusReachable = true
        const stData = await st.json().catch(() => ({}))
        serverDayStatus = typeof stData.fiscalDayStatus === 'string' ? stData.fiscalDayStatus : null
        // FDMS still accepts receipts while a close is being retried
        // (FiscalDayCloseFailed); a close IN PROGRESS rejects them.
        serverDayOpen = serverDayStatus === 'FiscalDayOpened' || serverDayStatus === 'FiscalDayCloseFailed'
        if (typeof stData.lastFiscalDayNo === 'number') serverDayNo = stData.lastFiscalDayNo
        if (typeof stData.lastReceiptGlobalNo === 'number') serverGlobalNo = stData.lastReceiptGlobalNo
      }
    } catch { /* unreachable — local counters carry the sequence below */ }

    if (serverDayStatus === 'FiscalDayCloseInitiated') {
      return new Response(JSON.stringify({ error: 'Fiscal day close is being processed at ZIMRA — retry this sale in a moment.' }), {
        status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // RCPT041: an open day past taxpayer_day_max_hrs gets EVERY receipt
    // flagged Yellow — a whole shift of flagged receipts is an audit finding.
    // Close the stale day through the same path as the manual close
    // (zimra-close-day, invoked with the caller's own JWT), then let the
    // normal open block below start a fresh day. A failed close never
    // blocks the sale — the receipt just gets flagged like before.
    if (statusReachable && serverDayOpen && cfg.taxpayer_day_max_hrs && cfg.fiscal_day_opened_at) {
      const dayAgeHrs = (Date.now() - new Date(cfg.fiscal_day_opened_at).getTime()) / 3.6e6
      if (dayAgeHrs > cfg.taxpayer_day_max_hrs) {
        try {
          const closeRes = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/zimra-close-day`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              authorization: req.headers.get('authorization') || '',
            },
            body: JSON.stringify({ tenant_id }),
          })
          const closeData = await closeRes.json().catch(() => ({}))
          if (closeData?.success === true) {
            // Day is closed server-side — flip the flags the open block
            // below checks so it starts the next day immediately.
            serverDayOpen = false
            serverDayStatus = 'FiscalDayClosed'
            cfg.fiscal_day_status = 'closed'
          } else if (typeof closeData?.warning === 'string' && closeData.warning.includes('still processing')) {
            return new Response(JSON.stringify({ error: 'Fiscal day close is being processed at ZIMRA — retry this sale in a moment.' }), {
              status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            })
          } else {
            dayWarning = `Fiscal day ${cfg.fiscal_day_no} is ${Math.floor(dayAgeHrs)}h old (limit ${cfg.taxpayer_day_max_hrs}h) and auto-close failed${closeData?.error ? ` [${closeData.error}]` : ''}. This receipt may be flagged RCPT041 — close the day from the Fiscalisation page.`
          }
        } catch {
          dayWarning = `Fiscal day ${cfg.fiscal_day_no} is over the ${cfg.taxpayer_day_max_hrs}h limit and auto-close could not run — this receipt may be flagged RCPT041.`
        }
      }
    }

    // Open a day when the LOCAL state says none is open (existing path), or
    // when local claims open but FDMS proves the day was closed elsewhere.
    if (cfg.fiscal_day_status !== 'open' || (statusReachable && !serverDayOpen)) {
      if (!serverDayOpen) {
        const wantNo = (serverDayNo ?? cfg.fiscal_day_no ?? 0) + 1
        try {
          const op = await fdmsFetch(
            `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${cfg.device_id}/OpenDay`,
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

    // ── Receipt type (FiscalInvoice | CreditNote | DebitNote) ───────────────
    const receiptType = ['FiscalInvoice', 'CreditNote', 'DebitNote'].includes(receiptInput.receiptType)
      ? receiptInput.receiptType : 'FiscalInvoice'
    const isCreditDebit = receiptType !== 'FiscalInvoice'
    if (isCreditDebit && !receiptInput.notes) {
      return new Response(JSON.stringify({ error: `receiptNotes are mandatory for ${receiptType} (RCPT034)` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    if (isCreditDebit && !receiptInput.creditDebitNote) {
      return new Response(JSON.stringify({ error: `creditDebitNote is mandatory for ${receiptType} (RCPT015)` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    // CreditNotes carry negative amounts (RCPT028/040). Callers may send
    // magnitudes — normalize so the sign is always correct.
    const sign = receiptType === 'CreditNote' ? -1 : 1

    // Prefer the server's lastReceiptGlobalNo: the local counter can sit
    // ahead after locally-fallbacked submissions (FISC seq errors).
    const newGlobalNo    = (serverGlobalNo ?? cfg.last_receipt_global_no ?? 0) + 1
    const newCounterNo   = (cfg.fiscal_day_receipt_counter || 0) + 1
    // receiptDate ordering rules: must sit AFTER the fiscal day open
    // (RCPT014) and strictly after the previous receipt's date (RCPT030),
    // and not in the future (RCPT031). Queued offline sales replay with
    // stale client clocks — clamp rather than let FDMS flag the receipt.
    const nowMs = Date.now()
    let receiptMs = Math.min(new Date(receiptInput.date || nowMs).getTime(), nowMs)
    if (dayOpenedAt) receiptMs = Math.max(receiptMs, dayOpenedAt.getTime() + 1000)
    if (cfg.last_receipt_date) {
      receiptMs = Math.max(receiptMs, new Date(cfg.last_receipt_date).getTime() + 1000)
    }
    const receiptInstant = new Date(receiptMs)
    const receiptDate    = fdmsDate(receiptInstant)
    const moneyType      = MONEY_TYPE_MAP[receiptInput.paymentMethod] || 'Cash'
    const currency       = receiptInput.currency || 'USD'
    const deviceId       = String(cfg.device_id)

    // RCPT041: receipts issued beyond the configured max day length get
    // flagged — warn loudly, the cashier should close and reopen the day.
    // Skipped when the auto-close attempt above already reported the stale
    // day in dayWarning (don't tell the cashier the same thing twice).
    let dayAgeWarning: string | null = null
    if (!dayWarning && cfg.taxpayer_day_max_hrs && cfg.fiscal_day_opened_at) {
      const dayAgeHrs = (receiptMs - new Date(cfg.fiscal_day_opened_at).getTime()) / 3.6e6
      if (dayAgeHrs > cfg.taxpayer_day_max_hrs) {
        dayAgeWarning = `Fiscal day is ${Math.floor(dayAgeHrs)}h old, over the ${cfg.taxpayer_day_max_hrs}h limit, this receipt may be flagged (RCPT041). Close and reopen the fiscal day.`
      }
    }

    // ── Tax summary ──────────────────────────────────────────────────────────
    // Shelf prices in POS are VAT-INCLUSIVE (the customer-facing price already
    // contains VAT, never added on top), so receiptLinesTaxInclusive must be
    // true. The taxID must come from the device's OWN applicable tax table
    // (synced by getConfig into applicable_taxes) — FDMS rejects taxIDs the
    // device isn't registered for, and requires receiptDate inside each tax's
    // validFrom..validTill window (RCPT025). Standard-rated VAT is taxID
    // 2/code D; exempt lines OMIT taxPercent entirely per spec.
    const vatRate = receiptInput.vatRate ?? 15.5
    const applicableTaxes: { taxID?: number; taxPercent?: number | null; taxCode?: string; taxValidFrom?: string; taxValidTill?: string }[] =
      Array.isArray(cfg.applicable_taxes) ? cfg.applicable_taxes : []
    const inWindow = (t: { taxValidFrom?: string; taxValidTill?: string }) => {
      const ts = receiptInstant.getTime()
      return (!t.taxValidFrom || new Date(t.taxValidFrom).getTime() <= ts)
          && (!t.taxValidTill || ts <= new Date(t.taxValidTill).getTime())
    }
    const pickTax = (treatment?: string) => {
      if (treatment === 'exempt') {
        const t = applicableTaxes.find((x) => x.taxPercent == null && inWindow(x))
        return { taxID: t?.taxID ?? 2, taxPercent: null as number | null }
      }
      const pct = treatment === 'zero_rated' ? 0 : vatRate
      const t = applicableTaxes.find((x) => x.taxPercent === pct && inWindow(x))
        ?? applicableTaxes.find((x) => x.taxPercent === pct)
      return { taxID: t?.taxID ?? 2, taxPercent: pct }
    }

    interface InputItem { name: string; price: number; quantity: number; hsCode?: string; vatTreatment?: string }
    const inputItems: InputItem[] = Array.isArray(receiptInput.items) ? receiptInput.items : []

    // Group lines by their resolved tax — receiptTaxes and the signature are
    // built from the SAME grouped lines, so RCPT026/027 (taxAmount and
    // salesAmountWithTax must equal the sum of receiptLineTotals) hold by
    // construction instead of trusting the client's subtotal/tax figures.
    const round2 = (v: number) => Math.round(v * 100) / 100
    const lineTaxes = inputItems.map((item) => pickTax(item.vatTreatment))
    const taxGroups = new Map<string, { taxID: number; taxPercent: number | null; sales: number; tax: number }>()
    inputItems.forEach((item, i) => {
      const lt = lineTaxes[i]
      const key = `${lt.taxID}|${lt.taxPercent ?? 'exempt'}`
      const g = taxGroups.get(key) || { taxID: lt.taxID, taxPercent: lt.taxPercent, sales: 0, tax: 0 }
      const lineTotal = item.price * item.quantity
      g.sales += lineTotal
      g.tax += lt.taxPercent ? lineTotal * lt.taxPercent / (100 + lt.taxPercent) : 0
      taxGroups.set(key, g)
    })
    if (taxGroups.size === 0) {
      const lt = pickTax('standard')
      taxGroups.set(`${lt.taxID}|${lt.taxPercent ?? 'exempt'}`, {
        taxID: lt.taxID, taxPercent: lt.taxPercent,
        sales: receiptInput.subtotal || 0, tax: receiptInput.tax || 0,
      })
    }
    const receiptTaxes = [...taxGroups.values()].map((g) => ({
      ...(g.taxID === 2 && g.taxPercent != null ? { taxCode: 'D' } : {}),
      ...(g.taxPercent != null ? { taxPercent: g.taxPercent } : {}),
      taxID:              g.taxID,
      taxAmount:          round2(g.tax * sign),
      salesAmountWithTax: round2(g.sales * sign),
    }))

    const receiptTotal = round2((receiptInput.total || 0) * sign)

    // ── Device signature (spec §13.2.1) ─────────────────────────────────────
    // Field order: deviceID, receiptType, currency, globalNo, date,
    // totalCents, taxLines (sorted by taxID), previousReceiptHash, joined
    // with no separators, SHA-256 hashed, ECDSA-signed with the device key.
    const firstOfDay = newCounterNo === 1
    const signatureData = buildReceiptSignatureData({
      deviceID:             deviceId,
      receiptType,
      receiptCurrency:      currency,
      receiptGlobalNo:      newGlobalNo,
      receiptDate,
      receiptTotal,
      receiptTaxes,
      previousReceiptHash:  firstOfDay ? null : cfg.last_receipt_hash,
    })
    const { hash, signature, signatureBytes } = await signFiscalData(signatureData, cfg.device_private_key)

    // ── Full FDMS v7.2 ReceiptDto ────────────────────────────────────────────
    const fdmsPayload = {
      receipt: {
        receiptType,
        receiptCurrency:        currency,
        receiptCounter:         newCounterNo,
        receiptGlobalNo:        newGlobalNo,
        invoiceNo:              receiptInput.receiptNumber || `RCP-${newGlobalNo}`,
        receiptDate,
        receiptLinesTaxInclusive: true,
        receiptNotes:           receiptInput.notes || undefined,
        ...(isCreditDebit ? { creditDebitNote: receiptInput.creditDebitNote } : {}),
        ...(receiptInput.buyerData ? { buyerData: receiptInput.buyerData } : {}),
        ...(receiptInput.receiptPrintForm ? { receiptPrintForm: receiptInput.receiptPrintForm } : {}),
        ...(receiptInput.username ? { username: receiptInput.username } : {}),
        ...(receiptInput.userNameSurname ? { userNameSurname: receiptInput.userNameSurname } : {}),
        receiptLines: inputItems.map((item, i) => {
          const lt = lineTaxes[i]
          return {
            receiptLineType:      'Sale',
            receiptLineNo:        i + 1,
            receiptLineName:      item.name,
            // ZIMRA requires the real National Harmonized System code on
            // every line for VAT payers (RCPT047/048) — products carry
            // hs_code; '00000000' is only the no-code fallback.
            receiptLineHSCode:    (item.hsCode || '00000000').slice(0, 8),
            receiptLineQuantity:  item.quantity,
            receiptLinePrice:     round2(item.price * sign),
            ...(lt.taxPercent != null ? { taxPercent: lt.taxPercent } : {}),
            taxID:                lt.taxID,
            receiptLineTotal:     round2(item.price * item.quantity * sign),
          }
        }),
        receiptTaxes,
        // Split tender (Bar Mode): one receiptPayments entry per leg — the
        // DB side already enforced legs summing to the total.
        receiptPayments: Array.isArray(receiptInput.payments) && receiptInput.payments.length > 0
          ? receiptInput.payments.map((p: { method?: string; amount?: number }) => ({
              moneyTypeCode:  MONEY_TYPE_MAP[p.method || ''] || 'Cash',
              paymentAmount:  round2(Number(p.amount) || 0),
            }))
          : [
              {
                moneyTypeCode:  moneyType,
                paymentAmount:  receiptTotal,
              },
            ],
        receiptTotal,
        receiptDeviceSignature: { hash, signature },
      },
    }

    // ── Submit to FDMS ───────────────────────────────────────────────────────
    const fdmsUrl = `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${deviceId}/SubmitReceipt`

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
        last_receipt_date:           receiptInstant.toISOString(),
        updated_at:                  new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)

    // document_id must belong to THIS tenant — the caller is authenticated
    // but the FK alone can't stop them linking receipts to another tenant's
    // document. Unmatched ids are dropped, not rejected (non-critical field).
    let validDocumentId: string | null = null
    if (document_id) {
      const { data: docRow } = await supabase
        .from('documents').select('id').eq('id', document_id).eq('tenant_id', tenant_id).maybeSingle()
      validDocumentId = docRow?.id ?? null
    }
    // Same tenant guard for POS order linkage.
    let validOrderId: string | null = null
    if (order_id) {
      const { data: orderRow } = await supabase
        .from('orders').select('id').eq('id', order_id).eq('tenant_id', tenant_id).maybeSingle()
      validOrderId = orderRow?.id ?? null
    }

    // ── FDMS validation errors (Grey/Red flagged receipts) ─────────────────
    const validationErrors = fdmsResponse?.validationErrors
    if (Array.isArray(validationErrors) && validationErrors.length) {
      fdmsError = `FDMS validation: ${JSON.stringify(validationErrors)}`
    }

    // ── Receipt QR verification deep link (spec §11) ────────────────────────
    const receiptQrUrl = buildReceiptQrUrl({
      qrUrl:          cfg.qr_url || 'https://invoice.zimra.co.zw',
      deviceID:       deviceId,
      receiptDate,
      receiptGlobalNo: newGlobalNo,
      signatureBytes,
      signatureB64:   signature,
    })

    // ── Receipt ledger — the source closeDay counters are built from ────────
    // FDMS validates closeDay counters against the receipts IT received, so
    // the ledger records submission outcome: accepted receipts (including
    // flagged ones) count, never-reached ones are excluded and reported.
    // The pre-existing legacy columns (status/error/qr_url/device_hash/
    // validation_errors) are written too — other readers still consume them
    // and 'submitted' is status's NOT NULL default, wrong for failed sends.
    const { error: ledgerErr } = await supabase
      .from('fiscal_receipts')
      .insert({
        tenant_id:          tenant_id,
        fiscal_day_no:      autoDayNo ?? cfg.fiscal_day_no,
        receipt_type:       receiptType,
        receipt_global_no:  newGlobalNo,
        receipt_counter:    newCounterNo,
        receipt_date:       receiptInstant.toISOString(),
        receipt_currency:   currency,
        invoice_no:         receiptInput.receiptNumber || `RCP-${newGlobalNo}`,
        receipt_total:      receiptTotal,
        receipt_taxes:      receiptTaxes,
        receipt_payments:   fdmsPayload.receipt.receiptPayments,
        fdms_submitted:     fdmsSuccess,
        fdms_receipt_id:    typeof fdmsResponse?.receiptID === 'number' ? fdmsResponse.receiptID : null,
        fdms_validation_errors: validationErrors?.length ? validationErrors : null,
        status:             fdmsSuccess ? (validationErrors?.length ? 'flagged' : 'submitted') : 'local_only',
        error:              fdmsError,
        qr_url:             receiptQrUrl,
        device_hash:        hash,
        validation_errors:  validationErrors?.length ? validationErrors : [],
        ...(document_id ? { document_id: validDocumentId } : {}),
        ...(order_id ? { order_id: validOrderId } : {}),
      })
    if (ledgerErr) console.error('fiscal_receipts insert failed:', ledgerErr.message)

    // Stamp the POS order with its fiscal receipt identity — nothing else
    // links a sale to its FDMS receipt, and unstamped orders made fiscal
    // history un-reconcilable during the column-missing outage.
    if (validOrderId) {
      const { error: stampErr } = await supabase
        .from('orders')
        .update({
          fiscal_receipt_no:      receiptInput.receiptNumber || `RCP-${newGlobalNo}`,
          is_fiscalised:          fdmsSuccess,
          fdms_receipt_global_no: newGlobalNo,
          fdms_fiscal_day_no:     autoDayNo ?? cfg.fiscal_day_no,
        })
        .eq('id', validOrderId)
      if (stampErr) console.error('order fiscal stamp failed:', stampErr.message)
    }

    const warning = [dayWarning, dayAgeWarning, fdmsError].filter(Boolean).join('; ') || null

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
