import { useState } from 'react'
import { ShieldCheck, Plus, X } from 'lucide-react'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchSheqChecks, saveSheqCheck } from '@/lib/db'
import { formatDateTime } from '@/utils/formatters'
import { inp, cardCls, rowCls, theadCls, useWhTable } from './helpers'
import { Th, EmptyRow, StatusBadge } from './shared'
import toast from 'react-hot-toast'

const CATEGORIES = ['cleaning', 'safety', 'security', 'equipment', 'lighting', 'organising', 'other']

export default function SheqChecks() {
  const { tenant, user } = useAuthStore()
  const { rows, loading, reload } = useWhTable(['whSheq', tenant?.id], fetchSheqChecks)
  const [show, setShow]   = useState(false)
  const [saving, setSave] = useState(false)
  const [items, setItems] = useState([''])
  const [form, setForm]   = useState({ area: '', category: 'cleaning', result: 'pass', corrective_action: '' })

  const save = async (e) => {
    e.preventDefault()
    if (!form.area.trim()) { toast.error('Area is required'); return }
    const checklist = items.map(i => i.trim()).filter(Boolean).map(item => ({ item, ok: form.result === 'pass' }))
    setSave(true)
    try {
      await saveSheqCheck(tenant.id, {
        area: form.area.trim(), category: form.category,
        checklist, result: form.result,
        corrective_action: form.corrective_action.trim() || null,
        checked_by: user.id,
      })
      toast.success('Check recorded'); setShow(false)
      setItems(['']); setForm({ area: '', category: 'cleaning', result: 'pass', corrective_action: '' })
      reload()
    } catch { toast.error('Failed to save') } finally { setSave(false) }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">SHEQ & housekeeping inspections — cleaning, safety, security, lighting. Fails need a corrective action.</p>
        <button onClick={() => setShow(true)} className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
          <Plus className="h-4 w-4" /> Record check
        </button>
      </div>
      <div className={cardCls}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className={theadCls}>
              {['When', 'Area', 'Category', 'Items checked', 'Result', 'Corrective action', 'By'].map(h => <Th key={h}>{h}</Th>)}
            </tr></thead>
            <tbody>
              {loading ? <EmptyRow cols={7} title="Loading…" />
                : rows.length === 0 ? <EmptyRow cols={7} icon={ShieldCheck} title="No checks recorded" hint="Record daily housekeeping and SHEQ walk-throughs" />
                : rows.map(c => (
                  <tr key={c.id} className={rowCls}>
                    <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(c.checked_at)}</td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{c.area}</td>
                    <td className="px-4 py-3 text-xs capitalize text-slate-500">{c.category}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">
                      {Array.isArray(c.checklist) && c.checklist.length ? c.checklist.map(i => i.item).join(', ') : '—'}
                    </td>
                    <td className="px-4 py-3"><StatusBadge value={c.result} /></td>
                    <td className="px-4 py-3 text-xs text-slate-500">{c.corrective_action || '—'}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">{c.users?.name || '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={show} onClose={() => setShow(false)} title="Record SHEQ check">
        <form onSubmit={save} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <input value={form.area} onChange={e => setForm(f => ({ ...f, area: e.target.value }))} placeholder="Area * (e.g. Bay 3, Yard, Cold room)" className={inp} required />
            <select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} className={inp}>
              {CATEGORIES.map(c => <option key={c} value={c} className="capitalize">{c}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Checklist items</label>
            <div className="space-y-1.5">
              {items.map((it, i) => (
                <div key={i} className="flex gap-2">
                  <input value={it} onChange={e => setItems(prev => prev.map((x, j) => j === i ? e.target.value : x))}
                    placeholder={i === 0 ? 'e.g. Floors swept and dry' : 'Add item'} className={inp} />
                  {items.length > 1 && (
                    <button type="button" onClick={() => setItems(prev => prev.filter((_, j) => j !== i))} className="p-1 text-slate-400 hover:text-red-500"><X className="h-4 w-4" /></button>
                  )}
                </div>
              ))}
            </div>
            <button type="button" onClick={() => setItems(prev => [...prev, ''])}
              className="mt-2 flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700">
              <Plus className="h-3 w-3" /> Add item
            </button>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Result</label>
            <select value={form.result} onChange={e => setForm(f => ({ ...f, result: e.target.value }))} className={inp}>
              <option value="pass">Pass</option>
              <option value="attention">Attention needed</option>
              <option value="fail">Fail</option>
            </select>
          </div>
          {form.result !== 'pass' && (
            <textarea value={form.corrective_action} onChange={e => setForm(f => ({ ...f, corrective_action: e.target.value }))}
              placeholder="Corrective action required *" rows={2} className={inp} required={form.result !== 'pass'} />
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShow(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Record'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
