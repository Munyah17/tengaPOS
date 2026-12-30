/**
 * ZIMRA FDMS Submit Receipt — rebuilt on the vendored zimra-fdms SDK core.
 *
 * What the SDK now owns (conformance-verified, see scripts/zimra-conformance.ts):
 *   - canonical signing strings, DER ECDSA signatures, the receipt hash chain
 *   - receipt/day counters and global numbering, advanced exactly once per receipt
 *   - the pending-submit crash marker + reconcile() on startup
 *   - server-corrected receipt dates (strictly increasing, no RCPT030 traps)
 *   - the offline journal: receipts are numbered/signed at sale time and flush
 *     FIFO inside FDMS's 72h grace window — global numbers are NEVER reused
 *     (the legacy fallback re-used numbers after an outage, a silent
 *     compliance defect this rebuild eliminates)
 *
 * What stays here (business logic the SDK can't know):
 *   - tenant auth + membership check, per-tenant mutex serialization
 *   - VAT-inclusive shelf pricing, the applicable-taxes window picking, HS codes,
 *     deposit synthetic lines, split tender, credit/debit note normalization
 *   - fiscal-day lifecycle policy: auto-open, RCPT041 stale-day auto-close
 *   - the fiscal_receipts ledger (audit trail + close-day counter source),
 *     order stamping, UI status mirroring
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  isNetworkError, receiptInputFromJson,
} from '../_shared/zimrafdms/index.js'

// deno-lint-ignore no-explicit-any
type ReceiptInput = any
import { buildDevice, acquireFiscalMutex, releaseFiscalMutex, mirrorFiscalStatus } from '../_shared/fdms-device.ts'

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

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  let mutexTenant: string | null = null
  let mutexOwner = ''
  try {
    const body = await req.json()
    const { tenant_id, receipt: receiptInput, document_id, order_id } = body

    if (!tenant_id || !receiptInput) {
      return json({ error: 'tenant_id and receipt are required' }, 400)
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
    if (!caller) return json({ error: 'Not authenticated' }, 401)
    const { data: callerRow } = await supabase
      .from('users').select('tenant_id, is_active').eq('id', caller.id).maybeSingle()
    if (!callerRow?.is_active || callerRow.tenant_id !== tenant_id) {
      return json({ error: 'Not authorized for this tenant' }, 403)
    }

    // Load tenant fiscal config
    const { data: cfg, error: cfgErr } = await supabase
      .from('tenant_fiscal_configs')
      .select('*')
      .eq('tenant_id', tenant_id)
      .maybeSingle()

    if (cfgErr) throw cfgErr
    if (!cfg) {
      return json({ error: 'Fiscal device not configured. Set up ZIMRA credentials in Settings → Fiscalisation.' }, 400)
    }
    if (!cfg.is_enabled) {
      return json({ error: 'Fiscalisation is not enabled for this account.' }, 400)
    }
    if (!cfg.is_registered) {
      return json({ error: 'Device not registered with ZIMRA. Complete device registration first.' }, 400)
    }

    // Receipt numbering is a strictly serial critical section — serialize
    // per tenant before any state is read.
    mutexTenant = tenant_id
    mutexOwner = crypto.randomUUID()
    await acquireFiscalMutex(supabase, tenant_id, mutexOwner)

    const { device, queue, journal } = await buildDevice(supabase, cfg)

    // Settle any crashed submit before touching the day: a power-cut
    // invocation leaves a pending marker, reconcile() decides confirm vs
    // resubmit against FDMS instead of guessing (RCPT012 is a red error).
    try {
      await device.reconcile()
    } catch (e) {
      if (!isNetworkError(e)) throw e
      // Offline: reconcile can't confirm — safe to proceed, the pending
      // marker replays on the next online invocation or flush.
    }

    // ── Fiscal day state ───────────────────────────────────────────────────
    // Server truth first. Offline fallback: a locally-open day keeps selling
    // into the journal; no open day + no connectivity is the one genuine
    // dead-end (a day can only be opened online), and the sale proceeds
    // unfiscalised with a loud warning — same operational outcome as the
    // legacy fallback, minus the fiction of a locally-"opened" day ZIMRA
    // never agreed to.
    let serverDayOpen = false
    let serverDayNo: number | null = null
    let serverReachable = true
    let serverDayStatus: string | null = null
    try {
      const st = await device.getStatus()
      serverDayStatus = typeof st.fiscalDayStatus === 'string' ? st.fiscalDayStatus : null
      serverDayOpen = serverDayStatus === 'FiscalDayOpened' || serverDayStatus === 'FiscalDayCloseFailed'
      if (typeof st.lastFiscalDayNo === 'number') serverDayNo = st.lastFiscalDayNo
    } catch (e) {
      if (!isNetworkError(e)) throw e
      serverReachable = false
    }

    if (serverDayStatus === 'FiscalDayCloseInitiated') {
      return json({ error: 'Fiscal day close is being processed at ZIMRA — retry this sale in a moment.' }, 409)
    }

    let localState = device.getState()
    let dayWarning: string | null = null
    let autoDayNo: number | null = null

    if (serverReachable && serverDayOpen && !localState) {
      // Cutover case: a day is open server-side but the SDK has no state for
      // it — either this tenant's first receipt under the new system (legacy
      // day) or state loss. The day is closed through the legacy ledger-
      // derived path (zimra-close-day is still the legacy implementation at
      // this stage and derives counters from what FDMS actually received),
      // then a fresh SDK-native day opens below.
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
          serverDayOpen = false
          serverDayStatus = 'FiscalDayClosed'
        } else {
          return json({
            error: `Cannot adopt the open legacy fiscal day and auto-close failed${closeData?.error ? `: ${closeData.error}` : ''}. Close the day manually from the Fiscalisation page, then retry.`,
          }, 409)
        }
      } catch (e) {
        return json({ error: `Cannot adopt the open legacy fiscal day: ${(e as Error).message}` }, 409)
      }
    }

    if (serverReachable && serverDayOpen && localState && serverDayNo != null && localState.fiscalDayNo !== serverDayNo) {
      // The day we hold state for is not the day the server has open — it
      // was closed elsewhere (portal/ZIMRA) and reopened. Local counters are
      // meaningless for the server's day; drop the stale state and fall
      // into the close-and-reopen path above on the next receipt. Loud, not
      // silent: this needs a human because the stale day's close status is
      // unknown.
      return json({
        error: `Fiscal day mismatch: server has day ${serverDayNo} open but local state is day ${localState.fiscalDayNo}. Close the day from the Fiscalisation page and retry.`,
      }, 409)
    }

    // RCPT041: an open day past taxpayer_day_max_hrs gets EVERY receipt
    // flagged Yellow — a whole shift of flagged receipts is an audit finding.
    // Auto-close through the normal close path, then open fresh below.
    if (serverReachable && serverDayOpen && localState && cfg.taxpayer_day_max_hrs && cfg.fiscal_day_opened_at) {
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
            serverDayOpen = false
            serverDayStatus = 'FiscalDayClosed'
          } else if (typeof closeData?.warning === 'string' && closeData.warning.includes('still processing')) {
            return json({ error: 'Fiscal day close is being processed at ZIMRA — retry this sale in a moment.' }, 409)
          } else {
            dayWarning = `Fiscal day is ${Math.floor(dayAgeHrs)}h old (limit ${cfg.taxpayer_day_max_hrs}h) and auto-close failed. This receipt may be flagged RCPT041 — close the day from the Fiscalisation page.`
          }
        } catch {
          dayWarning = `Fiscal day is over the ${cfg.taxpayer_day_max_hrs}h limit and auto-close could not run — this receipt may be flagged RCPT041.`
        }
      }
    }

    // Open a day when the server proves none is open.
    if (serverReachable && !serverDayOpen) {
      // A pending journal must fully flush before a new day opens — queued
      // receipts belong to the PREVIOUS day and FDMS dates them there.
      const flush = await queue.flush()
      if (flush.remaining > 0) {
        return json({
          error: `${flush.remaining} offline receipt(s) from the previous day are still unsent — cannot open a new fiscal day until they reach ZIMRA. Restore connectivity and retry.`,
        }, 409)
      }
      try {
        const opened = await device.openDay()
        autoDayNo = opened.fiscalDayNo
        localState = device.getState() ?? null
        await mirrorFiscalStatus(supabase, tenant_id, {
          fiscalDayStatus: 'open',
          fiscalDayNo: autoDayNo,
          fiscalDayOpenedAt: new Date().toISOString(),
        })
      } catch (e) {
        if (isNetworkError(e)) {
          serverReachable = false
        } else {
          const err = e as { problem?: { errorCode?: string }; message?: string }
          if (err.problem?.errorCode === 'FDC01' || (err.message || '').includes('already open')) {
            // Raced open elsewhere — adopt by proceeding; state is fresh either way.
            serverDayOpen = true
          } else {
            dayWarning = `Could not open fiscal day: ${err.message}`
          }
        }
      }
    }

    const canFiscalise = !!localState || serverDayOpen
    if (!canFiscalise) {
      // The one true dead-end: no open day and no connectivity to open one.
      return json({
        success: false,
        warning: `ZIMRA FDMS is unreachable and no fiscal day is open — this sale cannot be fiscalised right now. It must be re-fiscalised once connectivity returns.${dayWarning ? ` ${dayWarning}` : ''}`,
      })
    }

    // ── Receipt type + input mapping ───────────────────────────────────────
    const receiptType = ['FiscalInvoice', 'CreditNote', 'DebitNote'].includes(receiptInput.receiptType)
      ? receiptInput.receiptType : 'FiscalInvoice'
    const isCreditDebit = receiptType !== 'FiscalInvoice'
    if (isCreditDebit && !receiptInput.notes) {
      return json({ error: `receiptNotes are mandatory for ${receiptType} (RCPT034)` }, 400)
    }
    if (isCreditDebit && !receiptInput.creditDebitNote) {
      return json({ error: `creditDebitNote is mandatory for ${receiptType} (RCPT015)` }, 400)
    }

    // Shelf prices in POS are VAT-INCLUSIVE — linesTaxInclusive is always
    // true. taxIDs come from the device's own applicable tax table (synced
    // by getConfig), windowed by receiptDate validity (RCPT025); exempt
    // lines carry null percent per spec.
    const vatRate = receiptInput.vatRate ?? 15.5
    let applicableTaxes: { taxID?: number; taxPercent?: number | null; taxCode?: string; taxValidFrom?: string; taxValidTill?: string }[] =
      Array.isArray(cfg.applicable_taxes) ? cfg.applicable_taxes : []
    // applicable_taxes on the tenant row is populated by the legacy getConfig
    // sync — a v2-only tenant (or one that never ran the legacy path) has an
    // empty table, and every line then silently falls back to taxID=2 which
    // red-flags RCPT021/025. Lazy-sync from the device instead: a submitted
    // receipt with a wrong tax is worse than a hard error, it consumes a
    // global number AND sits in the day flagged.
    if (applicableTaxes.length === 0 && serverReachable !== false) {
      try {
        const devCfg = await device.getConfig()
        const fetched = (devCfg?.applicableTaxes || []) as typeof applicableTaxes
        if (fetched.length > 0) {
          applicableTaxes = fetched
          await supabase.from('tenant_fiscal_configs')
            .update({
              applicable_taxes: fetched,
              device_operating_mode: devCfg.deviceOperatingMode ?? null,
              taxpayer_day_max_hrs: devCfg.taxPayerDayMaxHrs ?? null,
              certificate_valid_till: devCfg.certificateValidTill ?? null,
              updated_at: new Date().toISOString(),
            })
            .eq('tenant_id', tenant_id)
        }
      } catch {
        // getConfig unreachable — fall through; the no-match guard below
        // still stops us submitting a wrong taxID blind.
      }
    }
    const nowMs = Date.now()
    const inWindow = (t: { taxValidFrom?: string; taxValidTill?: string }) => {
      return (!t.taxValidFrom || new Date(t.taxValidFrom).getTime() <= nowMs)
          && (!t.taxValidTill || nowMs <= new Date(t.taxValidTill).getTime())
    }
    const pickTax = (treatment?: string) => {
      if (treatment === 'exempt') {
        const t = applicableTaxes.find((x) => x.taxPercent == null && inWindow(x))
        if (!t) throw new Error(`No exempt tax configured on this device (RCPT025)`)
        return { taxId: t.taxID as number, taxPercent: null as number | null }
      }
      const pct = treatment === 'zero_rated' ? 0 : vatRate
      const t = applicableTaxes.find((x) => x.taxPercent === pct && inWindow(x))
        ?? applicableTaxes.find((x) => x.taxPercent === pct)
      if (!t) throw new Error(`No ${pct}% tax configured on this device — VAT rate does not match the taxpayer's applicable taxes (RCPT021/025)`)
      return { taxId: t.taxID as number, taxPercent: pct }
    }

    interface InputItem { name: string; price: number; quantity: number; hsCode?: string; vatTreatment?: string }
    const inputItems: InputItem[] = Array.isArray(receiptInput.items) ? receiptInput.items : []
    if (inputItems.length === 0) {
      return json({ error: 'receipt.items must contain at least one line' }, 400)
    }

    // The SDK derives totals and the tax summary from the lines themselves —
    // RCPT020/021/026/027 hold by construction. Prices arrive as JSON floats;
    // receiptInputFromJson converts exact decimals to integer cents and
    // refuses anything finer (a float 1.25 is NOT safely 125 cents).
    // Credit notes carry NEGATIVE amounts on the wire — verified live on the
    // test server: positive credit-note lines red-flag RCPT022 ("less than 0
    // for Credit note"). The legacy client's sign-flip was correct; callers
    // may send magnitudes, so normalize the sign here the same way.
    const amountSign = receiptType === 'CreditNote' ? -1 : 1
    let sdkInput: ReceiptInput
    try {
      sdkInput = receiptInputFromJson({
      receiptType,
      currency: receiptInput.currency || 'USD',
      invoiceNo: receiptInput.receiptNumber || `RCP-${Date.now()}`,
      linesTaxInclusive: true,
      lines: inputItems.map((item) => {
        const lt = pickTax(item.vatTreatment)
        return {
          name: item.name,
          price: amountSign * Math.abs(Number(item.price) || 0),
          quantity: item.quantity,
          quantity: item.quantity,
          taxId: lt.taxId,
          taxPercent: lt.taxPercent,
          // ZIMRA requires the real National Harmonized System code on every
          // line for VAT payers (RCPT047/048) — '00000000' is only the
          // no-code fallback.
          hsCode: (item.hsCode || '00000000').slice(0, 8),
        }
      }),
      payments: Array.isArray(receiptInput.payments) && receiptInput.payments.length > 0
        ? receiptInput.payments.map((p: { method?: string; amount?: number }) => ({
            moneyType: MONEY_TYPE_MAP[p.method || ''] || 'Cash',
            amount: amountSign * Math.abs(Number(p.amount) || 0),
          }))
        : [{
            moneyType: MONEY_TYPE_MAP[receiptInput.paymentMethod] || 'Cash',
            amount: amountSign * Math.abs(Number(receiptInput.total) || 0),
          }],
      ...(receiptInput.notes ? { notes: receiptInput.notes } : {}),
      ...(isCreditDebit ? {
        creditDebitNote: {
          deviceID: receiptInput.creditDebitNote?.deviceID ?? cfg.device_id,
          fiscalDayNo: receiptInput.creditDebitNote?.fiscalDayNo ?? null,
          receiptGlobalNo: receiptInput.creditDebitNote?.receiptGlobalNo ?? null,
        },
      } : {}),
      ...(receiptInput.buyerData ? { buyer: receiptInput.buyerData } : {}),
      })
    } catch (e) {
      return json({ error: (e as Error).message }, 400)
    }

    // ── Sign + submit (or journal) ─────────────────────────────────────────
    // FIFO discipline first: anything already journaled flushes before this
    // receipt — the hash chain is sequential by law.
    let flushWarning: string | null = null
    const preFlush = await queue.flush().catch((e: unknown) => {
      flushWarning = `offline queue flush error: ${(e as Error).message}`
      return { submitted: [], remaining: -1, error: e }
    })
    if (preFlush.remaining > 0) {
      flushWarning = `${preFlush.remaining} earlier offline receipt(s) still unsent — this receipt joins the queue behind them`
    }

    // deno-lint-ignore no-explicit-any
    let prepared: any
    // deno-lint-ignore no-explicit-any
    let submitted: any = null
    let queued = false
    let fdmsError: string | null = null

    // Cashier identity + print form ride on the receipt as un-signed extra
    // fields — the canonical string never covered them in the legacy client
    // either, so injecting post-signing is byte-identical on the wire. Must
    // happen before submitPrepared/journal-serialize below consume it.
    const injectExtras = () => {
      if (receiptInput.username) prepared.receipt.username = receiptInput.username
      if (receiptInput.userNameSurname) prepared.receipt.userNameSurname = receiptInput.userNameSurname
      if (receiptInput.receiptPrintForm) prepared.receipt.receiptPrintForm = receiptInput.receiptPrintForm
    }

    if (preFlush.remaining !== 0) {
      // Offline or earlier receipts stuck — number/sign now, deliver later.
      // The QR and global number are real and final even before FDMS accepts.
      // Manual take(): sign → inject extras → journal append BEFORE advancing
      // device state (a crash between the two is caught up on next load —
      // never a reused or skipped number). queue.enqueue() can't be used
      // here because it serializes into the journal before extras attach.
      prepared = await device.signReceipt(sdkInput)
      injectExtras()
      await journal.append(JSON.stringify(prepared))
      await device.applyPrepared(prepared)
      queued = true
    } else {
      prepared = await device.signReceipt(sdkInput)
      injectExtras()
      try {
        submitted = await device.submitPrepared(prepared)
      } catch (e) {
        // Two queueable failures: the network dropped (FDMS may or may not
        // have the receipt — the journaled copy is the same signed bytes, and
        // flush's marker check reconciles instead of duplicating), or an
        // earlier crashed submit is still unresolved, which blocks ALL new
        // submits until connectivity lets reconcile() settle it — ordering
        // forbids jumping ahead, so behind the journal is the only legal place.
        const pendingBlock = (e as Error).name === 'PendingSubmitError'
          || /pending/i.test((e as Error).message || '')
        if (isNetworkError(e) || pendingBlock) {
          // The journal takes ownership of the receipt (the documented
          // discardPending case). Append BEFORE advancing state — a crash
          // between the two is caught up on the next load, never a reused
          // or skipped number.
          if (isNetworkError(e)) await device.discardPending()
          await journal.append(JSON.stringify(prepared))
          await device.applyPrepared(prepared)
          queued = true
          fdmsError = pendingBlock && !isNetworkError(e)
            ? 'An earlier receipt submission is unresolved — this receipt is queued behind it pending FDMS reconciliation'
            : 'FDMS unreachable — receipt queued for delivery within the 72h grace window'
        } else {
          throw e
        }
      }
    }

    const receipt = prepared.receipt
    const validationErrors = submitted?.response?.validationErrors
    if (Array.isArray(validationErrors) && validationErrors.length) {
      fdmsError = `FDMS validation: ${JSON.stringify(validationErrors)}`
    }
    const fdmsSuccess = !!submitted
    const qrData = device.qrData(prepared) || null

    // document_id/order_id must belong to THIS tenant — unmatched ids are
    // dropped, not rejected (non-critical linkage fields).
    let validDocumentId: string | null = null
    if (document_id) {
      const { data: docRow } = await supabase
        .from('documents').select('id').eq('id', document_id).eq('tenant_id', tenant_id).maybeSingle()
      validDocumentId = docRow?.id ?? null
    }
    let validOrderId: string | null = null
    if (order_id) {
      const { data: orderRow } = await supabase
        .from('orders').select('id').eq('id', order_id).eq('tenant_id', tenant_id).maybeSingle()
      validOrderId = orderRow?.id ?? null
    }

    // ── Receipt ledger — audit trail + close-day counter source ────────────
    // fdms_submitted distinguishes what FDMS accepted from what's still
    // queued: close-day counters are built from accepted rows only.
    const dayNoForLedger = autoDayNo ?? localState?.fiscalDayNo ?? cfg.fiscal_day_no
    const round2 = (v: number) => Math.round(v * 100) / 100
    const { error: ledgerErr } = await supabase
      .from('fiscal_receipts')
      .insert({
        tenant_id:          tenant_id,
        fiscal_day_no:      dayNoForLedger,
        receipt_type:       receiptType,
        receipt_global_no:  receipt.receiptGlobalNo,
        receipt_counter:    receipt.receiptCounter,
        receipt_date:       new Date().toISOString(),
        receipt_currency:   receipt.receiptCurrency,
        invoice_no:         receipt.invoiceNo,
        receipt_total:      round2(receipt.receiptTotal),
        receipt_taxes:      receipt.receiptTaxes.map((t: { taxID: number; taxPercent?: number | null; taxAmount: number; salesAmountWithTax: number; taxCode?: string }) => ({
          taxID: t.taxID,
          ...(t.taxPercent != null ? { taxPercent: t.taxPercent } : {}),
          ...(t.taxCode ? { taxCode: t.taxCode } : {}),
          taxAmount: round2(t.taxAmount),
          salesAmountWithTax: round2(t.salesAmountWithTax),
        })),
        receipt_payments:   receipt.receiptPayments.map((p: { moneyTypeCode: string; paymentAmount: number }) => ({
          moneyTypeCode: p.moneyTypeCode,
          paymentAmount: round2(p.paymentAmount),
        })),
        fdms_submitted:     fdmsSuccess,
        fdms_receipt_id:    typeof submitted?.response?.receiptID === 'number' ? submitted.response.receiptID : null,
        fdms_validation_errors: validationErrors?.length ? validationErrors : null,
        status:             fdmsSuccess ? (validationErrors?.length ? 'flagged' : 'submitted') : (queued ? 'queued' : 'local_only'),
        error:              fdmsError,
        qr_url:             qrData,
        device_hash:        receipt.receiptDeviceSignature.hash,
        validation_errors:  validationErrors?.length ? validationErrors : [],
        ...(document_id ? { document_id: validDocumentId } : {}),
        ...(order_id ? { order_id: validOrderId } : {}),
      })
    if (ledgerErr) console.error('fiscal_receipts insert failed:', ledgerErr.message)

    // Stamp the POS order with its fiscal receipt identity.
    if (validOrderId) {
      const { error: stampErr } = await supabase
        .from('orders')
        .update({
          fiscal_receipt_no:      receipt.invoiceNo,
          is_fiscalised:          fdmsSuccess || queued,
          fdms_receipt_global_no: receipt.receiptGlobalNo,
          fdms_fiscal_day_no:     dayNoForLedger,
        })
        .eq('id', validOrderId)
      if (stampErr) console.error('order fiscal stamp failed:', stampErr.message)
    }

    await mirrorFiscalStatus(supabase, tenant_id, {
      lastReceiptGlobalNo: receipt.receiptGlobalNo,
      ...(autoDayNo != null ? { fiscalDayNo: autoDayNo } : {}),
    })

    const warning = [dayWarning, flushWarning, fdmsError].filter(Boolean).join('; ') || null

    return json({
      success:         fdmsSuccess && !validationErrors?.length,
      queued,
      receiptGlobalNo: receipt.receiptGlobalNo,
      receiptCounter:  receipt.receiptCounter,
      receiptQrUrl:    qrData,
      fdmsHash:        receipt.receiptDeviceSignature.hash,
      ...(autoDayNo != null ? { fiscalDayOpened: true, fiscalDayNo: autoDayNo } : {}),
      ...(warning ? { warning } : {}),
    })

  } catch (err: unknown) {
    return json({ error: (err as Error).message }, 500)
  } finally {
    if (mutexTenant) {
      const supabase = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      )
      await releaseFiscalMutex(supabase, mutexTenant, mutexOwner)
    }
  }
})
