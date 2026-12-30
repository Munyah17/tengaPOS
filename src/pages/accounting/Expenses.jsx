import { useState, useEffect, useMemo } from 'react'
import { Plus, RefreshCw, Trash2, Loader2, X } from 'lucide-react'
import Button from '@/components/common/Button'
import Modal from '@/components/common/Modal'
import ExportMenu from '@/components/common/ExportMenu'
import DateInput from '@/components/common/DateInput'
import { useAuthStore } from '@/stores/authStore'
import { fetchExpenses, createExpense, voidExpense, fetchSuppliers, fetchBranches } from '@/lib/db'
import { formatCurrency, formatDate, toLocalDateStr, stripLeadingZero } from '@/utils/formatters'
import { PAYMENT_METHODS } from '@/utils/constants'
import toast from 'react-hot-toast'

const CATEGORIES = ['Rent', 'Utilities', 'Salaries', 'Transport', 'Repairs & Maintenance', 'Stationery', 'Marketing', 'Insurance', 'Other']
const COST_TYPES = [{ id: 'overhead', label: 'Overhead (fixed)' }, { id: 'variable', label: 'Variable' }]
const BLANK = { date: toLocalDateStr(), category: CATEGORIES[0], costType: 'overhead', description: '', amount: '', paymentMethod: PAYMENT_METHODS[0]?.id || 'cash', supplierId: '', branchId: '' }

export default function Expenses() {
  const { tenant } = useAuthStore()
  const [expenses, setExpenses] = useState([])
  const [suppliers, setSuppliers] = useState([])
  const [branches, setBranches] = useState([])
  const [loading, setLoading] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState(BLANK)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState(null)
  // Optional custom period. Both empty = show/export everything (the
  // previous behaviour); either one set narrows the list, the total, and
  // the export together.
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')

  const load = () => {
    if (!tenant?.id) return
    setLoading(true)
    fetchExpenses(tenant.id).then(setExpenses).catch((err) => toast.error(err.message || 'Failed to load expenses')).finally(() => setLoading(false))
  }
  useEffect(() => { Promise.resolve().then(load) }, [tenant?.id])
  useEffect(() => {
    if (!tenant?.id) return
    fetchSuppliers(tenant.id).then(setSuppliers).catch(() => {})
    fetchBranches(tenant.id).then(setBranches).catch(() => {})
  }, [tenant?.id])

  const save = async (e) => {
    e.preventDefault()
    const amount = Number(form.amount)
    if (!amount || amount <= 0) { toast.error('Enter an amount greater than zero'); return }
    setSaving(true)
    try {
      const created = await createExpense(tenant.id, undefined, { ...form, amount, supplierId: form.supplierId || null })
      setExpenses((prev) => [{ ...created, suppliers: suppliers.find((s) => s.id === form.supplierId) || null }, ...prev])
      toast.success('Expense recorded')
      setForm(BLANK)
      setShowAdd(false)
    } catch (err) {
      toast.error(err.message || 'Failed to record expense')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (exp) => {
    if (!window.confirm('Void this expense? It stays on record but no longer counts.')) return
    setDeletingId(exp.id)
    try {
      await voidExpense(exp.id)
      setExpenses((prev) => prev.filter((e) => e.id !== exp.id))
    } catch (err) {
      toast.error(err.message || 'Failed to void')
    } finally {
      setDeletingId(null)
    }
  }

  // expense_date is a plain date; slice guards against a timestamp form so
  // the string compare against the yyyy-mm-dd picker values stays correct.
  const filtered = useMemo(() => {
    if (!dateFrom && !dateTo) return expenses
    return expenses.filter((e) => {
      const d = String(e.expense_date).slice(0, 10)
      if (dateFrom && d < dateFrom) return false
      if (dateTo && d > dateTo) return false
      return true
    })
  }, [expenses, dateFrom, dateTo])
  const rangeActive = !!(dateFrom || dateTo)

  const total = useMemo(() => filtered.reduce((s, e) => s + Number(e.amount), 0), [filtered])
  const overheadTotal = useMemo(() => filtered.reduce((s, e) => s + (e.cost_type !== 'variable' ? Number(e.amount) : 0), 0), [filtered])
  const variableTotal = useMemo(() => filtered.reduce((s, e) => s + (e.cost_type === 'variable' ? Number(e.amount) : 0), 0), [filtered])
  const fmt = (n) => formatCurrency(n, tenant?.currency)
  const exportRows = filtered.map((e) => ({ date: formatDate(e.expense_date), category: e.category, cost_type: e.cost_type === 'variable' ? 'Variable' : 'Overhead', description: e.description || '', supplier: e.suppliers?.name || '', amount: e.amount, method: e.payment_method || '' }))
  const exportColumns = [{ header: 'Date', key: 'date' }, { header: 'Category', key: 'category' }, { header: 'Cost Type', key: 'cost_type' }, { header: 'Description', key: 'description' }, { header: 'Supplier', key: 'supplier' }, { header: 'Amount', key: 'amount' }, { header: 'Method', key: 'method' }]
  const exportTitle = rangeActive ? `Expenses (${dateFrom || '…'} to ${dateTo || '…'})` : 'Expenses'
  const exportFilename = rangeActive ? `tengapos_expenses_${dateFrom || 'start'}_${dateTo || 'end'}` : 'tengapos_expenses'
  // Bake the period total into the export file itself (a blank-separated
  // summary block, same convention as the Sales Report) so it survives
  // outside the app instead of only showing on screen.
  const exportSummaryRows = [
    { label: 'Expenses', value: filtered.length },
    { label: 'Total', value: fmt(total) },
  ]

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Expenses</h2>
          <p className="text-sm text-slate-500">
            {rangeActive ? `${filtered.length} expense${filtered.length !== 1 ? 's' : ''} in period · ` : 'Total: '}
            <span className="font-bold text-slate-900 dark:text-white">{fmt(total)}</span>
            <span className="ml-2 text-xs text-slate-400">overhead {fmt(overheadTotal)} · variable {fmt(variableTotal)}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <DateInput value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} placeholder="From" className="w-36" max={dateTo || undefined} />
            <span className="text-xs text-slate-400">-</span>
            <DateInput value={dateTo} onChange={(e) => setDateTo(e.target.value)} placeholder="To" className="w-36" min={dateFrom || undefined} />
            {rangeActive && (
              <button onClick={() => { setDateFrom(''); setDateTo('') }} title="Clear period" className="text-slate-400 hover:text-red-500">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <ExportMenu data={exportRows} columns={exportColumns} title={exportTitle} filename={exportFilename} summaryRows={exportSummaryRows} />
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
          <Button variant="primary" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4" /> Add Expense</Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-sm text-slate-400"><RefreshCw className="mr-2 h-4 w-4 animate-spin" /> Loading…</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
                  {['Date', 'Category', 'Description', 'Supplier', 'Method', 'Amount', ''].map((h) => <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr><td colSpan={7} className="py-12 text-center text-sm text-slate-400">{rangeActive ? 'No expenses in this period.' : 'No expenses recorded yet.'}</td></tr>
                ) : filtered.map((e) => (
                  <tr key={e.id} className="border-b border-slate-100 dark:border-slate-800">
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{formatDate(e.expense_date)}</td>
                    <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-300">
                      {e.category}
                      <span className={`ml-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${e.cost_type === 'variable' ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>{e.cost_type === 'variable' ? 'Variable' : 'Overhead'}</span>
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{e.description || '-'}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{e.suppliers?.name || '-'}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400 capitalize">{e.payment_method || '-'}</td>
                    <td className="px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">{fmt(e.amount)}</td>
                    <td className="px-4 py-3">
                      <button onClick={() => handleDelete(e)} disabled={deletingId === e.id} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 disabled:opacity-50 dark:hover:bg-red-950">
                        {deletingId === e.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal isOpen={showAdd} onClose={() => setShowAdd(false)} title="Add Expense">
        <form onSubmit={save} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Date</label>
              <input type="date" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} required className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Category</label>
              <select value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Cost Type</label>
            <div className="grid grid-cols-2 gap-2">
              {COST_TYPES.map((t) => (
                <button key={t.id} type="button" onClick={() => setForm((f) => ({ ...f, costType: t.id }))} className={`rounded-xl border-2 py-2 text-xs font-semibold ${form.costType === t.id ? 'border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'border-slate-200 text-slate-500 dark:border-slate-700'}`}>{t.label}</button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">Overheads don't move with turnover (rent, salaries); variable costs do (transport per delivery, packaging).</p>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Description</label>
            <input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Amount</label>
              <input type="number" min="0.01" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: stripLeadingZero(e.target.value) }))} required className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Payment Method</label>
              <select value={form.paymentMethod} onChange={(e) => setForm((f) => ({ ...f, paymentMethod: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                {PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </div>
          </div>
          {suppliers.length > 0 && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Supplier (optional)</label>
              <select value={form.supplierId} onChange={(e) => setForm((f) => ({ ...f, supplierId: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                <option value="">-</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}
          {branches.length > 1 && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Branch</label>
              <select value={form.branchId} onChange={(e) => setForm((f) => ({ ...f, branchId: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                <option value="">-</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          <Button type="submit" variant="primary" disabled={saving} className="w-full justify-center">{saving ? 'Saving…' : 'Add Expense'}</Button>
        </form>
      </Modal>
    </div>
  )
}
