// Split-tender leg math — shared by SplitTender.jsx, POS checkout and the
// Bar Mode close-tab modal. process_checkout validates the same sum
// server-side; this is the client-side pre-check.
export function splitTotal(legs) {
  return (legs || []).reduce((s, l) => s + (Number(l.amount) || 0), 0)
}

/** null when valid, otherwise the message to show. */
export function splitError(legs, total) {
  const valid = (legs || []).filter((l) => Number(l.amount) > 0)
  if (valid.length < 2) return 'A split needs at least two legs'
  if (Math.abs(splitTotal(valid) - Number(total)) > 0.011) {
    return `Legs add to ${splitTotal(valid).toFixed(2)} — the bill is ${Number(total).toFixed(2)}`
  }
  return null
}
