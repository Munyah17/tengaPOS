import { useState } from 'react'
import { Truck, Plus, Wrench, ClipboardCheck, ChevronDown, ChevronUp } from 'lucide-react'
import Modal from '@/components/common/Modal'
import DateInput from '@/components/common/DateInput'
import { useAuthStore } from '@/stores/authStore'
import {
  fetchFleetVehicles, saveFleetVehicle, updateFleetVehicle,
  fetchServiceRecords, saveServiceRecord,
  fetchEquipmentLogs, saveEquipmentLog,
} from '@/lib/db'
import { formatCurrency, stripLeadingZero, toLocalDateStr } from '@/utils/formatters'
import { inp, cardCls, useWhTable } from './helpers'
import { StatusBadge } from './shared'
import toast from 'react-hot-toast'

const TYPES = ['truck', 'van', 'bakkie', 'forklift', 'other']
const STATUSES = ['active', 'in_service', 'downed', 'retired']
const SERVICE_TYPES = ['service', 'repair', 'inspection', 'other']

export default function Fleet() {
  const { tenant, user } = useAuthStore()
  const { rows: vehicles, loading, reload } = useWhTable(['whFleet', tenant?.id], fetchFleetVehicles)
  const [expanded, setExpanded] = useState(null)
  const [serviceRows, setServiceRows] = useState([])
  const [logRows, setLogRows]         = useState([])
  const [modal, setModal]   = useState(null) // 'vehicle' | 'service' | 'log'
  const [saving, setSave]   = useState(false)
  const [vehForm, setVehForm] = useState({ reg_no: '', name: '', vehicle_type: 'truck', make: '', model: '', year: '', capacity_tonnes: '', odo_km: '', next_service_date: '', notes: '' })
  const [svcForm, setSvcForm] = useState({ service_date: toLocalDateStr(), service_type: 'service', odo_km: '', engine_hours: '', cost: '', provider: '', next_due_date: '', notes: '' })
  const [logForm, setLogForm] = useState({ log_date: toLocalDateStr(), shift_label: '', hours_run: '', issues: '', result: 'pass' })
  const [forVehicle, setForVehicle] = useState(null)

  const expand = async (v) => {
    if (expanded === v.id) { setExpanded(null); return }
    setExpanded(v.id)
    fetchServiceRecords(tenant.id, v.id).then(setServiceRows)
    if (v.vehicle_type === 'forklift') fetchEquipmentLogs(tenant.id, v.id).then(setLogRows)
  }

  const saveVehicle = async (e) => {
    e.preventDefault()
    setSave(true)
    try {
      await saveFleetVehicle(tenant.id, {
        reg_no: vehForm.reg_no.trim().toUpperCase(), name: vehForm.name.trim() || null,
        vehicle_type: vehForm.vehicle_type, make: vehForm.make.trim() || null,
        model: vehForm.model.trim() || null, year: vehForm.year ? parseInt(vehForm.year) : null,
        capacity_tonnes: vehForm.capacity_tonnes !== '' ? Number(vehForm.capacity_tonnes) : null,
        odo_km: vehForm.odo_km !== '' ? Number(vehForm.odo_km) : null,
        next_service_date: vehForm.next_service_date || null, notes: vehForm.notes.trim() || null,
      })
      toast.success('Vehicle added'); setModal(null); reload()
    } catch (err) {
      toast.error(err.message?.includes('unique') ? 'Reg number already registered' : 'Failed to save')
    } finally { setSave(false) }
  }

  const saveService = async (e) => {
    e.preventDefault()
    setSave(true)
    try {
      await saveServiceRecord(tenant.id, {
        vehicle_id: forVehicle.id, service_date: svcForm.service_date,
        service_type: svcForm.service_type,
        odo_km: svcForm.odo_km !== '' ? Number(svcForm.odo_km) : null,
        engine_hours: svcForm.engine_hours !== '' ? Number(svcForm.engine_hours) : null,
        cost: svcForm.cost !== '' ? Number(svcForm.cost) : null,
        provider: svcForm.provider.trim() || null,
        next_due_date: svcForm.next_due_date || null,
        notes: svcForm.notes.trim() || null, created_by: user.id,
      })
      toast.success('Service record saved'); setModal(null)
      fetchServiceRecords(tenant.id, forVehicle.id).then(setServiceRows)
    } catch { toast.error('Failed to save') } finally { setSave(false) }
  }

  const saveLog = async (e) => {
    e.preventDefault()
    setSave(true)
    try {
      await saveEquipmentLog(tenant.id, {
        vehicle_id: forVehicle.id, log_date: logForm.log_date,
        shift_label: logForm.shift_label.trim() || null,
        hours_run: logForm.hours_run !== '' ? Number(logForm.hours_run) : null,
        issues: logForm.issues.trim() || null, result: logForm.result,
        logged_by: user.id,
      })
      toast.success('Forklift log saved'); setModal(null)
      fetchEquipmentLogs(tenant.id, forVehicle.id).then(setLogRows)
    } catch { toast.error('Failed to save') } finally { setSave(false) }
  }

  const setStatus = async (v, status) => {
    try { await updateFleetVehicle(v.id, { status }); reload() } catch { toast.error('Failed') }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">Delivery fleet and forklifts — service records, daily forklift logs, status.</p>
        <button onClick={() => setModal('vehicle')} className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
          <Plus className="h-4 w-4" /> Add vehicle
        </button>
      </div>

      <div className="space-y-3">
        {loading ? <div className="py-12 text-center text-sm text-slate-400">Loading…</div>
          : vehicles.length === 0 ? (
            <div className={`${cardCls} py-16 text-center`}>
              <Truck className="mx-auto mb-3 h-10 w-10 text-slate-300 dark:text-slate-700" />
              <p className="text-sm font-medium text-slate-500">No vehicles registered</p>
            </div>
          ) : vehicles.map(v => (
            <div key={v.id} className={cardCls}>
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="flex items-center gap-4">
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white">{v.reg_no}{v.name ? ` — ${v.name}` : ''}</p>
                    <p className="text-xs capitalize text-slate-500">
                      {v.vehicle_type}{[v.make, v.model, v.year].filter(Boolean).length ? ` · ${[v.make, v.model, v.year].filter(Boolean).join(' ')}` : ''}
                      {v.capacity_tonnes ? ` · ${v.capacity_tonnes}t` : ''}
                      {v.odo_km ? ` · ${v.odo_km} km` : ''}
                    </p>
                    {v.next_service_date && <p className="text-xs text-amber-600">Service due {v.next_service_date}</p>}
                  </div>
                  <StatusBadge value={v.status} />
                </div>
                <div className="flex items-center gap-2">
                  <select value={v.status} onChange={e => setStatus(v, e.target.value)}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                    {STATUSES.map(s => <option key={s} value={s} className="capitalize">{s.replace('_', ' ')}</option>)}
                  </select>
                  <button onClick={() => { setForVehicle(v); setModal('service') }}
                    className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
                    <Wrench className="h-3 w-3" /> Service
                  </button>
                  {v.vehicle_type === 'forklift' && (
                    <button onClick={() => { setForVehicle(v); setModal('log') }}
                      className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
                      <ClipboardCheck className="h-3 w-3" /> Daily log
                    </button>
                  )}
                  <button onClick={() => expand(v)}
                    className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
                    {expanded === v.id ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />} History
                  </button>
                </div>
              </div>
              {expanded === v.id && (
                <div className="grid gap-4 border-t border-slate-200 px-5 py-4 dark:border-slate-800 sm:grid-cols-2">
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Service records</p>
                    {serviceRows.length === 0 ? <p className="text-xs text-slate-400">None yet</p> : (
                      <div className="space-y-1.5">
                        {serviceRows.map(s => (
                          <div key={s.id} className="rounded-lg border border-slate-100 px-3 py-2 text-xs dark:border-slate-800">
                            <span className="font-medium capitalize text-slate-700 dark:text-slate-300">{s.service_type}</span>
                            <span className="text-slate-400"> · {s.service_date}{s.provider ? ` · ${s.provider}` : ''}{s.cost ? ` · ${formatCurrency(s.cost)}` : ''}</span>
                            {s.notes && <p className="text-slate-400">{s.notes}</p>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {v.vehicle_type === 'forklift' && (
                    <div>
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Daily logs</p>
                      {logRows.length === 0 ? <p className="text-xs text-slate-400">None yet</p> : (
                        <div className="space-y-1.5">
                          {logRows.slice(0, 8).map(l => (
                            <div key={l.id} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-xs dark:border-slate-800">
                              <span className="text-slate-700 dark:text-slate-300">{l.log_date}{l.hours_run ? ` · ${l.hours_run}h` : ''}{l.shift_label ? ` · ${l.shift_label}` : ''}</span>
                              <StatusBadge value={l.result} />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
      </div>

      <Modal isOpen={modal === 'vehicle'} onClose={() => setModal(null)} title="Add fleet vehicle">
        <form onSubmit={saveVehicle} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Reg number *</label>
              <input value={vehForm.reg_no} onChange={e => setVehForm(f => ({ ...f, reg_no: e.target.value }))} placeholder="AEG 1234" className={inp} required /></div>
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Type</label>
              <select value={vehForm.vehicle_type} onChange={e => setVehForm(f => ({ ...f, vehicle_type: e.target.value }))} className={inp}>
                {TYPES.map(t => <option key={t} value={t} className="capitalize">{t}</option>)}
              </select></div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <input value={vehForm.make} onChange={e => setVehForm(f => ({ ...f, make: e.target.value }))} placeholder="Make" className={inp} />
            <input value={vehForm.model} onChange={e => setVehForm(f => ({ ...f, model: e.target.value }))} placeholder="Model" className={inp} />
            <input type="number" value={vehForm.year} onChange={e => setVehForm(f => ({ ...f, year: e.target.value }))} placeholder="Year" className={inp} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Capacity (t)</label>
              <input type="number" min="0" step="any" value={vehForm.capacity_tonnes} onChange={e => setVehForm(f => ({ ...f, capacity_tonnes: stripLeadingZero(e.target.value) }))} className={inp} /></div>
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Odometer (km)</label>
              <input type="number" min="0" step="any" value={vehForm.odo_km} onChange={e => setVehForm(f => ({ ...f, odo_km: stripLeadingZero(e.target.value) }))} className={inp} /></div>
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Next service</label>
              <DateInput value={vehForm.next_service_date} onChange={e => setVehForm(f => ({ ...f, next_service_date: e.target.value }))} /></div>
          </div>
          <input value={vehForm.name} onChange={e => setVehForm(f => ({ ...f, name: e.target.value }))} placeholder="Name / call sign (optional)" className={inp} />
          <input value={vehForm.notes} onChange={e => setVehForm(f => ({ ...f, notes: e.target.value }))} placeholder="Notes (optional)" className={inp} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModal(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Add'}</button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={modal === 'service'} onClose={() => setModal(null)} title={`Service record — ${forVehicle?.reg_no || ''}`}>
        <form onSubmit={saveService} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Date</label>
              <DateInput value={svcForm.service_date} onChange={e => setSvcForm(f => ({ ...f, service_date: e.target.value }))} /></div>
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Type</label>
              <select value={svcForm.service_type} onChange={e => setSvcForm(f => ({ ...f, service_type: e.target.value }))} className={inp}>
                {SERVICE_TYPES.map(t => <option key={t} value={t} className="capitalize">{t}</option>)}
              </select></div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <input type="number" min="0" step="any" value={svcForm.odo_km} onChange={e => setSvcForm(f => ({ ...f, odo_km: stripLeadingZero(e.target.value) }))} placeholder="Odometer km" className={inp} />
            <input type="number" min="0" step="any" value={svcForm.engine_hours} onChange={e => setSvcForm(f => ({ ...f, engine_hours: stripLeadingZero(e.target.value) }))} placeholder="Engine hrs" className={inp} />
            <input type="number" min="0" step="any" value={svcForm.cost} onChange={e => setSvcForm(f => ({ ...f, cost: stripLeadingZero(e.target.value) }))} placeholder="Cost" className={inp} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <input value={svcForm.provider} onChange={e => setSvcForm(f => ({ ...f, provider: e.target.value }))} placeholder="Service provider" className={inp} />
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Next due</label>
              <DateInput value={svcForm.next_due_date} onChange={e => setSvcForm(f => ({ ...f, next_due_date: e.target.value }))} /></div>
          </div>
          <input value={svcForm.notes} onChange={e => setSvcForm(f => ({ ...f, notes: e.target.value }))} placeholder="Work done / notes" className={inp} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModal(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={modal === 'log'} onClose={() => setModal(null)} title={`Forklift daily log — ${forVehicle?.reg_no || ''}`}>
        <form onSubmit={saveLog} className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Date</label>
              <DateInput value={logForm.log_date} onChange={e => setLogForm(f => ({ ...f, log_date: e.target.value }))} /></div>
            <input value={logForm.shift_label} onChange={e => setLogForm(f => ({ ...f, shift_label: e.target.value }))} placeholder="Shift (e.g. Day)" className={`${inp} self-end`} />
            <input type="number" min="0" step="any" value={logForm.hours_run} onChange={e => setLogForm(f => ({ ...f, hours_run: stripLeadingZero(e.target.value) }))} placeholder="Hours run" className={`${inp} self-end`} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Pre-use check result</label>
            <select value={logForm.result} onChange={e => setLogForm(f => ({ ...f, result: e.target.value }))} className={inp}>
              <option value="pass">Pass — safe to operate</option>
              <option value="attention">Attention — monitor</option>
              <option value="fail">Fail — do not operate</option>
            </select>
          </div>
          <textarea value={logForm.issues} onChange={e => setLogForm(f => ({ ...f, issues: e.target.value }))}
            placeholder="Issues found (forks, hydraulics, tyres, horn, leaks…) — optional" rows={3} className={inp} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModal(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save log'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
