import { useState } from 'react'
import { Search } from 'lucide-react'

/**
 * Shared add-on entitlement table for Super Admin request pages
 * (Fiscalisation, Accounting & ERP, AI Insights, VAT, …). Replaces the
 * old "Select business" dropdown + active-only list: shows EVERY tenant,
 * searchable, with an unambiguous Activate/Suspend switch per row so the
 * current state is visible at a glance (the Suspend-only button was the
 * cause of an accidental suspension).
 *
 * Props:
 *  tenants      rows with at least { id, name, features } (+ expiry column if expiryKey given)
 *  featureKey   key inside tenant.features, e.g. 'fiscalisation'
 *  expiryKey    tenant column holding the expiry timestamp, e.g. 'fiscal_expires_at' (null = no expiry)
 *  periods      [{ key, months, label }] activation period options (null = no period pick, e.g. VAT)
 *  label        human add-on name for confirm/copy, e.g. 'ZIMRA Fiscalisation'
 *  onActivate   (tenant, months|null) => Promise
 *  onSuspend    (tenant) => Promise
 *  working      disables switches while a mutation is in flight
 */
export default function AddonTenantTable({
  tenants, featureKey, expiryKey = null, periods = null, label,
  onActivate, onSuspend, working = false,
}) {
  const [query, setQuery] = useState('')
  const [periodById, setPeriodById] = useState({})

  const q = query.trim().toLowerCase()
  const rows = tenants
    .map((t) => ({
      tenant: t,
      active: t.features?.[featureKey] === true,
      expires: expiryKey ? t[expiryKey] : null,
    }))
    .filter(({ tenant }) => !q || tenant.name?.toLowerCase().includes(q))
    .sort((a, b) => Number(b.active) - Number(a.active) || a.tenant.name.localeCompare(b.tenant.name))

  const activeCount = rows.filter((r) => r.active).length

  const expiryText = (iso) => {
    if (!iso) return { text: '—', warn: false }
    const days = Math.ceil((new Date(iso) - Date.now()) / 86400000)
    const date = new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    if (days < 0) return { text: `Expired ${date}`, warn: true }
    if (days <= 7) return { text: `${date} (${days}d left)`, warn: true }
    return { text: date, warn: false }
  }

  const toggle = (row) => {
    if (working) return
    if (row.active) {
      if (!window.confirm(`Suspend ${label} for ${row.tenant.name}? They lose access immediately.`)) return
      onSuspend(row.tenant)
    } else {
      const months = periods ? (periods.find((p) => p.key === (periodById[row.tenant.id] || periods[0].key))?.months ?? periods[0].months) : null
      onActivate(row.tenant, months)
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold text-slate-900 dark:text-white">
          All Businesses <span className="text-sm font-normal text-slate-400">({activeCount} active / {tenants.length})</span>
        </h2>
        <div className="relative w-full sm:w-64">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type to find a business…"
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white"
          />
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">No businesses match "{query}"</p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-100 dark:border-white/5">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-400 dark:border-white/5 dark:bg-white/5">
                <th className="px-4 py-2.5">Business</th>
                <th className="px-4 py-2.5">Status</th>
                {expiryKey && <th className="px-4 py-2.5">Renews / Expires</th>}
                {periods && <th className="px-4 py-2.5">Period</th>}
                <th className="px-4 py-2.5 text-right">Add-on</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const exp = expiryText(row.expires)
                return (
                  <tr key={row.tenant.id} className="border-b border-slate-50 last:border-0 hover:bg-slate-50/60 dark:border-white/5 dark:hover:bg-white/5">
                    <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">{row.tenant.name}</td>
                    <td className="px-4 py-2.5">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                        row.active ? 'bg-green-500/15 text-green-600 dark:text-green-400' : 'bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-400'
                      }`}>
                        {row.active ? 'Active' : 'Off'}
                      </span>
                    </td>
                    {expiryKey && (
                      <td className={`px-4 py-2.5 text-xs ${exp.warn ? 'font-semibold text-amber-500' : 'text-slate-500'}`}>
                        {row.active ? exp.text : '—'}
                      </td>
                    )}
                    {periods && (
                      <td className="px-4 py-2.5">
                        {row.active ? (
                          <span className="text-xs text-slate-400">—</span>
                        ) : (
                          <select
                            value={periodById[row.tenant.id] || periods[0].key}
                            onChange={(e) => setPeriodById((p) => ({ ...p, [row.tenant.id]: e.target.value }))}
                            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:outline-none dark:border-white/10 dark:bg-slate-800 dark:text-slate-200"
                          >
                            {periods.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                          </select>
                        )}
                      </td>
                    )}
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => toggle(row)}
                        disabled={working}
                        title={row.active ? `Active — click to suspend ${label}` : `Off — click to activate ${label}`}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-50 ${
                          row.active ? 'bg-green-500' : 'bg-slate-300 dark:bg-slate-600'
                        }`}
                      >
                        <span
                          className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                            row.active ? 'translate-x-5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
