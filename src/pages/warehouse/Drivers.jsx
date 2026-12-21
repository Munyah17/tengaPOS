import { useState } from 'react'
import { IdCard, Plus } from 'lucide-react'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchDrivers, saveDriver, updateDriver } from '@/lib/db'
import { inp, cardCls, rowCls, theadCls, useWhTable } from './helpers'
import { Th, EmptyRow, StatusBadge } from './shared'
import toast from 'react-hot-toast'

export default function Drivers() {
  const { tenant } = useAuthStore()
  const { rows, loading, reload } = useWhTable(['whDrivers', tenant?.id], fetchDrivers)
  const [show, setShow]   = useState(false)
  const [saving, setSave] = useState(false)
  const [form, setForm]   = useState({ name: '', phone: '', license_no: '', license_class: '', notes: '' })

  const save = async (e) => {
    e.preventDefault()
    if (!form.name.trim()) { toast.error('Name required'); return }
    setSave(true)
    try {
      await saveDriver(tenant.id, {
        name: form.name.trim(), phone: form.phone.trim() || null,
        license_no: form.license_no.trim() || null, license_class: form.license_class.trim() || null,
        notes: form.notes.trim() || null,
      })
      toast.success('Driver added'); setShow(false)
      setForm({ name: '', phone: '', license_no: '', license_class: '', notes: '' })
      reload()
    } catch { toast.error('Failed to save') } finally { setSave(false) }
  }

  const toggle = async (d) => {
    try { await updateDriver(d.id, { status: d.status === 'active' ? 'inactive' : 'active' }); reload() } catch { toast.error('Failed') }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">Driver register — licenses, classes, availability for dispatch runs.</p>
        <button onClick={() => setShow(true)} className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
          <Plus className="h-4 w-4" /> Add driver
        </button>
      </div>
      <div className={cardCls}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className={theadCls}>
              {['Driver', 'Phone', 'License', 'Class', 'Status', ''].map(h => <Th key={h}>{h}</Th>)}
            </tr></thead>
            <tbody>
              {loading ? <EmptyRow cols={6} title="Loading…" />
                : rows.length === 0 ? <EmptyRow cols={6} icon={IdCard} title="No drivers registered" />
                : rows.map(d => (
                  <tr key={d.id} className={rowCls}>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{d.name}
                      {d.notes && <p className="text-xs font-normal text-slate-400">{d.notes}</p>}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{d.phone || '—'}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{d.license_no || '—'}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{d.license_class || '—'}</td>
                    <td className="px-4 py-3"><StatusBadge value={d.status} /></td>
                    <td className="px-4 py-3 text-right">
                      <button onClick={() => toggle(d)} className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-50 dark:border-slate-700">
                        {d.status === 'active' ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={show} onClose={() => setShow(false)} title="Add driver">
        <form onSubmit={save} className="space-y-4">
          <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Full name *" className={inp} required />
          <div className="grid grid-cols-2 gap-3">
            <input value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} placeholder="Phone" className={inp} />
            <input value={form.license_class} onChange={e => setForm(f => ({ ...f, license_class: e.target.value }))} placeholder="License class (e.g. 4)" className={inp} />
          </div>
          <input value={form.license_no} onChange={e => setForm(f => ({ ...f, license_no: e.target.value }))} placeholder="License number" className={inp} />
          <input value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Notes (optional)" className={inp} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShow(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Add'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
