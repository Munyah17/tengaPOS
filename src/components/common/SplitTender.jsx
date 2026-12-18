// Split-tender legs editor — shared by POS checkout and the Bar Mode
// close-tab modal. Legs are [{method, amount}]; process_checkout validates
// they sum to the sale total and writes one transactions row per leg, so
// per-method reports and the cash-up stay exact.
import { Plus, X } from 'lucide-react'
import { PAYMENT_METHODS } from '@/utils/constants'
import { splitError, splitTotal } from '@/lib/splitTender'

export default function SplitTender({ legs, onChange, total, fmt }) {
  const setLeg = (i, patch) => onChange(legs.map((l, idx) => (idx === i ? { ...l, ...patch } : l)))
  const removeLeg = (i) => onChange(legs.filter((_, idx) => idx !== i))
  const remaining = Math.max(0, Number(total) - splitTotal(legs))
  const err = splitError(legs, total)

  return (
    <div className="space-y-2">
      {legs.map((leg, i) => (
        <div key={i} className="flex items-center gap-2">
          <select
            value={leg.method}
            onChange={(e) => setLeg(i, { method: e.target.value })}
            className="flex-1 rounded-xl border border-slate-200 bg-white px-2 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          >
            {PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <input
            type="number"
            min="0"
            step="0.01"
            value={leg.amount}
            onChange={(e) => setLeg(i, { amount: e.target.value })}
            placeholder="0.00"
            className="w-24 rounded-xl border border-slate-200 bg-white px-2 py-2 text-right text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
          {legs.length > 2 && (
            <button type="button" onClick={() => removeLeg(i)} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ))}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => onChange([...legs, { method: 'cash', amount: remaining > 0 ? remaining.toFixed(2) : '' }])}
          className="flex items-center gap-1 text-xs font-semibold text-violet-600 hover:underline dark:text-violet-400"
        >
          <Plus className="h-3.5 w-3.5" /> Add leg{remaining > 0 ? ` (${fmt(remaining)})` : ''}
        </button>
        {remaining > 0.004 && (
          <button
            type="button"
            onClick={() => {
              // Dump the remainder into the last leg — the common case is
              // "X on EcoCash, the rest cash".
              const last = legs.length - 1
              setLeg(last, { amount: (Number(legs[last].amount) + remaining).toFixed(2) })
            }}
            className="text-xs font-semibold text-slate-500 hover:underline"
          >
            Rest on last leg
          </button>
        )}
      </div>
      {err && <p className="text-xs font-semibold text-red-500">{err}</p>}
    </div>
  )
}
