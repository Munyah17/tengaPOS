import { useState } from 'react'
import { DoorOpen, LogIn, LogOut } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import { fetchGateLog, saveGateLog, fetchFleetVehicles } from '@/lib/db'
import { formatDateTime } from '@/utils/formatters'
import { inp, cardCls, rowCls, theadCls, useWhTable } from './helpers'
import { Th, EmptyRow } from './shared'
import toast from 'react-hot-toast'
import { useEffect } from 'react'

const PURPOSES = ['delivery', 'collection', 'dispatch', 'visitor', 'maintenance', 'other']

export default function GateLog() {
  const { tenant, user } = useAuthStore()
  const { rows, loading, reload } = useWhTable(['whGate', tenant?.id], fetchGateLog)
  const [vehicles, setVehicles] = useState([])
  const [form, setForm] = useState({ direction: 'in', vehicle_reg: '', driver_name: '', purpose: 'delivery', seal_no: '', notes: '' })

  useEffect(() => {
    if (tenant?.id) fetchFleetVehicles(tenant.id).then(setVehicles).catch(() => {})
  }, [tenant?.id])

  const stamp = async (direction) => {
    if (!form.vehicle_reg.trim()) { toast.error('Vehicle registration required'); return }
    try {
      await saveGateLog(tenant.id, {
        direction, vehicle_reg: form.vehicle_reg.trim().toUpperCase(),
        driver_name: form.driver_name.trim() || null, purpose: form.purpose,
        seal_no: form.seal_no.trim() || null, notes: form.notes.trim() || null,
        logged_by: user.id,
      })
      toast.success(`Vehicle stamped ${direction === 'in' ? 'IN' : 'OUT'}`)
      setForm(f => ({ ...f, vehicle_reg: '', driver_name: '', seal_no: '', notes: '' }))
      reload()
    } catch { toast.error('Failed to log') }
  }

  return (
    <div className="space-y-4">
      {/* Stamp panel: the security-gate book — fast entry, in/out buttons */}
      <div className={`${cardCls} p-4`}>
        <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Gate stamp</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <input value={form.vehicle_reg} onChange={e => setForm(f => ({ ...f, vehicle_reg: e.target.value }))}
            placeholder="Vehicle reg *" list="wh-gate-vehicles" className={inp} />
          <datalist id="wh-gate-vehicles">{vehicles.map(v => <option key={v.id} value={v.reg_no} />)}</datalist>
          <input value={form.driver_name} onChange={e => setForm(f => ({ ...f, driver_name: e.target.value }))} placeholder="Driver name" className={inp} />
          <select value={form.purpose} onChange={e => setForm(f => ({ ...f, purpose: e.target.value }))} className={inp}>
            {PURPOSES.map(p => <option key={p} value={p} className="capitalize">{p}</option>)}
          </select>
          <input value={form.seal_no} onChange={e => setForm(f => ({ ...f, seal_no: e.target.value }))} placeholder="Seal no." className={inp} />
          <input value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Notes" className={inp} />
        </div>
        <div className="mt-3 flex gap-2">
          <button onClick={() => stamp('in')} className="flex items-center gap-2 rounded-xl bg-green-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-green-700">
            <LogIn className="h-4 w-4" /> Stamp IN
          </button>
          <button onClick={() => stamp('out')} className="flex items-center gap-2 rounded-xl bg-amber-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-amber-700">
            <LogOut className="h-4 w-4" /> Stamp OUT
          </button>
        </div>
      </div>

      <div className={cardCls}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className={theadCls}>
              {['Time', 'Dir', 'Vehicle', 'Driver', 'Purpose', 'Seal', 'By'].map(h => <Th key={h}>{h}</Th>)}
            </tr></thead>
            <tbody>
              {loading ? <EmptyRow cols={7} title="Loading…" />
                : rows.length === 0 ? <EmptyRow cols={7} icon={DoorOpen} title="No gate movements yet" />
                : rows.map(g => (
                  <tr key={g.id} className={rowCls}>
                    <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(g.created_at)}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${g.direction === 'in' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'}`}>
                        {g.direction.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{g.vehicle_reg}
                      {g.notes && <p className="text-xs font-normal text-slate-400">{g.notes}</p>}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{g.driver_name || '—'}</td>
                    <td className="px-4 py-3 text-xs capitalize text-slate-500">{g.purpose}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{g.seal_no || '—'}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">{g.users?.name || '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
