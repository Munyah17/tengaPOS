// ZIMRA FDMS receipt submission after a completed sale. Extracted from
// POS.jsx so every sale path fiscalises identically — POS checkout and
// Bar Mode tab-close/door-charge all funnel through here.
//
// Non-blocking by contract: the sale is already saved when this runs, so a
// fiscal failure is surfaced (warning field / thrown error) but never
// throws the sale away. The edge function auto-opens a fiscal day when the
// server proves none is open.
import { supabase } from '@/lib/supabase'
import { useFiscalStore } from '@/stores/fiscalStore'
import { useAuthStore } from '@/stores/authStore'

/**
 * @returns {{ fdmsQrUrl: string|null, fdmsGlobalNo: number|null, warning: string|null } | null}
 *          null when fiscalisation is off or the invoke itself failed to
 *          return data (caller already toasts on throw).
 */
export async function submitFiscalReceipt({
  tenant, receiptNumber, items, subtotal, tax, total, paymentMethod, payments,
  deposits, vatEnabled, vatRate, orderId,
}) {
  const fiscal = useFiscalStore.getState()
  if (!fiscal.isEnabled || !fiscal.isRegistered || !tenant?.id) return null

  const { data: fdmsData, error: fdmsErr } = await supabase.functions.invoke(
    'zimra-submit-receipt',
    {
      body: {
        tenant_id: tenant.id,
        // Links the fiscal_receipts ledger row + order stamp back to this
        // sale — without it receipts are untraceable in fiscal history.
        order_id: orderId,
        receipt: {
          receiptNumber,
          items: [
            ...items.map((i) => ({
              name: i.name, price: i.price, quantity: i.quantity ?? i.qty,
              hsCode: i.hs_code || null,
              vatTreatment: i.vat_treatment || 'standard',
            })),
            // Returnable deposits ride INSIDE the sale total but aren't a
            // line on the cart — FDMS reconciles ΣlineTotals to receiptTotal,
            // so they go up as one exempt synthetic line or the receipt
            // fails validation (and deposits carry no VAT anyway).
            ...(Number(deposits) > 0 ? [{
              name: 'Returnable deposits', price: Number(deposits), quantity: 1,
              hsCode: null, vatTreatment: 'exempt',
            }] : []),
          ],
          subtotal,
          tax,
          total,
          paymentMethod,
          // Split tender: [{method, amount}] — FDMS takes one receiptPayments
          // entry per leg instead of a single moneyType guess.
          payments: Array.isArray(payments) && payments.length > 0 ? payments : undefined,
          date: new Date().toISOString(),
          vatRate: vatEnabled ? vatRate : 0,
          currency: tenant?.currency || 'USD',
          // Cashier identity goes on the fiscal receipt (FDMS userName
          // field) — required for audit trail.
          username: useAuthStore.getState().profile?.username || useAuthStore.getState().profile?.name || null,
        },
      },
    },
  )
  if (fdmsErr || !fdmsData || fdmsData.error) return null

  const f = useFiscalStore.getState()
  f.incrementReceiptNo()
  if (fdmsData.fiscalDayOpened) f.setFiscalDayStatus('open', fdmsData.fiscalDayNo)
  if (fdmsData.fdmsHash) f.setLastReceiptHash(fdmsData.fdmsHash)

  return {
    fdmsQrUrl: fdmsData.receiptQrUrl || null,
    fdmsGlobalNo: fdmsData.receiptGlobalNo ?? null,
    warning: fdmsData.warning || null,
  }
}
