import { useState, useEffect } from 'react'
import { Plus, RefreshCw, Trash2, Loader2, Pencil, Printer, Scale } from 'lucide-react'
import jsPDF from 'jspdf'
import Button from '@/components/common/Button'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchDemandLetters, createDemandLetter, updateDemandLetter, deleteDemandLetter } from '@/lib/db'
import { formatCurrency, formatDate, toLocalDateStr, stripLeadingZero } from '@/utils/formatters'
import toast from 'react-hot-toast'

const STATUS_STYLES = {
  draft: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  sent: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
  responded: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
  settled: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  escalated: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
}
const STATUSES = Object.keys(STATUS_STYLES)
const BLANK = { debtorName: '', debtorAddress: '', amount: '', particulars: '', issueDate: toLocalDateStr(), deadlineDays: '14', status: 'draft', notes: '' }

// Letter text written from the business itself (tenants aren't law firms):
// formal demand, payment window, escalation warning. Due date = issue +
// deadline_days, printed on the letter so the debtor sees it dated.
function printLetter(letter, tenant) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const money = formatCurrency(letter.amount, tenant?.currency)
  const due = new Date(new Date(letter.issue_date).getTime() + Number(letter.deadline_days) * 86400000)
  const left = 20
  let y = 20

  doc.setFont('helvetica', 'bold'); doc.setFontSize(14)
  doc.text(tenant?.name || 'Our Company', left, y); y += 6
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10)
  doc.text(`${letter.letter_no}`, left, y); y += 4
  doc.text(`Date: ${formatDate(letter.issue_date)}`, left, y); y += 10

  doc.setFont('helvetica', 'bold')
  doc.text(letter.debtor_name, left, y); y += 5
  doc.setFont('helvetica', 'normal')
  for (const line of doc.splitTextToSize(letter.debtor_address || '', 170)) { doc.text(line, left, y); y += 5 }
  y += 5

  doc.text('Dear Sir/Madam,', left, y); y += 10
  doc.setFont('helvetica', 'bold')
  doc.text(`RE: LETTER OF DEMAND — PAYMENT OF ${money.toUpperCase()}`, left, y); y += 8
  doc.setFont('helvetica', 'normal')

  const body = doc.splitTextToSize(
    `We hereby demand payment of the sum of ${money}, being ${letter.particulars}.\n\n` +
    `You are required to make payment of the full amount on or before ${formatDate(due)} (${letter.deadline_days} days from the date of this letter). ` +
    `Failing such payment, we shall, without further notice to you, instruct our attorneys to institute legal proceedings for the recovery of the amount owing, ` +
    `together with interest and costs of suit, for which you will be liable.\n\n` +
    `This letter is written without prejudice to any of our rights, all of which are expressly reserved.\n\n` +
    `Yours faithfully,`,
    170,
  )
  doc.text(body, left, y); y += body.length * 5 + 16
  doc.line(left, y, left + 60, y); y += 5
  doc.setFont('helvetica', 'bold')
  doc.text(tenant?.name || '', left, y)

  doc.save(`${letter.letter_no}.pdf`)
}

export default function Litigation() {
  const { tenant, user } = useAuthStore()
  const [letters, setLetters] = useState([])
  const [loading, setLoading] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(BLANK)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState(null)

  const load = () => {
    if (!tenant?.id) return
    setLoading(true)
    fetchDemandLetters(tenant.id).then(setLetters).catch((err) => toast.error(err.message || 'Failed to load letters')).finally(() => setLoading(false))
  }
  useEffect(() => { Promise.resolve().then(load) }, [tenant?.id])

  const openEdit = (l) => {
    setEditing(l)
    setForm({
      debtorName: l.debtor_name || '', debtorAddress: l.debtor_address || '', amount: l.amount ?? '',
      particulars: l.particulars || '', issueDate: l.issue_date ? String(l.issue_date).slice(0, 10) : toLocalDateStr(),
      deadlineDays: String(l.deadline_days ?? 14), status: l.status || 'draft', notes: l.notes || '',
    })
    setShowAdd(true)
  }

  const save = async (e) => {
    e.preventDefault()
    const amount = Number(form.amount)
    if (!form.debtorName.trim() || !form.particulars.trim()) { toast.error('Debtor and particulars are required'); return }
    if (!amount || amount <= 0) { toast.error('Enter a valid demand amount'); return }
    setSaving(true)
    try {
      const payload = { ...form, amount, deadlineDays: Number(form.deadlineDays) || 14 }
      if (editing) {
        const updated = await updateDemandLetter(editing.id, { ...payload, letterNo: editing.letter_no })
        setLetters((prev) => prev.map((x) => (x.id === editing.id ? updated : x)))
        toast.success('Letter updated')
      } else {
        const seq = String(letters.length + 1).padStart(3, '0')
        const letterNo = `LOD-${toLocalDateStr(new Date()).replaceAll('-', '').slice(2)}-${seq}`
        const created = await createDemandLetter(tenant.id, user?.id, { ...payload, letterNo })
        setLetters((prev) => [created, ...prev])
        toast.success('Letter of demand recorded')
      }
      setForm(BLANK); setEditing(null); setShowAdd(false)
    } catch (err) {
      toast.error(err.message || 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (l) => {
    if (!window.confirm(`Delete ${l.letter_no} to ${l.debtor_name}?`)) return
    setDeletingId(l.id)
    try {
      await deleteDemandLetter(l.id)
      setLetters((prev) => prev.filter((x) => x.id !== l.id))
    } catch (err) {
      toast.error(err.message || 'Failed to delete')
    } finally {
      setDeletingId(null)
    }
  }

  const fmt = (n) => formatCurrency(n, tenant?.currency)
  const open = letters.filter((l) => !['settled'].includes(l.status))
  const inputCls = 'w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white'
  const labelCls = 'mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300'

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Litigation — Letters of Demand</h2>
          <p className="text-sm text-slate-500">Formal payment demands · {open.length} open matter{open.length === 1 ? '' : 's'}</p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
          <Button variant="primary" onClick={() => { setEditing(null); setForm(BLANK); setShowAdd(true) }}><Plus className="h-4 w-4" /> New Letter</Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-sm text-slate-400"><RefreshCw className="mr-2 h-4 w-4 animate-spin" /> Loading…</div>
        ) : letters.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            <Scale className="mx-auto mb-2 h-8 w-8 text-slate-300" />
            No letters of demand yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
                  {['Letter', 'Debtor', 'Amount', 'Issued', 'Deadline', 'Status', ''].map((h) => <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {letters.map((l) => {
                  const due = new Date(new Date(l.issue_date).getTime() + Number(l.deadline_days) * 86400000)
                  const overdue = l.status !== 'settled' && due < new Date()
                  return (
                    <tr key={l.id} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="px-4 py-3 font-mono text-sm text-slate-700 dark:text-slate-300">{l.letter_no}</td>
                      <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{l.debtor_name}<p className="max-w-[280px] truncate text-xs font-normal text-slate-400">{l.particulars}</p></td>
                      <td className="px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">{fmt(l.amount)}</td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{formatDate(l.issue_date)}</td>
                      <td className={`px-4 py-3 text-sm ${overdue ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-400'}`}>{formatDate(due)}{overdue && ' (lapsed)'}</td>
                      <td className="px-4 py-3"><span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${STATUS_STYLES[l.status]}`}>{l.status}</span></td>
                      <td className="px-4 py-3">
                        <div className="flex gap-1">
                          <button onClick={() => printLetter(l, tenant)} title="Print letter (PDF)" className="rounded-lg p-1.5 text-slate-400 hover:bg-brand-50 hover:text-brand-600 dark:hover:bg-brand-950">
                            <Printer className="h-4 w-4" />
                          </button>
                          <button onClick={() => openEdit(l)} className="rounded-lg p-1.5 text-slate-400 hover:bg-brand-50 hover:text-brand-600 dark:hover:bg-brand-950">
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button onClick={() => handleDelete(l)} disabled={deletingId === l.id} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 disabled:opacity-50 dark:hover:bg-red-950">
                            {deletingId === l.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                          </button>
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

      <Modal isOpen={showAdd} onClose={() => { setShowAdd(false); setEditing(null); setForm(BLANK) }} title={editing ? `Edit ${editing.letter_no}` : 'New Letter of Demand'}>
        <form onSubmit={save} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Debtor Name *</label>
              <input value={form.debtorName} onChange={(e) => setForm((f) => ({ ...f, debtorName: e.target.value }))} required className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Amount Demanded *</label>
              <input type="number" min="0.01" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: stripLeadingZero(e.target.value) }))} required className={inputCls} />
            </div>
          </div>
          <div>
            <label className={labelCls}>Debtor Address</label>
            <input value={form.debtorAddress} onChange={(e) => setForm((f) => ({ ...f, debtorAddress: e.target.value }))} placeholder="Printed on the letter" className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Particulars of Claim *</label>
            <textarea value={form.particulars} onChange={(e) => setForm((f) => ({ ...f, particulars: e.target.value }))} required rows={3} placeholder="e.g. goods sold and delivered on invoice INV-042 dated 3 Nov 2026 which remains unpaid" className={inputCls} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Issue Date</label>
              <input type="date" value={form.issueDate} onChange={(e) => setForm((f) => ({ ...f, issueDate: e.target.value }))} required className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Deadline (days)</label>
              <input type="number" min="1" step="1" value={form.deadlineDays} onChange={(e) => setForm((f) => ({ ...f, deadlineDays: stripLeadingZero(e.target.value) }))} required className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Status</label>
              <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))} className={inputCls}>
                {STATUSES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Notes</label>
            <input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Internal notes — not printed" className={inputCls} />
          </div>
          <Button type="submit" variant="primary" disabled={saving} className="w-full justify-center">{saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Letter'}</Button>
        </form>
      </Modal>
    </div>
  )
}
