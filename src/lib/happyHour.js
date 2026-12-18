// Happy hour pricing (Bar Mode) — CLIENT mirror of the server-side repricing
// inside process_checkout (supabase/migrations/1797300000_bar_mode.sql).
// The RPC is authoritative — it reprices every catalog line against
// happy_hour_rules; this module only exists so the POS shows the SAME price
// the server will charge, and so p_total matches the server's gross
// (mismatch → 'Total exceeds the priced value' → sale rejected).
//
// Rules are fetched by the page and stashed here so cartStore can reprice
// lines without prop drilling. Call setHappyHourRules() on load and on a
// refresh interval — the evaluation is always against "now", so a stale
// rule list is the only thing that can drift, not the clock.

let activeRules = []

export function setHappyHourRules(rules) {
  activeRules = Array.isArray(rules) ? rules : []
}
export function getHappyHourRules() {
  return activeRules
}

const isoDow = (d) => (d.getDay() === 0 ? 7 : d.getDay()) // JS 0=Sun → ISO 7

const toMins = (t) => {
  const [h, m] = String(t || '0:0').split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

export function ruleActiveNow(rule, now = new Date()) {
  if (!rule.is_active) return false
  const days = rule.days_of_week || [1, 2, 3, 4, 5, 6, 7]
  if (!days.includes(isoDow(now))) return false
  const t = now.getHours() * 60 + now.getMinutes()
  const s = toMins(rule.start_time)
  const e = toMins(rule.end_time)
  // Overnight windows (18:00–02:00) wrap past midnight.
  return e > s ? (t >= s && t < e) : (t >= s || t < e)
}

/**
 * Lowest matching ACTIVE rule price for a product, or null.
 * `tieredPrice` is the tier-resolved unit price — pct rules discount FROM it
 * (server applies discount_pct to the tier-resolved price, not shelf price).
 * A rule targets a product (product_id), a category (category_id), or every
 * item (both NULL). Lowest qualifying price wins, same as tier resolution.
 */
export function happyHourPrice(product, tieredPrice, { rules = activeRules, now = new Date(), branchId = null } = {}) {
  if (!product || tieredPrice == null) return null
  let best = null
  for (const r of rules) {
    if (!ruleActiveNow(r, now)) continue
    if (r.branch_id && branchId && r.branch_id !== branchId) continue
    const matches =
      r.product_id === product.id
      || (!r.product_id && !r.category_id)
      || (!r.product_id && r.category_id && r.category_id === product.category_id)
    if (!matches) continue
    const p = r.price != null ? Number(r.price) : tieredPrice * (1 - Number(r.discount_pct) / 100)
    if (best == null || p < best) best = p
  }
  return best != null && best < tieredPrice ? best : null
}

/** True while at least one rule could currently fire — drives the HH badge. */
export function anyRuleActiveNow(now = new Date()) {
  return activeRules.some((r) => ruleActiveNow(r, now))
}

/** Price a tab's items for display/close — mirrors cart math, HH applied. */
export function priceTabItems(tabItems, productsById, { vatEnabled = true, vatRate = 15.5, now = new Date(), branchId = null, vip = false } = {}) {
  const lines = tabItems.map((i) => {
    const product = productsById[i.product_id] || null
    const base = product ? Number(product.price) : 0
    const hh = product ? happyHourPrice(product, base, { now, branchId }) : null
    let unitPrice = hh ?? base
    // VIP/member list — mirrors the server's post-HH resolution: vip_price
    // wins only when it undercuts every price resolved so far.
    if (vip && product?.vip_price != null && Number(product.vip_price) < unitPrice) {
      unitPrice = Number(product.vip_price)
    }
    const qty = Number(i.qty)
    // Returnable deposit rides on top of the drink price — no VAT, no HH.
    const deposit = product ? Number(product.deposit_amount) || 0 : 0
    const taxable = product ? (product.vat_treatment !== 'zero_rated' && product.vat_treatment !== 'exempt') : true
    return { ...i, product, unitPrice, deposit, taxable, lineTotal: unitPrice * qty, depositTotal: deposit * qty }
  })
  const gross = lines.reduce((s, l) => s + l.lineTotal, 0)
  const deposits = lines.reduce((s, l) => s + l.depositTotal, 0)
  const taxableGross = lines.reduce((s, l) => s + (l.taxable ? l.lineTotal : 0), 0)
  const tax = vatEnabled ? taxableGross * (vatRate / (100 + vatRate)) : 0
  return { lines, total: gross + deposits, deposits, tax, subtotal: gross + deposits - tax }
}
