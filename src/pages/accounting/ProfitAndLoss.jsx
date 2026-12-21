import { useState, useEffect, useMemo } from 'react'
import { RefreshCw, Info } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import { DATE_PRESETS, getPresetRange } from '@/utils/dateRanges'
import { fetchProfitAndLoss, fetchBranches } from '@/lib/db'
import ExportMenu from '@/components/common/ExportMenu'
import { formatCurrency } from '@/utils/formatters'
import toast from 'react-hot-toast'

// Revenue = completed 'sale' legs net of 'refund'/'void' reversals (the
// transactions ledger, same feed as the dashboards). COGS is counted only
// for orders that actually produced sale legs -- open/parked tabs and
// uncosted orders never leak in. Expenses + petty-cash spend are opex.
function summarize(raw, branchId) {
  const inBranch = (r) => branchId === 'all' || r.branch_id === branchId
  const salesByMethod = {}
  let deductions = 0
  const soldOrderIds = new Set()
  for (const t of raw.transactions) {
    if (t.status !== 'completed' || !inBranch(t)) continue
    const amt = Number(t.amount)
    if (t.type === 'sale') {
      const m = t.method || 'other'
      salesByMethod[m] = (salesByMethod[m] || 0) + amt
      if (t.order_id) soldOrderIds.add(t.order_id)
    } else if (t.type === 'refund' || t.type === 'void') {
      deductions += amt // already negative
    }
  }
  const grossSales = Object.values(salesByMethod).reduce((s, v) => s + v, 0)

  let cogs = 0
  let cogsOrders = 0
  let uncostedLines = 0
  for (const o of raw.orders) {
    if (!inBranch(o) || !soldOrderIds.has(o.id)) continue
    cogsOrders++
    for (const i of o.order_items || []) {
      const cost = Number(i.products?.cost_price || 0)
      if (cost === 0) uncostedLines++
      cogs += Number(i.qty) * cost
    }
  }

  const overheadByCat = {}
  const variableByCat = {}
  for (const e of raw.expenses) {
    if (!inBranch(e)) continue
    const bucket = e.cost_type === 'variable' ? variableByCat : overheadByCat
    bucket[e.category] = (bucket[e.category] || 0) + Number(e.amount)
  }
  let petty = 0
  for (const p of raw.pettyExpenses) {
    if (inBranch(p)) petty += Number(p.amount)
  }
  const sumCat = (m) => Object.values(m).reduce((s, v) => s + v, 0)
  const totalOverhead = sumCat(overheadByCat)
  const totalVariable = sumCat(variableByCat)
  const totalExpenses = totalOverhead + totalVariable + petty

  const netSales = grossSales + deductions
  const grossProfit = netSales - cogs
  const netProfit = grossProfit - totalExpenses
  return { salesByMethod, grossSales, deductions, netSales, cogs, cogsOrders, uncostedLines, grossProfit, overheadByCat, variableByCat, totalOverhead, totalVariable, petty, totalExpenses, netProfit }
}

function Row({ label, amount, indent, bold, negative, fmt }) {
  return (
    <div className={`flex items-baseline justify-between py-1.5 text-sm ${bold ? 'font-bold text-slate-900 dark:text-white' : ''}`}>
      <span className={`${indent ? 'pl-4 ' : ''}${bold ? '' : 'text-slate-600 dark:text-slate-400'}`}>{label}</span>
      <span className={bold ? '' : 'text-slate-700 dark:text-slate-300'}>{negative ? `(${fmt(Math.abs(amount))})` : fmt(amount)}</span>
    </div>
  )
}

export default function ProfitAndLoss() {
  const { tenant } = useAuthStore()
  const [preset, setPreset] = useState('this_month')
  const [branchId, setBranchId] = useState('all')
  const [branches, setBranches] = useState([])
  const [curRaw, setCurRaw] = useState(null)
  const [prevRaw, setPrevRaw] = useState(null)
  const [loading, setLoading] = useState(false)

  const range = useMemo(() => getPresetRange(preset), [preset])
  const prevRange = useMemo(() => {
    const span = range.end.getTime() - range.start.getTime()
    return { start: new Date(range.start.getTime() - span), end: range.start }
  }, [range])

  useEffect(() => {
    if (!tenant?.id) return
    fetchBranches(tenant.id).then(setBranches).catch(() => {})
  }, [tenant?.id])

  const [reloadKey, setReloadKey] = useState(0)
  // Deferred to a microtask: setState synchronously in the effect body is
  // flagged as a cascading render, and the fetch should yield anyway.
  useEffect(() => {
    if (!tenant?.id) return
    Promise.resolve().then(async () => {
      setLoading(true)
      try {
        const [cur, prev] = await Promise.all([
          fetchProfitAndLoss(tenant.id, { fromDate: range.start, toDate: range.end }),
          fetchProfitAndLoss(tenant.id, { fromDate: prevRange.start, toDate: prevRange.end }),
        ])
        setCurRaw(cur); setPrevRaw(prev)
      } catch (err) {
        toast.error(err.message || 'Failed to load P&L')
      } finally {
        setLoading(false)
      }
    })
  }, [tenant?.id, range, prevRange, reloadKey])

  const cur = useMemo(() => curRaw && summarize(curRaw, branchId), [curRaw, branchId])
  const prev = useMemo(() => prevRaw && summarize(prevRaw, branchId), [prevRaw, branchId])

  const fmt = (n) => formatCurrency(n, tenant?.currency)
  const periodLabel = DATE_PRESETS.find((p) => p.key === preset)?.label || 'Period'
  const margin = (n, d) => (d > 0.005 ? `${((n / d) * 100).toFixed(1)}%` : '—')
  const methodLabel = (m) => ({ account: 'On account' }[m] || m.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))

  const delta = (c, p) => {
    if (!prev || Math.abs(p) < 0.005) return null
    const pct = ((c - p) / Math.abs(p)) * 100
    return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% vs prev`
  }

  const exportRows = useMemo(() => {
    if (!cur) return []
    const rows = []
    for (const [m, amt] of Object.entries(cur.salesByMethod).sort()) {
      rows.push({ section: 'Revenue', item: `Sales — ${methodLabel(m)}`, amount: amt.toFixed(2) })
    }
    rows.push({ section: 'Revenue', item: 'Less: returns & voids', amount: cur.deductions.toFixed(2) })
    rows.push({ section: 'Revenue', item: 'Net sales', amount: cur.netSales.toFixed(2) })
    rows.push({ section: 'COGS', item: `Cost of goods sold (${cur.cogsOrders} orders)`, amount: (-cur.cogs).toFixed(2) })
    rows.push({ section: 'COGS', item: 'Gross profit', amount: cur.grossProfit.toFixed(2) })
    for (const [cat, amt] of Object.entries(cur.overheadByCat).sort()) {
      rows.push({ section: 'Expenses', item: `Overhead: ${cat}`, amount: (-amt).toFixed(2) })
    }
    for (const [cat, amt] of Object.entries(cur.variableByCat).sort()) {
      rows.push({ section: 'Expenses', item: `Variable: ${cat}`, amount: (-amt).toFixed(2) })
    }
    if (cur.petty > 0) rows.push({ section: 'Expenses', item: 'Petty cash spend', amount: (-cur.petty).toFixed(2) })
    rows.push({ section: 'Expenses', item: 'Total expenses', amount: (-cur.totalExpenses).toFixed(2) })
    rows.push({ section: 'Result', item: 'Net profit', amount: cur.netProfit.toFixed(2) })
    return rows
  }, [cur])

  const compareCards = cur && [
    { label: 'Net sales', c: cur.netSales, p: prev?.netSales },
    { label: 'Gross profit', c: cur.grossProfit, p: prev?.grossProfit },
    { label: 'Expenses', c: cur.totalExpenses, p: prev?.totalExpenses },
    { label: 'Net profit', c: cur.netProfit, p: prev?.netProfit },
  ]

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Profit &amp; Loss</h2>
          <p className="text-sm text-slate-500">Income statement from your sales ledger, stock costs and recorded expenses</p>
        </div>
        <div className="flex items-center gap-2">
          {branches.length > 1 && (
            <select value={branchId} onChange={(e) => setBranchId(e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
              <option value="all">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <ExportMenu data={exportRows} columns={[{ header: 'section', key: 'section' }, { header: 'item', key: 'item' }, { header: 'amount', key: 'amount' }]} title={`Profit & Loss — ${periodLabel}`} filename="tengapos_profit_and_loss" />
          <button onClick={() => setReloadKey((k) => k + 1)} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {DATE_PRESETS.filter((p) => p.key !== 'custom').map((p) => (
          <button key={p.key} onClick={() => setPreset(p.key)} className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${preset === p.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'}`}>{p.label}</button>
        ))}
      </div>

      {!cur ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-400 dark:border-slate-800 dark:bg-slate-900">{loading ? 'Loading…' : 'No data'}</div>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
              <h3 className="mb-1 text-xs font-bold uppercase tracking-wider text-slate-400">Revenue</h3>
              {Object.entries(cur.salesByMethod).sort().map(([m, amt]) => (
                <Row key={m} label={`Sales — ${methodLabel(m)}`} amount={amt} indent fmt={fmt} />
              ))}
              {cur.grossSales === 0 && <p className="py-1.5 pl-4 text-sm text-slate-400">No sales in this period</p>}
              {cur.deductions < 0 && <Row label="Less: returns & voids" amount={cur.deductions} indent negative fmt={fmt} />}
              <div className="border-t border-slate-100 dark:border-slate-800"><Row label="Net sales" amount={cur.netSales} bold fmt={fmt} /></div>

              <h3 className="mb-1 mt-5 text-xs font-bold uppercase tracking-wider text-slate-400">Cost of Goods Sold</h3>
              <Row label={`Cost of goods sold (${cur.cogsOrders} orders)`} amount={-cur.cogs} indent fmt={fmt} />
              <div className="border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-baseline justify-between py-1.5 text-sm font-bold text-slate-900 dark:text-white">
                  <span>Gross profit <span className="ml-1 text-[11px] font-normal text-slate-400">margin {margin(cur.grossProfit, cur.netSales)}</span></span>
                  <span>{fmt(cur.grossProfit)}</span>
                </div>
              </div>

              <h3 className="mb-1 mt-5 text-xs font-bold uppercase tracking-wider text-slate-400">Operating Expenses</h3>
              {cur.totalOverhead > 0 && <p className="py-1 pl-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Overheads</p>}
              {Object.entries(cur.overheadByCat).sort().map(([cat, amt]) => (
                <Row key={cat} label={cat} amount={-amt} indent fmt={fmt} />
              ))}
              {cur.totalOverhead > 0 && <Row label="Total overheads" amount={-cur.totalOverhead} indent bold fmt={fmt} />}
              {cur.totalVariable > 0 && <p className="py-1 pl-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Variable costs</p>}
              {Object.entries(cur.variableByCat).sort().map(([cat, amt]) => (
                <Row key={cat} label={cat} amount={-amt} indent fmt={fmt} />
              ))}
              {cur.totalVariable > 0 && <Row label="Total variable" amount={-cur.totalVariable} indent bold fmt={fmt} />}
              {cur.petty > 0 && <Row label="Petty cash spend" amount={-cur.petty} indent fmt={fmt} />}
              {cur.totalExpenses === 0 && <p className="py-1.5 pl-4 text-sm text-slate-400">No expenses recorded</p>}
              <div className="border-t border-slate-100 dark:border-slate-800"><Row label="Total expenses" amount={-cur.totalExpenses} bold fmt={fmt} /></div>

              <div className={`mt-4 flex items-baseline justify-between rounded-xl px-4 py-3 font-extrabold ${cur.netProfit >= 0 ? 'bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-300' : 'bg-red-50 text-red-800 dark:bg-red-900/20 dark:text-red-300'}`}>
                <span>Net {cur.netProfit >= 0 ? 'profit' : 'loss'} <span className="ml-1 text-xs font-normal opacity-70">margin {margin(cur.netProfit, cur.netSales)}</span></span>
                <span className="text-lg">{fmt(cur.netProfit)}</span>
              </div>
            </div>

            <div>
              <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-1">
                {compareCards.map((c) => (
                  <div key={c.label} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-xs text-slate-500">{c.label} — {periodLabel}</p>
                    <p className={`mt-1 text-lg font-extrabold ${loading ? 'animate-pulse' : ''} ${c.label === 'Net profit' ? (c.c >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400') : 'text-slate-900 dark:text-white'}`}>{fmt(c.c)}</p>
                    {delta(c.c, c.p) && <p className="mt-0.5 text-[11px] text-slate-400">{delta(c.c, c.p)} · prev {fmt(c.p)}</p>}
                  </div>
                ))}
              </div>
              {cur.uncostedLines > 0 && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:border-amber-800/50 dark:bg-amber-900/20 dark:text-amber-300">
                  <Info className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  {cur.uncostedLines} sold line{cur.uncostedLines === 1 ? '' : 's'} had no cost price — COGS is understated. Set cost prices on products for an accurate gross profit.
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
