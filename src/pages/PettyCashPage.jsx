// Petty Cash & Expenses — standalone daily-ops spend log for EVERY staff
// level (a richer Expenses/PettyCash pair also lives inside the paid
// Accounting & ERP add-on; this page is the everyday version).
//
// Access model (enforced by RLS in 1797700000, mirrored here):
//   - every role records EXPENSES — spend out of the float OR a personal
//     claim (paid_from='personal': staff spent their own money, business
//     owes it back until a vendor marks it reimbursed)
//   - only VENDOR tops up the float
//   - the float may go negative — an overdrawn float is itself the record
//     of money the business owes out, so it is never blocked
//   - update/delete stays manager-scoped
// Receipt/invoice images go to the private petty-cash-receipts bucket,
// viewed through short-lived signed URLs.
import { useState, useEffect, useMemo } from 'react'
import { Plus, RefreshCw, PiggyBank, TrendingDown, Trash2, Paperclip, HandCoins, CheckCheck } from 'lucide-react'
import Button from '@/components/common/Button'
import Modal from '@/components/common/Modal'
import ExportMenu from '@/components/common/ExportMenu'
import DateInput, { TimeField } from '@/components/common/DateInput'
import { useAuthStore } from '@/stores/authStore'
import {
  fetchPettyCashTransactions, createPettyCashTransaction, voidPettyCashEntry,
  reimbursePettyCashClaim, fetchBranches, uploadPettyCashReceipt, pettyCashReceiptUrl,
} from '@/lib/db'
import { formatCurrency, formatDateTime, stripLeadingZero } from '@/utils/formatters'
import { combineDateAndTime } from '@/utils/dateRanges'
import toast from 'react-hot-toast'

const EXPENSE_CATEGORIES = [
  'Cleaning & Maintenance',
  'Transport & Fuel',
  'Stock Collection',
  'Meals & Refreshments',
  'Utilities',
  'Repairs',
  'Staff Welfare',
  'Office Supplies',
  'Other',
]

const MANAGER_ROLES = ['vendor', 'shop_manager', 'supervisor']

const exportColumns = [
  { header: 'Date', key: 'date' },
  { header: 'Type', key: 'type' },
  { header: 'Paid From', key: 'paidFrom' },
  { header: 'Category', key: 'category' },
  { header: 'Description', key: 'description' },
  { header: 'Reference', key: 'reference' },
  { header: 'Branch', key: 'branch' },
  { header: 'By', key: 'by' },
  { header: 'Amount', key: 'amount' },
]

const BLANK = { type: 'expense', amount: '', category: EXPENSE_CATEGORIES[0], paidFrom: 'float', description: '', reference: '', branchId: '', file: null }

export default function PettyCashPage() {
  const { tenant, user, branch, role } = useAuthStore()
  const isVendor = role === 'vendor'
  const canManage = MANAGER_ROLES.includes(role)
  const [txns, setTxns] = useState([])
  const [branches, setBranches] = useState([])
  const [loading, setLoading] = useState(true)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState({ ...BLANK, branchId: branch?.id || '' })
  const [saving, setSaving] = useState(false)
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [timeFrom, setTimeFrom] = useState('')
  const [timeTo, setTimeTo] = useState('')

  const fmt = (n) => formatCurrency(n, tenant?.currency)

  const load = () => {
    if (!tenant?.id) return
    setLoading(true)
    fetchPettyCashTransactions(tenant.id)
      .then(setTxns)
      .catch((err) => toast.error(err.message || 'Failed to load petty cash'))
      .finally(() => setLoading(false))
  }
  useEffect(() => {
    if (!tenant?.id) return
    let cancelled = false
    fetchPettyCashTransactions(tenant.id)
      .then((rows) => { if (!cancelled) setTxns(rows) })
      .catch((err) => { if (!cancelled) toast.error(err.message || 'Failed to load petty cash') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [tenant?.id])
  useEffect(() => {
    if (tenant?.id) fetchBranches(tenant.id).then(setBranches).catch(() => {})
  }, [tenant?.id])

  const branchName = (id) => branches.find((b) => b.id === id)?.name || '—'

  const filtered = useMemo(() => {
    if (!dateFrom && !dateTo) return txns
    return txns.filter((t) => {
      const d = new Date(t.created_at)
      if (dateFrom && d < combineDateAndTime(dateFrom, timeFrom, '00:00', 0)) return false
      if (dateTo && d > combineDateAndTime(dateTo, timeTo, '23:59', 59.999)) return false
      return true
    })
  }, [txns, dateFrom, dateTo, timeFrom, timeTo])

  // Float math: only float-funded expenses reduce it. Personal claims never
  // touch the float — they're tracked separately as money owed to staff.
  const balance = useMemo(
    () => txns.reduce((s, t) => {
      if (t.type === 'topup') return s + Number(t.amount)
      if (t.paid_from === 'personal') return s
      return s - Number(t.amount)
    }, 0),
    [txns],
  )
  const owedToStaff = useMemo(
    () => txns.reduce((s, t) => s + (t.type === 'expense' && t.paid_from === 'personal' && !t.reimbursed_at ? Number(t.amount) : 0), 0),
    [txns],
  )

  const todaySpend = useMemo(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0)
    return txns.reduce((s, t) =>
      s + (t.type === 'expense' && new Date(t.created_at) >= start ? Number(t.amount) : 0), 0)
  }, [txns])

  const monthSpendByCategory = useMemo(() => {
    const start = new Date(); start.setDate(1); start.setHours(0, 0, 0, 0)
    const byCat = {}
    for (const t of txns) {
      if (t.type !== 'expense' || new Date(t.created_at) < start) continue
      const cat = t.category || 'Uncategorised'
      byCat[cat] = (byCat[cat] || 0) + Number(t.amount)
    }
    return Object.entries(byCat).sort((a, b) => b[1] - a[1])
  }, [txns])
  const monthSpend = monthSpendByCategory.reduce((s, [, v]) => s + v, 0)

  // One-tap top-up: vendors add money to the float straight from the
  // balance card instead of hunting for the toggle inside Record. The
  // RLS policy (petty_cash_insert_topup) still enforces vendor-only.
  const openTopUp = () => {
    setForm({ ...BLANK, type: 'topup', branchId: branch?.id || '' })
    setShowAdd(true)
  }

  const save = async (e) => {
    e.preventDefault()
    const amount = Number(form.amount)
    if (!amount || amount <= 0) { toast.error('Enter an amount greater than zero'); return }
    if (form.type === 'expense' && !form.description.trim()) {
      toast.error('Say what it was for — an unexplained expense is exactly what this log exists to prevent')
      return
    }
    setSaving(true)
    try {
      let attachmentPath = null
      if (form.file) attachmentPath = await uploadPettyCashReceipt(tenant.id, form.file)
      const created = await createPettyCashTransaction(tenant.id, user?.id, {
        branchId: form.branchId || branch?.id || null,
        type: form.type,
        amount,
        description: form.description,
        category: form.type === 'expense' ? form.category : null,
        reference: form.reference.trim() || null,
        paidFrom: form.type === 'expense' ? form.paidFrom : 'float',
        attachmentPath,
      })
      setTxns((prev) => [{ ...created, users: { name: 'You' } }, ...prev])
      toast.success(
        form.type === 'topup' ? 'Float topped up'
          : form.paidFrom === 'personal' ? 'Claim recorded — a vendor can reimburse it here'
          : 'Expense recorded',
      )
      setForm({ ...BLANK, branchId: branch?.id || '' })
      setShowAdd(false)
    } catch (err) {
      toast.error(err.message || 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const openAttachment = async (path) => {
    try {
      const url = await pettyCashReceiptUrl(path)
      window.open(url, '_blank', 'noopener')
    } catch (err) {
      toast.error(err.message || 'Could not open attachment')
    }
  }

  const remove = async (t) => {
    if (!window.confirm(`Void this ${t.type} of ${fmt(t.amount)}? It stays on record but no longer counts.`)) return
    try {
      await voidPettyCashEntry(t.id)
      setTxns((prev) => prev.filter((x) => x.id !== t.id))
    } catch (err) {
      toast.error(err.message || 'Failed to void')
    }
  }

  const reimburse = async (t) => {
    try {
      await reimbursePettyCashClaim(t.id)
      setTxns((prev) => prev.map((x) => x.id === t.id ? { ...x, reimbursed_at: new Date().toISOString() } : x))
      toast.success(`Marked reimbursed — ${fmt(t.amount)} to ${t.users?.name || 'staff'}`)
    } catch (err) {
      toast.error(err.message || 'Failed to mark reimbursed')
    }
  }

  const exportRows = filtered.map((t) => ({
    date: formatDateTime(t.created_at),
    type: t.type === 'topup' ? 'Top-up' : 'Expense',
    paidFrom: t.type === 'topup' ? '-' : (t.paid_from === 'personal' ? 'Personal (claim)' : 'Float'),
    category: t.category || '-',
    description: t.description || '-',
    reference: t.reference || '-',
    branch: branchName(t.branch_id),
    by: t.users?.name || '-',
    amount: `${t.type === 'topup' ? '+' : '-'}${fmt(t.amount)}`,
  }))

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900 dark:text-white">
            <PiggyBank className="h-5 w-5 text-brand-600" /> Petty Cash &amp; Expenses
          </h1>
          <p className="text-sm text-slate-500">Daily business spend — anyone can log it; float top-ups are vendor-only.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DateInput value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} placeholder="From" className="w-36" />
          <TimeField value={timeFrom} onChange={(e) => setTimeFrom(e.target.value)} />
          <DateInput value={dateTo} onChange={(e) => setDateTo(e.target.value)} placeholder="To" className="w-36" />
          <TimeField value={timeTo} onChange={(e) => setTimeTo(e.target.value)} />
          <button onClick={load} className="rounded-xl border border-slate-200 bg-white p-2 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <ExportMenu data={exportRows} columns={exportColumns} title="Petty Cash & Expenses" filename="tengapos_petty_cash" />
          <Button variant="primary" onClick={() => { setForm({ ...BLANK, branchId: branch?.id || '' }); setShowAdd(true) }}><Plus className="h-4 w-4" /> Record</Button>
        </div>
      </div>

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Float balance</p>
            {isVendor && (
              <button
                onClick={openTopUp}
                className="flex items-center gap-1 rounded-lg bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100 dark:bg-brand-900/30 dark:text-brand-300 dark:hover:bg-brand-900/50"
              >
                <Plus className="h-3 w-3" /> Top up
              </button>
            )}
          </div>
          <p className={`mt-1 text-2xl font-extrabold ${balance < 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white'}`}>{fmt(balance)}</p>
          <p className="mt-1 text-xs text-slate-400">
            {balance < 0 ? 'Overdrawn — the business owes the float back' : 'Top-ups minus float expenses'}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <p className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500"><TrendingDown className="h-3.5 w-3.5" /> Spent today</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">{fmt(todaySpend)}</p>
          <p className="mt-1 text-xs text-slate-400">{fmt(monthSpend)} this month</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <p className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500"><HandCoins className="h-3.5 w-3.5" /> Owed to staff</p>
          <p className={`mt-1 text-2xl font-extrabold ${owedToStaff > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white'}`}>{fmt(owedToStaff)}</p>
          <p className="mt-1 text-xs text-slate-400">Unreimbursed personal claims</p>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading && txns.length === 0 ? (
          <div className="flex items-center justify-center py-16 text-sm text-slate-400"><RefreshCw className="mr-2 h-4 w-4 animate-spin" /> Loading…</div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            {txns.length === 0 ? 'Nothing recorded yet — anyone on the till can log a business expense here.' : 'No transactions in that date range.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-800/50">
                <tr>
                  {['Date', 'Type', 'Category', 'Description', 'Ref', 'By', 'Amount', '', ''].map((h) => (
                    <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((t) => {
                  const isClaim = t.type === 'expense' && t.paid_from === 'personal'
                  return (
                    <tr key={t.id} className="border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50">
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{formatDateTime(t.created_at)}</td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                          t.type === 'topup' ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300'
                            : isClaim ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                            : 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'}`}>
                          {t.type === 'topup' ? 'Top-up' : isClaim ? 'Claim' : 'Expense'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{t.category || '—'}</td>
                      <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{t.description || '—'}</td>
                      <td className="px-4 py-3 text-sm text-slate-500">{t.reference || '—'}</td>
                      <td className="px-4 py-3 text-sm text-slate-500">{t.users?.name || '—'}</td>
                      <td className={`px-4 py-3 text-sm font-semibold ${t.type === 'topup' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                        {t.type === 'topup' ? '+' : '-'}{fmt(t.amount)}
                        {isClaim && (
                          <span className={`ml-1 text-[10px] font-bold ${t.reimbursed_at ? 'text-green-500' : 'text-amber-500'}`}>
                            {t.reimbursed_at ? 'PAID' : 'OWED'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {t.attachment_path && (
                          <button onClick={() => openAttachment(t.attachment_path)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-brand-600 dark:hover:bg-slate-800" title="View receipt/proof">
                            <Paperclip className="h-4 w-4" />
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          {isVendor && isClaim && !t.reimbursed_at && (
                            <button onClick={() => reimburse(t)} className="rounded-lg p-1.5 text-slate-400 hover:bg-green-50 hover:text-green-600 dark:hover:bg-green-950/40" title="Mark reimbursed">
                              <CheckCheck className="h-4 w-4" />
                            </button>
                          )}
                          {canManage && (
                            <button onClick={() => remove(t)} className="rounded-lg p-1.5 text-slate-300 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40" title="Void entry">
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal isOpen={showAdd} onClose={() => setShowAdd(false)} title={form.type === 'topup' ? 'Top up float' : 'Record'}>
        <form onSubmit={save} className="space-y-4">
          <div className={`grid ${isVendor ? 'grid-cols-2' : 'grid-cols-1'} gap-2`}>
            <button type="button" onClick={() => setForm((f) => ({ ...f, type: 'expense' }))}
              className={`rounded-xl border-2 py-2.5 text-sm font-semibold ${form.type === 'expense' ? 'border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'border-slate-200 text-slate-500 dark:border-slate-700'}`}>
              Expense
            </button>
            {isVendor && (
              <button type="button" onClick={() => setForm((f) => ({ ...f, type: 'topup' }))}
                className={`rounded-xl border-2 py-2.5 text-sm font-semibold ${form.type === 'topup' ? 'border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'border-slate-200 text-slate-500 dark:border-slate-700'}`}>
                Top-up float
              </button>
            )}
          </div>
          {form.type === 'expense' && (
            <>
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">What was it for?</label>
                <select value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                  {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Paid from</label>
                <div className="grid grid-cols-2 gap-2">
                  {[{ v: 'float', l: 'Business float' }, { v: 'personal', l: 'My own money (claim back)' }].map((o) => (
                    <button key={o.v} type="button" onClick={() => setForm((f) => ({ ...f, paidFrom: o.v }))}
                      className={`rounded-xl border-2 py-2 text-xs font-semibold ${form.paidFrom === o.v ? 'border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'border-slate-200 text-slate-500 dark:border-slate-700'}`}>
                      {o.l}
                    </button>
                  ))}
                </div>
                {form.paidFrom === 'float' && balance < 0 && (
                  <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">Float is already overdrawn ({fmt(balance)}) — this records it deeper into the negative.</p>
                )}
                {form.paidFrom === 'personal' && (
                  <p className="mt-1 text-xs text-slate-400">Recorded as a claim — the business owes you until a vendor marks it reimbursed.</p>
                )}
              </div>
            </>
          )}
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Description</label>
            <input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder={form.type === 'expense' ? 'e.g. Cleaning liquid for shelves' : 'e.g. Weekly float from owner'}
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Amount</label>
              <input type="number" min="0.01" step="0.01" value={form.amount} required
                onChange={(e) => setForm((f) => ({ ...f, amount: stripLeadingZero(e.target.value) }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Ref <span className="font-normal text-slate-400">(optional)</span></label>
              <input value={form.reference} onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))}
                placeholder="EcoCash / transfer ref"
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
              Receipt / proof <span className="font-normal text-slate-400">(optional — photo or PDF)</span>
            </label>
            <input type="file" accept="image/*,application/pdf" capture="environment"
              onChange={(e) => setForm((f) => ({ ...f, file: e.target.files?.[0] || null }))}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-brand-700 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:file:bg-brand-900/40 dark:file:text-brand-300" />
          </div>
          {branches.length > 1 && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Branch</label>
              <select value={form.branchId} onChange={(e) => setForm((f) => ({ ...f, branchId: e.target.value }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                <option value="">—</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          <Button type="submit" variant="primary" disabled={saving} className="w-full justify-center">{saving ? 'Saving…' : form.type === 'topup' ? 'Top up float' : 'Save'}</Button>
        </form>
      </Modal>
    </div>
  )
}
