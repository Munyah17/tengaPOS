import { supabase } from '@/lib/supabase'

/**
 * Initiates a Paynow hosted checkout session.
 * The integration key never leaves the server (edge function reads it from DB).
 *
 * @returns {{ reference, browserUrl, sessionId }}
 */
export async function initiatePaynowCheckout({ tenantId, amount, items }) {
  const returnUrl = `${window.location.origin}/app/payment/return`

  const { data, error } = await supabase.functions.invoke('paynow-initiate', {
    body: {
      tenant_id:  tenantId,
      amount:     Number(amount).toFixed(2),
      // order_data is what approve_payment_session books the sale from, so
      // product_id and the pricing fields have to survive the round-trip --
      // without them a paid session can only be booked as a bare receipt
      // and the stock never moves.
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
      return_url: returnUrl,
    },
  })

  if (error) {
    // supabase-js hides the real error body behind "non-2xx status code", unwrap it
    let msg = error.message || 'Edge function error'
    try {
      const ctx = await error.context?.json()
      if (ctx?.error) msg = ctx.error
    } catch { /* keep default */ }
    throw new Error(msg)
  }
  if (data?.error) throw new Error(data.error)
  if (!data?.browserUrl) throw new Error('No checkout URL returned from Paynow')

  return data
}
