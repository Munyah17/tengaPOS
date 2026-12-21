import { useState, useEffect } from 'react'
import { Layers, Plus, Check, X } from 'lucide-react'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchLoadUnits, saveLoadUnit, updateLoadUnit, fetchWarehouseLocations, fetchCustomers } from '@/lib/db'
import { inp, cardCls, rowCls, theadCls, useWhTable } from './helpers'
import { Th, EmptyRow, StatusBadge } from './shared'
import toast from 'react-hot-toast'

const TYPES = ['pallet', 'crate', 'layer_board', 'other']
const STATUSES = ['available', 'in_use', 'with_customer', 'damaged', 'retired']

export default function LoadUnits() {
  const { tenant } = useAuthStore()
  const { rows, loading, reload } = useWhTable(['whUnits', tenant?.id], fetchLoadUnits)
  const [locations, setLocations] = useState([])
  const [customers, setCustomers] = useState([])
  const [show, setShow]   = useState(false)
  const [saving, setSave] = useState(false)
  const [pending, setPending] = useState(null) // { unit, status, customer_id, location_id }
  const [form, setForm]   = useState({ unit_type: 'pallet', code: '', count: '1', notes: '' })

  useEffect(() => {
    if (tenant?.id) {
      fetchWarehouseLocations(tenant.id).then(setLocations).catch(() => {})
      fetchCustomers(tenant.id).then(setCustomers).catch(() => {})
    }
  }, [tenant?.id])

  const save = async (e) => {
    e.preventDefault()
    const count = Math.max(1, parseInt(form.count) || 1)
    setSave(true)
    try {
      // Bulk-creates numbered units: pallet #1…#N under one code stem.
      const base = form.code.trim()
      for (let i = 0; i < count; i++) {
        const code = base ? (count > 1 ? `${base}-${i + 1}` : base) : null
        await saveLoadUnit(tenant.id, { unit_type: form.unit_type, code, notes: form.notes.trim() || null })
      }
      toast.success(count > 1 ? `${count} ${form.unit_type}s registered` : 'Unit registered')
      setShow(false); setForm({ unit_type: 'pallet', code: '', count: '1', notes: '' })
      reload()
    } catch (err) {
      toast.error(err.message?.includes('unique') ? 'A unit with that code already exists' : 'Failed to save')
    } finally { setSave(false) }
  }

  const confirmMove = async () => {
    const { unit: u, status, customer_id, location_id } = pending
    if (status === 'with_customer' && !customer_id) { toast.error('Pick the customer holding the unit'); return }
    setSave(true)
    try {
      await updateLoadUnit(u.id, {
        status,
        customer_id: status === 'with_customer' ? customer_id : null,
        location_id: location_id || null,
      })
      setPending(null)
      reload()
    } catch { toast.error('Failed') }
    finally { setSave(false) }
  }

  const locName = (l) => l ? [l.zone, l.bay, l.slot].filter(Boolean).join('/') : '—'
  const counts = rows.reduce((m, u) => { m[u.unit_type] = (m[u.unit_type] || 0) + 1; return m }, {})

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">
          Returnable packaging — {Object.entries(counts).map(([t, n]) => `${n} ${t.replace('_', ' ')}${n === 1 ? '' : 's'}`).join(' · ') || 'pallets, crates, layer boards'} tracked.
        </p>
        <button onClick={() => setShow(true)} className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
          <Plus className="h-4 w-4" /> Register units
        </button>
      </div>
      <div className={cardCls}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className={theadCls}>
              {['Type', 'Code', 'Status', 'Customer', 'Location', 'Move to'].map(h => <Th key={h}>{h}</Th>)}
            </tr></thead>
            <tbody>
              {loading ? <EmptyRow cols={6} title="Loading…" />
                : rows.length === 0 ? <EmptyRow cols={6} icon={Layers} title="No load units registered" hint="Pallets, crates and layer boards your customers return" />
                : rows.map(u => (
                  <tr key={u.id} className={rowCls}>
                    <td className="px-4 py-3 text-sm font-medium capitalize text-slate-900 dark:text-white">{u.unit_type.replace('_', ' ')}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{u.code || '—'}</td>
                    <td className="px-4 py-3"><StatusBadge value={u.status} /></td>
                    <td className="px-4 py-3 text-xs text-slate-500">{u.customers?.name || '—'}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{locName(u.warehouse_locations)}</td>
                    <td className="px-4 py-3">
                      {pending?.unit.id === u.id ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {pending.status === 'with_customer' && (
                            <select value={pending.customer_id} onChange={e => setPending(p => ({ ...p, customer_id: e.target.value }))}
                              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                              <option value="">Customer…</option>
                              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                          )}
                          <select value={pending.location_id || ''} onChange={e => setPending(p => ({ ...p, location_id: e.target.value }))}
                            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                            <option value="">Location…</option>
                            {locations.map(l => <option key={l.id} value={l.id}>{locName(l)}</option>)}
                          </select>
                          <button onClick={confirmMove} disabled={saving} className="rounded-lg bg-green-600 p-1.5 text-white hover:bg-green-700 disabled:opacity-50"><Check className="h-3.5 w-3.5" /></button>
                          <button onClick={() => setPending(null)} className="rounded-lg bg-slate-200 p-1.5 text-slate-600 hover:bg-slate-300 dark:bg-slate-800 dark:text-slate-400"><X className="h-3.5 w-3.5" /></button>
                        </div>
                      ) : (
                        <select value="" onChange={e => {
                          const s = e.target.value
                          if (s) setPending({ unit: u, status: s, customer_id: u.customer_id || '', location_id: u.location_id || '' })
                        }}
                          className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                          <option value="">Move to…</option>
                          {STATUSES.filter(s => s !== u.status).map(s => <option key={s} value={s} className="capitalize">{s.replace('_', ' ')}</option>)}
                        </select>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={show} onClose={() => setShow(false)} title="Register load units">
        <form onSubmit={save} className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Type</label>
              <select value={form.unit_type} onChange={e => setForm(f => ({ ...f, unit_type: e.target.value }))} className={inp}>
                {TYPES.map(t => <option key={t} value={t} className="capitalize">{t.replace('_', ' ')}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Code</label>
              <input value={form.code} onChange={e => setForm(f => ({ ...f, code: e.target.value }))} placeholder="PLT" className={inp} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">How many</label>
              <input type="number" min="1" step="1" value={form.count}
                onChange={e => setForm(f => ({ ...f, count: e.target.value }))} className={inp} />
            </div>
          </div>
          <p className="text-xs text-slate-400">More than one registers them numbered — e.g. PLT-1…PLT-20.</p>
          <input value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Notes (optional)" className={inp} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShow(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Register'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
