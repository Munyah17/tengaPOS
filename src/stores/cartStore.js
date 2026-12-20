import { create } from 'zustand'
import { happyHourPrice } from '@/lib/happyHour'

// Hardware Mode bulk/trade pricing: price_tiers is [{ min_qty, price }] on
// the product, highest qualifying tier wins. basePrice is the item's normal
// (untiered) price, kept alongside so re-evaluating on every quantity change
// never compounds off an already-discounted price. Products with no tiers
// (every non-Hardware-Mode tenant) always resolve straight back to basePrice.
export function tieredUnitPrice(basePrice, tiers, qty) {
  if (!Array.isArray(tiers) || tiers.length === 0) return basePrice
  let price = basePrice
  for (const tier of tiers) {
    if (qty >= tier.min_qty && tier.price < price) price = tier.price
  }
  return price
}

// Bar Mode: on top of tier resolution an active happy-hour rule can drop the
// unit price further. process_checkout reprices the same way server-side, so
// the cart must mirror it exactly or the total-integrity check rejects the
// sale. item carries the product's own fields (id, category_id) because cart
// items are {...product} spreads.
function effectiveUnitPrice(item, qty, vip = false) {
  // Bar Mode pour-variant lines are their own SKU server-side: the variant
  // price is resolved last in process_checkout and bypasses tier/happy-
  // hour/VIP pricing entirely, so the cart must not reprice them either.
  if (item.pourVariant) return item.basePrice ?? item.price
  // Wholesale: a pack line prices at the pack rate (list pack_price wins
  // when the trade customer's price list has one — the server resolves it
  // the same way, after every other step).
  if (item.pack) return item.listPrice ?? item.basePrice
  // Wholesale trade price list: the contract price overrides tiers/happy
  // hour outright — mirrors the price_list_items lookup in process_checkout.
  if (item.listPrice != null) return item.listPrice
  const tiered = tieredUnitPrice(item.basePrice ?? item.price, item.price_tiers, qty)
  let resolved = happyHourPrice(item, tiered) ?? tiered
  // VIP/member price (Bar Mode): wins only when it undercuts everything
  // resolved so far — mirrors the server's post-HH vip_price check.
  const vipPrice = item.vip_price != null ? Number(item.vip_price) : null
  if (vip && vipPrice != null && vipPrice < resolved) resolved = vipPrice
  return resolved
}

export const useCartStore = create((set, get) => ({
  items: [],
  paymentMethod: 'cash',
  discount: 0,
  discountType: 'percent', // 'percent' | 'fixed'
  // Set once a manager authorizes a >10% discount (see POS.jsx's
  // authorization modal + authorize_discount_override RPC) -- consumed
  // server-side by process_checkout, cleared on every cart change so a
  // stale id from a previous sale can never carry over to this one.
  discountAuthId: null,
  customerId: null,
  orderType: 'counter',
  // Set when a Workshop job card is sent to POS to be paid out, after
  // checkout succeeds, POS.jsx uses this to mark that job card completed
  // and link it to the resulting order, then clears it.
  sourceJobCardId: null,
  // VAT is INCLUSIVE: the shelf price already contains VAT.
  // Set per tenant from their settings (vat_enabled / vat_rate).
  vatEnabled: true,
  vatRate: 15.5,

  // Bar Mode member pricing for this sale — mirrors what the server does
  // when customer_details.is_vip reaches process_checkout, so the cart
  // total stays identical to the server's gross.
  vipMode: false,

  // Wholesale Mode: the trade customer on this sale + their price list's
  // per-product overrides (product_id → {price, pack_price}), and whether
  // this checkout goes on their account instead of being tendered.
  tradeCustomer: null,
  priceListItems: {},
  accountSale: false,

  setVatConfig: (enabled, rate) =>
    set({ vatEnabled: enabled !== false, vatRate: Number(rate) || 15.5 }),

  // pourVariant (Bar Mode): one entry of the product's pour_variants, e.g.
  // {label:'Tot', price:2, deplete_product_id, deplete_qty}. Variant lines
  // of the same product stack separately — lineKey distinguishes them from
  // the full-price line and from each other.
  // pack (Wholesale): {size, label} — one line sells `size` base units at
  // the pack price; stock caps count packs, not units.
  addItem: (product, pourVariant = null, pack = null) =>
    set((state) => {
      const lineKey = pourVariant ? `${product.id}::${pourVariant.label}` : pack ? `${product.id}::pack` : product.id
      const existing = state.items.find((i) => (i.lineKey ?? i.id) === lineKey)
      // Service products hold no stock (stock_qty is 0 by convention) — the
      // stock cap must not apply or they can never be rung up. Bar Mode
      // recipe cocktails ride on this: the cocktail is the service, its
      // product_recipes components carry the real stock. Pour variants are
      // the same shape — the linked bottle/keg is drained server-side, so
      // the placeholder's own stock can't gate the line.
      const isService = pourVariant != null || product.is_service === true || existing?.is_service === true
      const stock = isService ? null : (product.stock ?? existing?.stock)
      // A pack line's stock unit is the pack: 25 units in a case of 24 = 1 case.
      const cap = pack && stock != null && stock !== 999 ? Math.floor(stock / pack.size) : stock
      if (existing) {
        // Never let the cart exceed available stock
        if (cap != null && existing.quantity + 1 > cap) {
          return state
        }
        const qty = existing.quantity + 1
        return {
          items: state.items.map((i) =>
            (i.lineKey ?? i.id) === lineKey ? { ...i, quantity: qty, price: effectiveUnitPrice(i, qty, state.vipMode) } : i
          ),
        }
      }
      if (cap != null && cap < 1) {
        return state
      }
      const listEntry = state.priceListItems?.[product.id]
      const line = pourVariant
        ? {
            ...product,
            lineKey,
            pourVariant,
            name: `${product.name} · ${pourVariant.label}`,
            basePrice: Number(pourVariant.price) || 0,
            quantity: 1,
            itemDiscount: 0,
            price: Number(pourVariant.price) || 0,
          }
        : pack
          ? {
              ...product,
              lineKey,
              pack,
              name: `${product.name} · ${pack.label || 'Pack'} of ${pack.size}`,
              basePrice: Number(product.pack_price) || (Number(product.price) * pack.size),
              listPrice: listEntry?.pack_price ?? null,
              quantity: 1,
              itemDiscount: 0,
            }
          : {
              ...product,
              basePrice: product.price,
              listPrice: listEntry?.price ?? null,
              quantity: 1,
              itemDiscount: 0,
            }
      line.price = effectiveUnitPrice(line, 1, state.vipMode)
      return { items: [...state.items, line] }
    }),

  // lineKey, not id — two pour-variant lines can share one product id.
  removeItem: (productId) =>
    set((state) => ({ items: state.items.filter((i) => (i.lineKey ?? i.id) !== productId) })),

  // Returns the quantity actually applied (may be less than requested if
  // capped by stock) so callers can tell the difference between "typing
  // didn't work" and "capped, here's why" instead of silently truncating.
  updateQuantity: (productId, quantity) => {
    let applied = quantity
    set((state) => ({
      items: state.items.map((i) => {
        if ((i.lineKey ?? i.id) !== productId) return i
        let q = Math.max(0, quantity)
        // Cap at available stock (services and pour variants hold none — see addItem)
        if (!i.is_service && !i.pourVariant && i.stock != null && i.stock !== 999) {
          const stockCap = i.pack ? Math.floor(i.stock / i.pack.size) : i.stock
          if (q > stockCap) q = stockCap
        }
        applied = q
        return { ...i, quantity: q, price: effectiveUnitPrice(i, q, state.vipMode) }
      }).filter((i) => i.quantity > 0),
    }))
    return applied
  },

  // Re-run pricing on every line — POS calls this on an interval so prices
  // flip the moment a happy-hour window opens or closes (the evaluation is
  // against "now"; nothing else re-derives price once an item sits in cart).
  repriceHappyHour: () =>
    set((state) => ({
      items: state.items.map((i) => ({ ...i, price: effectiveUnitPrice(i, i.quantity, state.vipMode) })),
    })),

  // Toggle member pricing and reprice every line immediately — the flag
  // itself is what saveCheckout sends as customer_details.is_vip.
  setVipMode: (vipMode) =>
    set((state) => ({
      vipMode,
      items: state.items.map((i) => ({ ...i, price: effectiveUnitPrice(i, i.quantity, vipMode) })),
    })),

  // Wholesale: set/clear the trade customer and apply their price list to
  // every line. listItems = price_list_items rows for the customer's list;
  // a product missing from the list simply reverts to catalogue pricing.
  setTradeCustomer: (customer, listItems = []) => {
    const map = {}
    for (const i of listItems) map[i.product_id] = { price: i.price, pack_price: i.pack_price }
    set((state) => ({
      tradeCustomer: customer,
      priceListItems: map,
      // An account sale with no customer attached is meaningless — the
      // server rejects it too (needs customer_id for the ledger).
      accountSale: customer ? state.accountSale : false,
      items: state.items.map((i) => {
        const entry = map[i.id]
        const next = { ...i, listPrice: i.pack ? (entry?.pack_price ?? null) : (entry?.price ?? null) }
        return { ...next, price: effectiveUnitPrice(next, next.quantity, state.vipMode) }
      }),
    }))
  },

  setAccountSale: (accountSale) => set({ accountSale }),

  setItemDiscount: (productId, discount) =>
    set((state) => ({
      items: state.items.map((i) =>
        (i.lineKey ?? i.id) === productId ? { ...i, itemDiscount: discount } : i
      ),
      discountAuthId: null,
    })),

  setPaymentMethod: (method) => set({ paymentMethod: method }),
  setOrderType: (orderType) => set({ orderType }),
  // Any discount change invalidates a previously-authorized override --
  // it was only ever valid for the % it was granted for.
  setDiscount: (discount) => set({ discount, discountAuthId: null }),
  setDiscountType: (discountType) => set({ discountType, discount: 0, discountAuthId: null }),
  setDiscountAuthId: (discountAuthId) => set({ discountAuthId }),
  setCustomerId: (customerId) => set({ customerId }),

  // Product lines only, after discounts — Bar Mode returnable-bottle
  // deposits are deliberately EXCLUDED: a discount on a drink can never
  // discount the deposit the patron gets back, and the deposit carries no
  // VAT (it's a liability, not a sale). getTotal() adds them back on top.
  getProductsTotal: () => {
    const { items, discount, discountType } = get()
    const gross = items.reduce(
      (sum, item) => sum + item.price * item.quantity * (1 - (item.itemDiscount || 0) / 100),
      0
    )
    if (discountType === 'fixed') return Math.max(0, gross - discount)
    return gross * (1 - discount / 100)
  },

  // Returnable deposits held on this sale (products.deposit_amount flows
  // through on the item's raw product row) — charged, refunded on return.
  // Pour-variant lines carry no deposit: a poured tot has no bottle to give
  // back — the server zeroes it the same way.
  getDepositsTotal: () => {
    const { items } = get()
    return items.reduce((s, i) => s + (i.pourVariant ? 0 : (Number(i.deposit_amount) || 0)) * i.quantity, 0)
  },

  // Total the customer pays: discounted products + untouched deposits.
  getTotal: () => get().getProductsTotal() + get().getDepositsTotal(),

  // VAT portion INCLUDED in the total: total × r / (100 + r), but only for
  // the share of the cart that's actually standard-rated. Zero-rated and
  // exempt products (a per-product setting, not a blanket on/off) contribute
  // no VAT at all, matching how VAT actually works (these are legally
  // distinct from "standard-rated" under the VAT Act, not just "off").
  getTax: () => {
    const { vatEnabled, vatRate, items } = get()
    if (!vatEnabled) return 0

    const lineTotal = (item) => item.price * item.quantity * (1 - (item.itemDiscount || 0) / 100)
    const grossAll = items.reduce((s, i) => s + lineTotal(i), 0)
    if (grossAll === 0) return 0

    const grossTaxable = items.reduce((s, i) => {
      if (i.vat_treatment === 'zero_rated' || i.vat_treatment === 'exempt') return s
      return s + lineTotal(i)
    }, 0)
    if (grossTaxable === 0) return 0

    // A cart-level discount applies to the whole basket, prorate it across
    // the taxable and non-taxable shares by their portion of the gross total.
    // Deposits stay out of both sides — they're never taxed.
    const productTotal = get().getProductsTotal()
    const taxableShare = grossTaxable / grossAll
    const taxableAfterDiscount = productTotal * taxableShare

    return taxableAfterDiscount * (vatRate / (100 + vatRate))
  },

  // Net (ex-VAT) portion of the total
  getSubtotal: () => {
    return get().getTotal() - get().getTax()
  },

  // Customer pays exactly the shelf-price total, VAT is inside it
  getGrandTotal: () => {
    return get().getTotal()
  },

  // Client-side estimate only, used to decide whether to show the manager
  // authorization modal before checkout is even attempted -- the server
  // (process_checkout) computes and enforces the real number from trusted
  // product prices regardless of what this returns.
  getEffectiveDiscountPct: () => {
    const { items } = get()
    const gross = items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    if (gross <= 0) return 0
    return Math.max(0, ((gross - get().getProductsTotal()) / gross) * 100)
  },

  clearCart: () => set({ items: [], discount: 0, discountType: 'percent', discountAuthId: null, customerId: null, orderType: 'counter', sourceJobCardId: null, vipMode: false, tradeCustomer: null, priceListItems: {}, accountSale: false }),
}))
