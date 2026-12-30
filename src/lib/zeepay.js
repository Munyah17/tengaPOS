import { supabase } from '@/lib/supabase'

/**
 * Initiates a ZeePay payment session.
 * The API key never leaves the server (edge function reads it from tenants).
 *
 * Hosted mode (default): returns { mode:'hosted', checkoutUrl } -> redirect.
 * EcoCash PIN push: pass { customerPhone, method:'ecocash' } -> returns
 * { mode:'direct', instructions } and the handset gets the approval prompt;
 * poll zeepay-poll-status for the outcome.
 *
 * @returns {{ reference, sessionId, mode, checkoutUrl?, instructions? }}
 */
export async function initiateZeePayCheckout({ tenantId, amount, items, customerPhone = null, method = null }) {
  const returnUrl = `${window.location.origin}/app/payment/return`

  const { data, error } = await supabase.functions.invoke('zeepay-initiate', {
    body: {
      tenant_id:  tenantId,
      amount:     Number(amount).toFixed(2),
      // Same rich cart payload as paynow -- order_data is what
      // approve_payment_session books the sale from.
      items:      items.map((i) => ({
        product_id:    i.id || i.product_id || null,
        name:          i.name,
        qty:           i.quantity || i.qty || 1,
        price:         i.price,
        sku:           i.sku || null,
        discount:      i.itemDiscount || i.discount || 0,
        pour_variant:  i.pourVariant?.label || i.pour_variant || null,
        pack:          i.pack ? 'true' : 'false',
        vat_treatment: i.vat_treatment || null,
      })),
      return_url:      returnUrl,
      customer_phone:  customerPhone,
      method,
    },
  })

  if (error) {
    let msg = error.message || 'Edge function error'
    try {
      const ctx = await error.context?.json()
      if (ctx?.error) msg = ctx.error
    } catch { /* keep default */ }
    throw new Error(msg)
  }
  if (data?.error) throw new Error(data.error)
  if (data?.mode === 'hosted' && !data?.checkoutUrl) throw new Error('No checkout URL returned from ZeePay')

  return data
}
