import { useState, useEffect } from 'react'
import { Clock, Plus } from 'lucide-react'
import Modal from '@/components/common/Modal'
import DateInput from '@/components/common/DateInput'
import { useAuthStore } from '@/stores/authStore'
import { fetchTimesheets, saveTimesheet, updateTimesheet, fetchStaffPayroll } from '@/lib/db'
import { formatDateTime, stripLeadingZero, toLocalDateStr } from '@/utils/formatters'
import { inp, cardCls, rowCls, theadCls, useWhTable } from './helpers'
import { Th, EmptyRow } from './shared'
import toast from 'react-hot-toast'

const workedHrs = (t) => {
  if (!t.clock_in || !t.clock_out) return null
  const mins = (new Date(t.clock_out) - new Date(t.clock_in)) / 60000 - (t.break_minutes || 0)
  return mins > 0 ? (mins / 60).toFixed(2) : '0.00'
}

export default function Timesheets() {
  const { tenant, user } = useAuthStore()
  const { rows, loading, reload } = useWhTable(['whTimesheets', tenant?.id], fetchTimesheets)
  const [staff, setStaff] = useState([])
  const [show, setShow]   = useState(false)
  const [saving, setSave] = useState(false)
  const [form, setForm]   = useState({ user_id: '', work_date: toLocalDateStr(), clock_in: '', clock_out: '', break_minutes: '0', notes: '' })

  useEffect(() => {
    if (tenant?.id) fetchStaffPayroll(tenant.id).then(s => setStaff(s.filter(m => m.is_active !== false))).catch(() => {})
  }, [tenant?.id])

  const save = async (e) => {
    e.preventDefault()
    if (!form.user_id) { toast.error('Pick a staff member'); return }
    if (!form.clock_in) { toast.error('Clock-in time required'); return }
    setSave(true)
    try {
      await saveTimesheet(tenant.id, {
        user_id: form.user_id, work_date: form.work_date,
        clock_in: new Date(`${form.work_date}T${form.clock_in}`).toISOString(),
        clock_out: form.clock_out ? new Date(`${form.work_date}T${form.clock_out}`).toISOString() : null,
        break_minutes: parseInt(form.break_minutes) || 0,
        notes: form.notes.trim() || null, recorded_by: user.id,
      })
      toast.success('Timesheet saved'); setShow(false)
      setForm({ user_id: '', work_date: toLocalDateStr(), clock_in: '', clock_out: '', break_minutes: '0', notes: '' })
      reload()
    } catch { toast.error('Failed to save') } finally { setSave(false) }
  }

  const clockOut = async (t) => {
    try {
      await updateTimesheet(t.id, { clock_out: new Date().toISOString() })
      reload(); toast.success(`Clocked out ${t.users?.name || 'staff member'}`)
    } catch { toast.error('Failed') }
  }

  const open = rows.filter(t => !t.clock_out)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">
          Actual hours worked vs the roster. {open.length > 0 && <span className="font-semibold text-amber-600">{open.length} still clocked in.</span>}
        </p>
        <button onClick={() => setShow(true)} className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
          <Plus className="h-4 w-4" /> Add timesheet
        </button>
      </div>
      <div className={cardCls}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className={theadCls}>
              {['Staff', 'Date', 'Clock In', 'Clock Out', 'Break', 'Hours', 'Notes', ''].map(h => <Th key={h}>{h}</Th>)}
            </tr></thead>
            <tbody>
              {loading ? <EmptyRow cols={8} title="Loading…" />
                : rows.length === 0 ? <EmptyRow cols={8} icon={Clock} title="No timesheets yet" hint="Clock staff in/out against the shift roster" />
                : rows.map(t => (
                  <tr key={t.id} className={rowCls}>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{t.users?.name || '—'}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{t.work_date}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(t.clock_in)}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{t.clock_out ? formatDateTime(t.clock_out) : <span className="font-semibold text-amber-600">open</span>}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{t.break_minutes ? `${t.break_minutes}m` : '—'}</td>
                    <td className="px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">{workedHrs(t) ?? '—'}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">{t.notes || '—'}</td>
                    <td className="px-4 py-3 text-right">
                      {!t.clock_out && (
                        <button onClick={() => clockOut(t)}
                          className="rounded-lg border border-green-200 px-2.5 py-1 text-xs font-semibold text-green-600 hover:bg-green-50 dark:border-green-900/40">
                          Clock out
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={show} onClose={() => setShow(false)} title="Add timesheet">
        <form onSubmit={save} className="space-y-4">
          <select value={form.user_id} onChange={e => setForm(f => ({ ...f, user_id: e.target.value }))} className={inp} required>
            <option value="">Staff member…</option>
            {staff.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <div className="grid grid-cols-3 gap-3">
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Date</label>
              <DateInput value={form.work_date} onChange={e => setForm(f => ({ ...f, work_date: e.target.value }))} /></div>
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Clock in *</label>
              <input type="time" value={form.clock_in} onChange={e => setForm(f => ({ ...f, clock_in: e.target.value }))} className={inp} required /></div>
            <div><label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Clock out</label>
              <input type="time" value={form.clock_out} onChange={e => setForm(f => ({ ...f, clock_out: e.target.value }))} className={inp} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <input type="number" min="0" value={form.break_minutes} onChange={e => setForm(f => ({ ...f, break_minutes: stripLeadingZero(e.target.value) }))} placeholder="Break (minutes)" className={inp} />
            <input value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Notes" className={inp} />
          </div>
          <p className="text-xs text-slate-400">Leave clock-out empty for someone still on shift — close it later with one tap.</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShow(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
