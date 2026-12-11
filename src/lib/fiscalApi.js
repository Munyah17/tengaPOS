/**
 * ZIMRA Fiscal Device Management System (FDMS) API service layer.
 *
 * Architecture: All ZIMRA API calls go through Supabase Edge Functions.
 * The device certificate (mTLS) is stored server-side only, never exposed to the browser.
 * Each call passes tenant_id so the edge function loads the right vendor credentials from DB.
 * Edge Function URL pattern: /functions/v1/zimra-{action}
 */

import { supabase } from '@/lib/supabase'

async function callEdgeFunction(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    // Non-2xx: the function's JSON error body lives on error.context -
    // surface it so ZIMRA/validation errors reach the user instead of
    // the generic "Edge Function returned a non-2xx status code".
    let msg = error.message
    try {
      const ctx = await error.context?.json()
      if (ctx?.error) msg = ctx.error
      else if (ctx?.message) msg = ctx.message
    } catch { /* non-JSON body, keep the generic message */ }
    throw new Error(msg)
  }
  // Some functions report failure in a 200 body (e.g. zimra-ping), so the
  // HTTP status alone isn't a reliable success signal.
  if (data?.error) throw new Error(data.error)
  return data
}

export async function verifyTaxpayer({ tenantId, activationKey, deviceSerialNo }) {
  return callEdgeFunction('zimra-verify-taxpayer', {
    tenant_id: tenantId,
    activation_key: activationKey,
    device_serial_no: deviceSerialNo,
  })
}

export async function issueCertificate({ tenantId, deviceID }) {
  return callEdgeFunction('zimra-issue-certificate', { tenant_id: tenantId, deviceID })
}

export async function getDeviceConfig({ tenantId, deviceID }) {
  return callEdgeFunction('zimra-get-config', { tenant_id: tenantId, deviceID })
}

export async function getDeviceStatus({ tenantId, deviceID }) {
  return callEdgeFunction('zimra-get-status', { tenant_id: tenantId, deviceID })
}

export async function pingDevice({ tenantId, deviceID }) {
  return callEdgeFunction('zimra-ping', { tenant_id: tenantId, deviceID })
}

export async function openFiscalDay({ tenantId, deviceID, fiscalDayNo }) {
  return callEdgeFunction('zimra-open-day', { tenant_id: tenantId, deviceID, fiscalDayNo })
}

export async function submitReceipt({ tenantId, deviceID, receipt }) {
  return callEdgeFunction('zimra-submit-receipt', { tenant_id: tenantId, deviceID, receipt })
}

export async function closeFiscalDay({ tenantId, deviceID, fiscalDayNo, counters }) {
  return callEdgeFunction('zimra-close-day', { tenant_id: tenantId, deviceID, fiscalDayNo, counters })
}

export async function registerDevice({ tenantId, activationKey }) {
  return callEdgeFunction('zimra-register-device', {
    tenant_id: tenantId,
    activation_key: activationKey,
  })
}

/**
 * Fiscalise a formal invoice document — a real ZIMRA receipt issued at the
 * invoice's tax point (when it leaves 'draft'), exactly like a POS sale.
 * Sends document_id so the fiscal_receipts ledger links back to the doc,
 * then stamps fiscalised_at/global no/QR on the document row itself.
 *
 * Called fire-and-forget from the invoice lifecycle: it must never block or
 * fail a status change — a sale is not a ZIMRA error's hostage. When FDMS
 * is unreachable the receipt is still issued locally (counters consumed),
 * so the stamp is written on any non-error response.
 */
export async function fiscaliseDocument(doc, { tenantId, currency = 'USD', vatRate = 15.5, paymentMethod = null, username = null } = {}) {
  const items = (doc.items || []).map((it) => ({
    name: it.description || 'Item',
    // FDMS has no per-line discount field — the discounted unit price is
    // what the customer pays, so that is the fiscal line price.
    price: Math.round((Number(it.unit_price) || 0) * (1 - (Number(it.discount_pct) || 0) / 100) * 100) / 100,
    quantity: Number(it.qty) || 1,
    vatTreatment: doc.vat_enabled === false ? 'zero_rated' : 'standard',
  }))
  const data = await callEdgeFunction('zimra-submit-receipt', {
    tenant_id: tenantId,
    document_id: doc.id,
    receipt: {
      receiptNumber: doc.doc_number,
      items,
      subtotal: doc.subtotal,
      tax: doc.vat_amount,
      total: doc.total,
      // An unpaid invoice is a credit sale; paymentMethod overrides (e.g.
      // from invoice_payments) cover docs already settled.
      paymentMethod: paymentMethod || (doc.status === 'paid' ? 'cash' : 'credit'),
      date: new Date().toISOString(),
      vatRate: doc.vat_enabled === false ? 0 : vatRate,
      currency,
      notes: doc.notes || undefined,
      username: username || undefined,
    },
  })
  const { error: stampErr } = await supabase
    .from('documents')
    .update({
      fiscalised_at: new Date().toISOString(),
      fdms_receipt_global_no: data?.receiptGlobalNo ?? null,
      fiscal_qr_url: data?.receiptQrUrl || null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', doc.id)
    .is('fiscalised_at', null) // first-writer-wins: a racing double submit can't re-stamp
  if (stampErr) console.error('fiscal stamp update failed:', stampErr.message)
  return data
}
