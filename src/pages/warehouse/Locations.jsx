import { useState } from 'react'
import { MapPin, Plus } from 'lucide-react'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchWarehouseLocations, saveWarehouseLocation, updateWarehouseLocation } from '@/lib/db'
import { stripLeadingZero } from '@/utils/formatters'
import { inp, cardCls, rowCls, theadCls, useWhTable } from './helpers'
import { Th, EmptyRow } from './shared'
import toast from 'react-hot-toast'

const PURPOSES = ['storage', 'receiving', 'dispatch', 'quarantine', 'returns', 'staff', 'other']

export default function Locations() {
  const { tenant } = useAuthStore()
  const { rows, loading, reload } = useWhTable(['whLocations', tenant?.id], fetchWarehouseLocations)
  const [show, setShow]   = useState(false)
  const [saving, setSave] = useState(false)
  const [form, setForm]   = useState({ zone: '', bay: '', slot: '', purpose: 'storage', capacity_units: '', notes: '' })

  const save = async (e) => {
    e.preventDefault()
    if (!form.zone.trim() || !form.bay.trim()) { toast.error('Zone and bay are required'); return }
    setSave(true)
    try {
      await saveWarehouseLocation(tenant.id, {
        zone: form.zone.trim(), bay: form.bay.trim(), slot: form.slot.trim() || null,
        purpose: form.purpose,
        capacity_units: form.capacity_units !== '' ? Number(form.capacity_units) : null,
        notes: form.notes.trim() || null,
      })
      toast.success('Location added')
      setShow(false); setForm({ zone: '', bay: '', slot: '', purpose: 'storage', capacity_units: '', notes: '' })
      reload()
    } catch (err) {
      toast.error(err.message?.includes('unique') ? 'That zone/bay/slot already exists' : 'Failed to save location')
    } finally { setSave(false) }
  }

  const locName = (l) => [l.zone, l.bay, l.slot].filter(Boolean).join(' / ')

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">Zones, bays and slots — receiving, dispatch, quarantine and storage areas with capacities.</p>
        <button onClick={() => setShow(true)} className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
          <Plus className="h-4 w-4" /> Add location
        </button>
      </div>

      <div className={cardCls}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className={theadCls}>
              {['Location', 'Purpose', 'Capacity', 'Status', ''].map(h => <Th key={h}>{h}</Th>)}
            </tr></thead>
            <tbody>
              {loading ? <EmptyRow cols={5} title="Loading…" />
                : rows.length === 0 ? <EmptyRow cols={5} icon={MapPin} title="No locations yet" hint="Define your zones and bays — e.g. Zone A / Bay 3" />
                : rows.map(l => (
                  <tr key={l.id} className={rowCls}>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">
                      {locName(l)}
                      {l.notes && <p className="text-xs font-normal text-slate-400">{l.notes}</p>}
                    </td>
                    <td className="px-4 py-3 text-xs capitalize text-slate-500">{l.purpose}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{l.capacity_units ?? '—'}</td>
                    <td className="px-4 py-3 text-xs">{l.is_active ? 'Active' : 'Inactive'}</td>
                    <td className="px-4 py-3 text-right">
                      <button onClick={async () => { try { await updateWarehouseLocation(l.id, { is_active: !l.is_active }); reload() } catch { toast.error('Failed') } }}
                        className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-50 dark:border-slate-700">
                        {l.is_active ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={show} onClose={() => setShow(false)} title="Add warehouse location">
        <form onSubmit={save} className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Zone *</label>
              <input value={form.zone} onChange={e => setForm(f => ({ ...f, zone: e.target.value }))} placeholder="A" className={inp} required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Bay *</label>
              <input value={form.bay} onChange={e => setForm(f => ({ ...f, bay: e.target.value }))} placeholder="3" className={inp} required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Slot</label>
              <input value={form.slot} onChange={e => setForm(f => ({ ...f, slot: e.target.value }))} placeholder="Top" className={inp} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Purpose</label>
              <select value={form.purpose} onChange={e => setForm(f => ({ ...f, purpose: e.target.value }))} className={inp}>
                {PURPOSES.map(p => <option key={p} value={p} className="capitalize">{p}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Capacity (units)</label>
              <input type="number" min="0" step="any" value={form.capacity_units}
                onChange={e => setForm(f => ({ ...f, capacity_units: stripLeadingZero(e.target.value) }))} className={inp} />
            </div>
          </div>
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
