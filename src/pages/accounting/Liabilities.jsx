import { useState, useEffect } from 'react'
import { Plus, RefreshCw, Trash2, Loader2, Pencil, CheckCircle2 } from 'lucide-react'
import Button from '@/components/common/Button'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchOtherLiabilities, createOtherLiability, updateOtherLiability, deleteOtherLiability } from '@/lib/db'
import { formatCurrency, formatDate, toLocalDateStr, stripLeadingZero } from '@/utils/formatters'
import toast from 'react-hot-toast'

const LIABILITY_TYPES = ['loan', 'hire purchase', 'mortgage', 'overdraft', 'supplier credit', 'tax liability', 'other']
const STATUS_STYLES = {
  active: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  settled: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  defaulted: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
}
const BLANK = { description: '', liabilityType: 'loan', creditorName: '', amount: '', principal: '', interestRate: '', startDate: toLocalDateStr(), dueDate: '', status: 'active', notes: '' }

export default function Liabilities() {
  const { tenant, user } = useAuthStore()
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(BLANK)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState(null)

  const load = () => {
    if (!tenant?.id) return
    setLoading(true)
    fetchOtherLiabilities(tenant.id).then(setItems).catch((err) => toast.error(err.message || 'Failed to load liabilities')).finally(() => setLoading(false))
  }
  useEffect(() => { Promise.resolve().then(load) }, [tenant?.id])

  const openEdit = (l) => {
    setEditing(l)
    setForm({
      description: l.description || '', liabilityType: l.liability_type || 'loan', creditorName: l.creditor_name || '',
      amount: l.amount ?? '', principal: l.principal ?? '', interestRate: l.interest_rate ?? '',
      startDate: l.start_date ? String(l.start_date).slice(0, 10) : toLocalDateStr(),
      dueDate: l.due_date ? String(l.due_date).slice(0, 10) : '',
      status: l.status || 'active', notes: l.notes || '',
    })
    setShowAdd(true)
  }

  const save = async (e) => {
    e.preventDefault()
    const amount = Number(form.amount)
    if (!form.description.trim()) { toast.error('Description is required'); return }
    if (!amount || amount < 0) { toast.error('Enter a valid outstanding amount'); return }
    setSaving(true)
    try {
      const payload = {
        ...form, amount,
        principal: form.principal === '' ? null : Number(form.principal),
        interestRate: form.interestRate === '' ? null : Number(form.interestRate),
        dueDate: form.dueDate || null,
      }
      if (editing) {
        const updated = await updateOtherLiability(editing.id, payload)
        setItems((prev) => prev.map((x) => (x.id === editing.id ? updated : x)))
        toast.success('Liability updated')
      } else {
        const created = await createOtherLiability(tenant.id, user?.id, payload)
        setItems((prev) => [created, ...prev])
        toast.success('Liability recorded')
      }
      setForm(BLANK); setEditing(null); setShowAdd(false)
    } catch (err) {
      toast.error(err.message || 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const markSettled = async (l) => {
    try {
      const updated = await updateOtherLiability(l.id, {
        description: l.description, liabilityType: l.liability_type, creditorName: l.creditor_name,
        amount: 0, principal: l.principal, interestRate: l.interest_rate,
        startDate: l.start_date ? String(l.start_date).slice(0, 10) : null,
        dueDate: l.due_date ? String(l.due_date).slice(0, 10) : null,
        status: 'settled', notes: l.notes,
      })
      setItems((prev) => prev.map((x) => (x.id === l.id ? updated : x)))
      toast.success('Marked settled')
    } catch (err) {
      toast.error(err.message || 'Failed to update')
    }
  }

  const handleDelete = async (l) => {
    if (!window.confirm(`Delete "${l.description}"?`)) return
    setDeletingId(l.id)
    try {
      await deleteOtherLiability(l.id)
      setItems((prev) => prev.filter((x) => x.id !== l.id))
    } catch (err) {
      toast.error(err.message || 'Failed to delete')
    } finally {
      setDeletingId(null)
    }
  }

  const fmt = (n) => formatCurrency(n, tenant?.currency)
  const active = items.filter((l) => l.status !== 'settled')
  const settled = items.filter((l) => l.status === 'settled')
  const activeTotal = active.reduce((s, l) => s + Number(l.amount), 0)
  const overdue = (l) => l.status !== 'settled' && l.due_date && String(l.due_date).slice(0, 10) < toLocalDateStr()
  const inputCls = 'w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white'
  const labelCls = 'mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300'

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Liabilities</h2>
          <p className="text-sm text-slate-500">
            Loans, credit facilities and other obligations · Active: <span className="font-bold text-slate-900 dark:text-white">{fmt(activeTotal)}</span>
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
          <Button variant="primary" onClick={() => { setEditing(null); setForm(BLANK); setShowAdd(true) }}><Plus className="h-4 w-4" /> Add Liability</Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-sm text-slate-400"><RefreshCw className="mr-2 h-4 w-4 animate-spin" /> Loading…</div>
        ) : items.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">No liabilities recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
                  {['Liability', 'Creditor', 'Type', 'Principal', 'Rate', 'Due', 'Outstanding', 'Status', ''].map((h) => <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {[...active, ...settled].map((l) => (
                  <tr key={l.id} className="border-b border-slate-100 dark:border-slate-800">
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{l.description}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{l.creditor_name || '—'}</td>
                    <td className="px-4 py-3 text-sm capitalize text-slate-600 dark:text-slate-400">{l.liability_type || '—'}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{l.principal != null ? fmt(l.principal) : '—'}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{l.interest_rate != null ? `${l.interest_rate}%` : '—'}</td>
                    <td className={`px-4 py-3 text-sm ${overdue(l) ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-400'}`}>{l.due_date ? formatDate(l.due_date) : '—'}{overdue(l) && ' (overdue)'}</td>
                    <td className="px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">{fmt(l.amount)}</td>
                    <td className="px-4 py-3"><span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${STATUS_STYLES[l.status] || STATUS_STYLES.active}`}>{l.status || 'active'}</span></td>
                    <td className="px-4 py-3">
                      <div className="flex gap-1">
                        {l.status !== 'settled' && (
                          <button onClick={() => markSettled(l)} title="Mark settled" className="rounded-lg p-1.5 text-slate-400 hover:bg-green-50 hover:text-green-600 dark:hover:bg-green-950">
                            <CheckCircle2 className="h-4 w-4" />
                          </button>
                        )}
                        <button onClick={() => openEdit(l)} className="rounded-lg p-1.5 text-slate-400 hover:bg-brand-50 hover:text-brand-600 dark:hover:bg-brand-950"><Pencil className="h-4 w-4" /></button>
                        <button onClick={() => handleDelete(l)} disabled={deletingId === l.id} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 disabled:opacity-50 dark:hover:bg-red-950">
                          {deletingId === l.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal isOpen={showAdd} onClose={() => { setShowAdd(false); setEditing(null); setForm(BLANK) }} title={editing ? 'Edit Liability' : 'Add Liability'}>
        <form onSubmit={save} className="space-y-4">
          <div>
            <label className={labelCls}>Description *</label>
            <input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} required placeholder="e.g. CBZ working capital loan" className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Type</label>
              <select value={form.liabilityType} onChange={(e) => setForm((f) => ({ ...f, liabilityType: e.target.value }))} className={inputCls}>
                {LIABILITY_TYPES.map((t) => <option key={t} value={t}>{t.replace(/\b\w/g, (c) => c.toUpperCase())}</option>)}
              </select>
            </div>
            <div>
              <label className={labelCls}>Creditor</label>
              <input value={form.creditorName} onChange={(e) => setForm((f) => ({ ...f, creditorName: e.target.value }))} placeholder="e.g. CBZ Bank" className={inputCls} />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Outstanding *</label>
              <input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: stripLeadingZero(e.target.value) }))} required className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Principal</label>
              <input type="number" min="0" step="0.01" value={form.principal} onChange={(e) => setForm((f) => ({ ...f, principal: stripLeadingZero(e.target.value) }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Interest % p.a.</label>
              <input type="number" min="0" step="0.01" value={form.interestRate} onChange={(e) => setForm((f) => ({ ...f, interestRate: stripLeadingZero(e.target.value) }))} className={inputCls} />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Start Date</label>
              <input type="date" value={form.startDate} onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Due Date</label>
              <input type="date" value={form.dueDate} onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Status</label>
              <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))} className={inputCls}>
                {Object.keys(STATUS_STYLES).map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Notes</label>
            <input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} className={inputCls} />
          </div>
          <Button type="submit" variant="primary" disabled={saving} className="w-full justify-center">{saving ? 'Saving…' : editing ? 'Save Changes' : 'Add Liability'}</Button>
        </form>
      </Modal>
    </div>
  )
}
