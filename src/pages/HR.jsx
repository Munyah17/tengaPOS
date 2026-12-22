import { useState, useEffect, Fragment } from 'react'
import { motion } from 'framer-motion'
import { Users, DollarSign, Calendar, ChevronDown, ChevronUp, Edit2, Trash2, Download, FileText, Plus, X, SlidersHorizontal, Banknote } from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import DateInput from '@/components/common/DateInput'
import { loadWithOfflineCache } from '@/lib/offlineCache'
import {
  fetchStaffPayroll, updateStaffPay, saveStaffAllowances,
  fetchPayrollRuns, fetchPayrollEntries,
  savePayrollRun, deletePayrollRun, updatePayrollRunStatus,
  fetchPayrollSettings, savePayrollSettings, PAYROLL_FEATURE_DEFAULTS, PAYROLL_CONFIG_DEFAULTS,
  fetchPayrollAdvances, createPayrollAdvance, repayPayrollAdvance, cancelPayrollAdvance,
} from '@/lib/db'
import { exportToCSV } from '@/utils/exportUtils'
import { downloadPayslipPdf, downloadPayslipsPdf } from '@/utils/payslipPdf'
import { formatCurrency, toLocalDateStr, stripLeadingZero } from '@/utils/formatters'
import toast from 'react-hot-toast'

const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'casual', 'contract']
const PAY_TYPES       = ['monthly', 'weekly', 'hourly', 'daily']
const ET_LABELS = { full_time: 'Full Time', part_time: 'Part Time', casual: 'Casual', contract: 'Contract' }
const PT_LABELS = { monthly: 'Monthly', weekly: 'Weekly', hourly: 'Hourly', daily: 'Daily' }

const STATUS_CFG = {
  draft:     { label: 'Draft',     cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' },
  processed: { label: 'Processed', cls: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' },
  paid:      { label: 'Paid',      cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
}

// Vendor-managed pay elements -- which quick-adds show in the run
// editor, keyed to payroll_settings.features.
const EARNING_PRESETS = [
  { key: 'overtime', label: 'Overtime' },
  { key: 'bonus',    label: 'Bonus' },
  { key: 'per_diem', label: 'Per Diem' },
  { key: 'claims',   label: 'Claim Reimbursement' },
]
const DEDUCTION_PRESETS = [
  { key: 'pension',  label: 'Pension' },
]
const ALLOWANCE_PRESETS = ['Housing', 'Food', 'Transport', 'Welfare']

const FEATURE_LABELS = {
  overtime:   { label: 'Overtime',          desc: 'Extra-hours earning lines' },
  bonus:      { label: 'Bonuses',           desc: 'One-off bonus earning lines' },
  allowances: { label: 'Allowances',        desc: 'Recurring housing / food / transport / welfare per employee' },
  per_diem:   { label: 'Per Diems',         desc: 'Daily subsistence earning lines' },
  claims:     { label: 'Claims',            desc: 'Expense claim reimbursements' },
  hourly:     { label: 'Hourly Wage',       desc: 'Hours × rate for hourly-paid staff' },
  advances:   { label: 'Salary Advances',   desc: 'Advance register + recovery deductions' },
  ewa:        { label: 'Earned Wage Access', desc: 'Let staff draw earned pay early, recovered from payroll' },
  pension:    { label: 'Pension',           desc: 'Additional pension deduction beyond NSSA' },
}

// Per-element parameters on the same settings tab. Elements not listed
// here (bonus/claims/hourly) carry no extra knobs -- the toggle is their
// whole config. Blank number = unconstrained.
const CONFIG_FIELDS = {
  overtime:  [{ key: 'rate',       label: 'Multiplier',          hint: '× base rate',            step: '0.05', min: '1' }],
  allowances:[{ key: 'types',      label: 'Allowance types',     hint: 'comma separated',        type: 'text' }],
  per_diem:  [{ key: 'rate',       label: 'Default daily rate',  hint: '$ per day',              step: '0.01', min: '0' }],
  advances:  [{ key: 'maxPercent', label: 'Cap per advance',     hint: '% of base pay, blank = no cap', step: '1', min: '1', max: '100' }],
  ewa:       [{ key: 'maxPercent', label: 'Max draw',            hint: '% of base pay',          step: '1', min: '1', max: '100' }],
  pension:   [{ key: 'rate',       label: 'Contribution rate',   hint: '% of gross, blank = manual', step: '0.5', min: '0', max: '100' }],
}

const allowanceTypeList = (config) => {
  const t = config.allowances?.types
  const list = Array.isArray(t) ? t : String(t || '').split(',').map((s) => s.trim()).filter(Boolean)
  return list.length ? list : ALLOWANCE_PRESETS
}

const ADV_STATUS = {
  outstanding: { label: 'Outstanding', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400' },
  repaid:      { label: 'Repaid',      cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  cancelled:   { label: 'Cancelled',   cls: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400' },
}

const today          = toLocalDateStr()
const firstOfMonth   = toLocalDateStr(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
const currentMonthLabel = new Date().toLocaleString('default', { month: 'long', year: 'numeric' })

// ── Pay Rate Row ───────────────────────────────────────────────────────────────
function PayRateRow({ member, onSaved, features, config, tenantId }) {
  const [editing, setSaving_] = useState(false)
  const [saving, setSaving]   = useState(false)
  const [form, setForm] = useState({
    employment_type: member.employment_type || 'full_time',
    pay_type:        member.pay_type        || 'monthly',
    base_pay:        member.base_pay        || 0,
    national_id:      member.national_id      || '',
    date_of_joining:  member.date_of_joining  || '',
    department:       member.department       || '',
    bank_name:        member.bank_name        || '',
    bank_branch:      member.bank_branch      || '',
    bank_account_no:  member.bank_account_no  || '',
    phone:            member.phone            || '',
  })
  // Recurring pay elements (housing/food/transport/welfare/custom) --
  // seeded into every payroll run's earnings lines for this employee.
  const [allowances, setAllowances] = useState(
    (member.staff_allowances || []).map(a => ({ ...a, amount: String(a.amount) }))
  )

  const sel = 'rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white'

  const handleSave = async () => {
    setSaving(true)
    try {
      await updateStaffPay(member.id, {
        employmentType: form.employment_type,
        payType: form.pay_type,
        basePay: parseFloat(form.base_pay) || 0,
        details: {
          national_id:     form.national_id.trim()     || null,
          date_of_joining: form.date_of_joining        || null,
          department:      form.department.trim()      || null,
          bank_name:       form.bank_name.trim()       || null,
          bank_branch:     form.bank_branch.trim()     || null,
          bank_account_no: form.bank_account_no.trim() || null,
          phone:           form.phone.trim()           || null,
        },
      })
      if (features?.allowances !== false) {
        await saveStaffAllowances(tenantId, member.id, allowances)
      }
      onSaved(member.id, { ...form, staff_allowances: allowances })
      setSaving_(false)
      toast.success(`Updated pay for ${member.name}`)
    } catch {
      toast.error('Failed to update pay rate')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
    <tr className="border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50">
      <td className="px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-100 text-xs font-bold text-brand-700 dark:bg-brand-900/40 dark:text-brand-400">
            {member.name?.[0]?.toUpperCase()}
          </div>
          <div>
            <p className="text-sm font-semibold text-slate-900 dark:text-white">{member.name}</p>
            <p className="text-xs capitalize text-slate-500">{(member.role || '').replace('_', ' ')}</p>
            <p className="text-xs text-slate-400">{[member.email, member.phone].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
      </td>
      <td className="px-4 py-3 text-sm text-slate-500">{member.branches?.name || '-'}</td>
      <td className="px-4 py-3">
        {editing ? (
          <select value={form.employment_type} onChange={e => setForm(f => ({ ...f, employment_type: e.target.value }))} className={sel}>
            {EMPLOYMENT_TYPES.map(t => <option key={t} value={t}>{ET_LABELS[t]}</option>)}
          </select>
        ) : <span className="text-sm text-slate-700 dark:text-slate-300">{ET_LABELS[member.employment_type || 'full_time']}</span>}
      </td>
      <td className="px-4 py-3">
        {editing ? (
          <select value={form.pay_type} onChange={e => setForm(f => ({ ...f, pay_type: e.target.value }))} className={sel}>
            {PAY_TYPES.map(t => <option key={t} value={t}>{PT_LABELS[t]}</option>)}
          </select>
        ) : <span className="text-sm text-slate-700 dark:text-slate-300">{PT_LABELS[member.pay_type || 'monthly']}</span>}
      </td>
      <td className="px-4 py-3">
        {editing ? (
          <input type="number" value={form.base_pay} step="0.01" min="0"
            onChange={e => setForm(f => ({ ...f, base_pay: stripLeadingZero(e.target.value) }))}
            className={`${sel} w-28`} />
        ) : <span className="text-sm font-semibold text-slate-900 dark:text-white">{formatCurrency(member.base_pay || 0)}</span>}
      </td>
      <td className="px-4 py-3">
        {editing ? (
          <div className="flex gap-1.5">
            <button onClick={handleSave} disabled={saving}
              className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50">
              {saving ? '…' : 'Save'}
            </button>
            <button onClick={() => { setSaving_(false); setForm({ employment_type: member.employment_type || 'full_time', pay_type: member.pay_type || 'monthly', base_pay: member.base_pay || 0, national_id: member.national_id || '', date_of_joining: member.date_of_joining || '', department: member.department || '', bank_name: member.bank_name || '', bank_branch: member.bank_branch || '', bank_account_no: member.bank_account_no || '', phone: member.phone || '' }); setAllowances((member.staff_allowances || []).map(a => ({ ...a, amount: String(a.amount) }))) }}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
              Cancel
            </button>
          </div>
        ) : (
          <button onClick={() => setSaving_(true)}
            className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
            <Edit2 className="h-3 w-3" /> Edit
          </button>
        )}
      </td>
    </tr>
    {/* Payslip identity block (Zim standard) -- lives on the staff
        record so every payslip prints it; editable with the rate. */}
    {editing && (
      <tr className="border-b border-slate-100 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-800/30">
        <td colSpan={6} className="px-4 py-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Payslip details</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {[
              ['National ID', 'national_id', 'e.g. 63-123456-A-07'],
              ['Joined', 'date_of_joining', 'YYYY-MM-DD'],
              ['Department', 'department', 'e.g. Sales'],
              ['Bank Name', 'bank_name', 'e.g. CBZ Bank'],
              ['Bank Branch', 'bank_branch', 'e.g. Harare'],
              ['Account No.', 'bank_account_no', 'e.g. 9070225806'],
              ['Phone', 'phone', 'e.g. 0772 123 456'],
            ].map(([label, key, ph]) => (
              <div key={key}>
                <label className="mb-0.5 block text-[10px] font-medium text-slate-500">{label}</label>
                <input type="text" value={form[key]} placeholder={ph}
                  onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
                  className={`${sel} w-full`} />
              </div>
            ))}
          </div>
          {features?.allowances !== false && (
            <div className="mt-3 border-t border-slate-200 pt-3 dark:border-slate-700">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Recurring allowances</p>
              <div className="space-y-1.5">
                {allowances.map((a, ai) => (
                  <div key={ai} className="flex items-center gap-2">
                    <input type="text" value={a.label} placeholder="e.g. Housing"
                      list={`allowance-presets-${member.id}`}
                      onChange={e => setAllowances(prev => prev.map((x, j) => j === ai ? { ...x, label: e.target.value } : x))}
                      className={`${sel} w-44`} />
                    <input type="number" value={a.amount} step="0.01" min="0" placeholder="0.00"
                      onChange={e => setAllowances(prev => prev.map((x, j) => j === ai ? { ...x, amount: stripLeadingZero(e.target.value) } : x))}
                      className={`${sel} w-28`} />
                    <label className="flex items-center gap-1 text-xs text-slate-500">
                      <input type="checkbox" checked={a.is_active !== false}
                        onChange={e => setAllowances(prev => prev.map((x, j) => j === ai ? { ...x, is_active: e.target.checked } : x))}
                        className="h-3.5 w-3.5 rounded border-slate-300" />
                      active
                    </label>
                    <button onClick={() => setAllowances(prev => prev.filter((_, j) => j !== ai))}
                      className="p-1 text-slate-400 hover:text-red-500"><X className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
                <datalist id={`allowance-presets-${member.id}`}>
                  {allowanceTypeList(config).map(p => <option key={p} value={p} />)}
                </datalist>
              </div>
              <button onClick={() => setAllowances(prev => [...prev, { label: '', amount: '', is_active: true }])}
                className="mt-2 flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700 dark:text-brand-400">
                <Plus className="h-3 w-3" /> Add allowance
              </button>
              <p className="mt-1 text-[11px] text-slate-400">Active allowances are added to every payroll run automatically.</p>
            </div>
          )}
        </td>
      </tr>
    )}
    </>
  )
}

// ── Main ───────────────────────────────────────────────────────────────────────
export default function HR() {
  const { tenant, user } = useAuthStore()
  const [tab, setTab] = useState('rates')

  // ── rates tab
  const [staff, setStaff]           = useState([])
  const [staffLoading, setStaffLoad] = useState(false)

  // ── run tab
  const [run, setRun] = useState({
    id: null,
    period_label: currentMonthLabel,
    period_start: firstOfMonth,
    period_end:   today,
    pay_date:     '',
    status:       'draft',
    notes:        '',
  })
  const [entries, setEntries]     = useState([])
  const [runSaving, setRunSaving] = useState(false)

  // ── history tab
  const [history, setHistory]             = useState([])
  const [histLoading, setHistLoad]        = useState(false)
  const [expandedRun, setExpandedRun]     = useState(null)
  const [expandedEntries, setExpandedEnt] = useState([])
  const [expandedEntry, setExpandedEntry] = useState(null) // run-editor row showing payslip breakdown

  // ── settings + advances
  const [features, setFeatures]   = useState(PAYROLL_FEATURE_DEFAULTS)
  const [config, setConfig]       = useState(PAYROLL_CONFIG_DEFAULTS)
  const [featSaving, setFeatSave] = useState(false)
  const [advances, setAdvances]   = useState([])
  const [advLoading, setAdvLoad]  = useState(false)
  const [advForm, setAdvForm]     = useState({ user_id: '', kind: 'advance', amount: '', given_date: today, reason: '' })

  // Payslip inputs: staff detail block (bank/ID/etc, keyed by user_id)
  // plus the employer header printed on every slip.
  const staffById = Object.fromEntries(staff.map(m => [m.id, m]))
  const business  = { name: tenant?.name, currency: tenant?.currency || 'USD' }

  const loadStaff = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(['staffPayroll', tenant.id], () => fetchStaffPayroll(tenant.id), {
      onData: (data) => {
        setStaff(data)
        setEntries(
          data
            .filter(m => m.is_active !== false)
            .map(m => {
              const hourly = (m.pay_type || 'monthly') === 'hourly'
              // Active allowances fold straight into gross -- the
              // payslip keeps its standard summary format unless the
              // vendor expands the row to itemise.
              const alTotal = (m.staff_allowances || [])
                .filter(a => a.is_active !== false)
                .reduce((s, a) => s + (parseFloat(a.amount) || 0), 0)
              const gross = hourly && features.hourly !== false
                ? 0
                : (parseFloat(m.base_pay || 0) + alTotal)
              return {
                user_id:          m.id,
                employee_name:    m.name,
                employment_type:  m.employment_type || 'full_time',
                pay_type:         m.pay_type        || 'monthly',
                gross_pay:        gross.toFixed(2),
                paye:             '0.00',
                nssa:             '0.00',
                other_deductions: '0.00',
                net_pay:          gross.toFixed(2),
                notes:            '',
                hours:            hourly ? '' : null,
              }
            })
        )
      },
      onError: () => toast.error('Failed to load staff'),
      onLoadingChange: setStaffLoad,
    })
  }

  const loadHistory = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(['payrollRuns', tenant.id], () => fetchPayrollRuns(tenant.id), {
      onData: setHistory,
      onError: () => toast.error('Failed to load payroll history'),
      onLoadingChange: setHistLoad,
    })
  }

  const loadSettings = () => {
    if (!tenant?.id) return
    fetchPayrollSettings(tenant.id).then(({ features: f, config: c }) => { setFeatures(f); setConfig(c) }).catch(() => {})
  }

  const loadAdvances = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(['payrollAdvances', tenant.id], () => fetchPayrollAdvances(tenant.id), {
      onData: setAdvances,
      onError: () => {},
      onLoadingChange: setAdvLoad,
    })
  }

  useEffect(() => { loadStaff(); loadHistory(); loadSettings(); loadAdvances() }, [tenant?.id])

  useEffect(() => {
    const handler = () => { loadStaff(); loadHistory(); loadSettings(); loadAdvances() }
    window.addEventListener('tengapos:force-refresh', handler)
    return () => window.removeEventListener('tengapos:force-refresh', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant?.id])

  // Itemised payslip lines drive the totals when present -- same rule
  // as savePayrollRun, so what the slip prints is what gets stored.
  const entryGross = (e) => Array.isArray(e.earnings) && e.earnings.length
    ? e.earnings.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0)
    : (parseFloat(e.gross_pay) || 0)
  const entryOther = (e) => Array.isArray(e.deductions)
    ? e.deductions.reduce((s, l) => s + (parseFloat(l.amount) || 0), 0)
    : (parseFloat(e.other_deductions) || 0)
  const recalcEntry = (e) => {
    const ded = (parseFloat(e.paye) || 0) + (parseFloat(e.nssa) || 0) + entryOther(e)
    return { ...e, net_pay: Math.max(0, entryGross(e) - ded).toFixed(2) }
  }

  const updateEntry = (idx, field, val) => {
    setEntries(prev => {
      const next = [...prev]
      const e = { ...next[idx], [field]: val }
      // Hours drive the hourly wage: straight into gross when the row
      // is in summary mode, or the 'Hourly Wage' line once itemised.
      if (field === 'hours' && e.pay_type === 'hourly') {
        const m = staffById[e.user_id]
        const rate = parseFloat(m?.base_pay) || 0
        const wage = (parseFloat(val) || 0) * rate
        if (Array.isArray(e.earnings) && e.earnings.length) {
          e.earnings = e.earnings.map((l, i) => i === 0 ? { ...l, amount: wage.toFixed(2) } : l)
        } else {
          const alTotal = (m?.staff_allowances || [])
            .filter(a => a.is_active !== false)
            .reduce((s, a) => s + (parseFloat(a.amount) || 0), 0)
          e.gross_pay = (wage + alTotal).toFixed(2)
        }
      }
      next[idx] = recalcEntry(e)
      return next
    })
  }

  // Expanding a row seeds the itemised lines from the summary columns --
  // active allowances get their own lines, the wage keeps the residual
  // (so Basic Salary isn't silently padded with allowance money), and
  // extra deductions carry "Other".
  const toggleEntryDetails = (idx) => {
    setExpandedEntry(cur => cur === idx ? null : idx)
    setEntries(prev => {
      const next = [...prev]
      const e = next[idx]
      if (!Array.isArray(e.earnings)) {
        const m = staffById[e.user_id]
        const als = (m?.staff_allowances || []).filter(a => a.is_active !== false)
        const alTotal = als.reduce((s, a) => s + (parseFloat(a.amount) || 0), 0)
        const residual = Math.max(0, (parseFloat(e.gross_pay) || 0) - alTotal)
        next[idx] = { ...e,
          earnings:   [
            { label: e.pay_type === 'hourly' ? 'Hourly Wage' : 'Basic Salary', amount: residual.toFixed(2) },
            ...als.map(a => ({ label: a.label, amount: (parseFloat(a.amount) || 0).toFixed(2) })),
          ],
          deductions: (parseFloat(e.other_deductions) || 0) > 0
            ? [{ label: 'Other Deductions', amount: e.other_deductions }]
            : [],
        }
      }
      return next
    })
  }

  const updateEntryLine = (idx, kind, li, field, val) => {
    setEntries(prev => {
      const next = [...prev]
      const lines = next[idx][kind].map((l, j) => j === li ? { ...l, [field]: val } : l)
      next[idx] = recalcEntry({ ...next[idx], [kind]: lines })
      return next
    })
  }
  const addEntryLine = (idx, kind) => updateEntry(idx, kind, [...entries[idx][kind], { label: '', amount: '' }])
  const removeEntryLine = (idx, kind, li) =>
    updateEntry(idx, kind, entries[idx][kind].filter((_, j) => j !== li))

  const handleSaveRun = async (statusOverride) => {
    if (!run.period_label || !run.period_start || !run.period_end) {
      toast.error('Fill in the period details first'); return
    }
    setRunSaving(true)
    try {
      const finalRun = { ...run, status: statusOverride || run.status }
      const newId = await savePayrollRun(tenant.id, user.id, finalRun, entries)
      setRun(r => ({ ...r, id: newId, status: finalRun.status }))
      toast.success(statusOverride === 'processed' ? 'Payroll processed!' : 'Draft saved')
      loadHistory()
      if (statusOverride === 'processed') setTab('history')
    } catch (err) {
      toast.error(err.message || 'Failed to save payroll')
    } finally {
      setRunSaving(false)
    }
  }

  const handleExpandRun = async (runId) => {
    if (expandedRun === runId) { setExpandedRun(null); return }
    setExpandedRun(runId)
    const data = await fetchPayrollEntries(runId).catch(() => [])
    setExpandedEnt(data)
  }

  const handleDeleteRun = async (runId) => {
    if (!window.confirm('Delete this payroll run and all its entries?')) return
    try {
      await deletePayrollRun(runId)
      setHistory(h => h.filter(r => r.id !== runId))
      if (expandedRun === runId) setExpandedRun(null)
      toast.success('Payroll run deleted')
    } catch {
      toast.error('Failed to delete run')
    }
  }

  // Status lifecycle: draft → processed → paid. The update path existed
  // in db.js but nothing called it, so runs could never leave 'draft'.
  const handleSetRunStatus = async (run, status) => {
    try {
      await updatePayrollRunStatus(run.id, status)
      setHistory(h => h.map(x => x.id === run.id ? { ...x, status } : x))
      toast.success(`Run marked ${STATUS_CFG[status]?.label.toLowerCase() || status}`)
    } catch (err) {
      toast.error(err.message || 'Failed to update run status')
    }
  }

  const handleSaveFeatures = async () => {
    setFeatSave(true)
    try {
      // Allowance types are edited as a comma-separated string; store the
      // parsed array so the staff-allowance datalist gets clean values.
      const cfg = {
        ...config,
        allowances: {
          ...config.allowances,
          types: Array.isArray(config.allowances?.types)
            ? config.allowances.types
            : String(config.allowances?.types || '').split(',').map((s) => s.trim()).filter(Boolean),
        },
      }
      await savePayrollSettings(tenant.id, user.id, features, cfg)
      setConfig(cfg)
      toast.success('Payroll settings saved')
    } catch {
      toast.error('Failed to save settings — is the migration applied?')
    } finally {
      setFeatSave(false)
    }
  }

  const handleCreateAdvance = async () => {
    if (!advForm.user_id || !(parseFloat(advForm.amount) > 0)) {
      toast.error('Pick an employee and enter an amount'); return
    }
    // If only EWA is enabled the select hides 'advance' -- coerce so a
    // stale form value can't sneak a disabled kind through.
    const kind = features.advances === false && features.ewa ? 'ewa' : advForm.kind
    // Configured cap (% of base pay) per kind -- blank means unconstrained.
    const member = staff.find((m) => m.id === advForm.user_id)
    const pct = kind === 'ewa' ? config.ewa?.maxPercent : config.advances?.maxPercent
    const cap = pct ? (parseFloat(member?.base_pay) || 0) * Number(pct) / 100 : null
    if (cap && parseFloat(advForm.amount) > cap) {
      toast.error(`${kind === 'ewa' ? 'EWA draw' : 'Advance'} exceeds the configured ${pct}% cap (${formatCurrency(cap)} of ${member?.name || 'the employee'}'s base pay)`)
      return
    }
    try {
      await createPayrollAdvance(tenant.id, user.id, { ...advForm, kind })
      toast.success(kind === 'ewa' ? 'EWA draw recorded' : 'Advance recorded')
      setAdvForm({ user_id: '', kind: 'advance', amount: '', given_date: today, reason: '' })
      loadAdvances()
    } catch (err) {
      toast.error(err.message || 'Failed to record advance')
    }
  }

  const handleRepayAdvance = async (adv) => {
    const val = window.prompt(`Recover how much from ${adv.employee_name}? (outstanding ${formatCurrency(adv.outstanding)})`, adv.outstanding.toFixed(2))
    if (val === null) return
    const amt = parseFloat(val)
    if (!(amt > 0)) { toast.error('Enter a valid amount'); return }
    try {
      await repayPayrollAdvance(adv.id, amt)
      toast.success('Repayment recorded')
      loadAdvances()
    } catch {
      toast.error('Failed to record repayment')
    }
  }

  const handleCancelAdvance = async (adv) => {
    if (!window.confirm(`Cancel this ${adv.kind === 'ewa' ? 'EWA draw' : 'advance'} for ${adv.employee_name}?`)) return
    try {
      await cancelPayrollAdvance(adv.id)
      toast.success('Cancelled')
      loadAdvances()
    } catch {
      toast.error('Failed to cancel')
    }
  }

  // Outstanding advances/EWA per employee, for the run editor's
  // recovery hint + one-click deduction line.
  const outstandingByUser = advances
    .filter(a => a.status === 'outstanding')
    .reduce((m, a) => { m[a.user_id] = (m[a.user_id] || 0) + a.outstanding; return m }, {})

  const exportEntries = (ents, label) =>
    exportToCSV(
      ents.map(e => ({
        employee_name:    e.employee_name,
        employment_type:  ET_LABELS[e.employment_type] || e.employment_type,
        pay_type:         PT_LABELS[e.pay_type] || e.pay_type,
        gross_pay:        e.gross_pay,
        paye:             e.paye,
        nssa:             e.nssa,
        other_deductions: e.other_deductions,
        net_pay:          e.net_pay,
      })),
      `payroll_${label.replace(/\s+/g, '_')}`
    )

  const totalGross = entries.reduce((s, e) => s + entryGross(e), 0)
  const totalNet   = entries.reduce((s, e) => s + (parseFloat(e.net_pay)   || 0), 0)
  const totalDed   = totalGross - totalNet

  const inp  = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white'
  const cell = 'w-full rounded border border-slate-200 bg-transparent px-2 py-1 text-right text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:text-white'

  const hrUnlocked = tenant?.features?.accounting_erp === true
  if (!hrUnlocked) {
    return (
      <div className="p-4 sm:p-6">
        <div className="mb-6">
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">HR & Payroll</h1>
          <p className="text-sm text-slate-500">Manage staff pay rates and process payroll runs</p>
        </div>
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-6 dark:border-amber-700/50 dark:bg-amber-900/20">
          <h4 className="font-bold text-amber-900 dark:text-amber-200">HR & Payroll isn't active yet</h4>
          <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
            This is part of the Accounting & ERP add-on ($5/month). Request it from Settings and it'll unlock here once approved.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">HR & Payroll</h1>
        <p className="text-sm text-slate-500">Manage staff pay rates and process payroll runs</p>
      </div>

      {/* Tabs, scrolls horizontally instead of clipping past the edge on
          narrow screens (the page hides overflow-x globally, so without
          this the History tab could be unreachable on mobile) */}
      <div className="mb-6 flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-800 dark:bg-slate-900">
        {[
          { key: 'rates',    label: 'Pay Rates',    Icon: Users },
          { key: 'run',      label: 'Run Payroll',  Icon: DollarSign },
          { key: 'history',  label: 'History',       Icon: Calendar },
          ...(features.advances || features.ewa ? [{ key: 'advances', label: 'Advances & EWA', Icon: Banknote }] : []),
          { key: 'settings', label: 'Settings',      Icon: SlidersHorizontal },
        ].map(({ key, label, Icon }) => (
          <button key={key} onClick={() => setTab(key)}
            className={`flex flex-shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${tab === key ? 'bg-white text-slate-900 shadow dark:bg-slate-800 dark:text-white' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}>
            <Icon className="h-4 w-4" />{label}
          </button>
        ))}
      </div>

      {/* ── Pay Rates ──────────────────────────────────────────── */}
      {tab === 'rates' && (
        <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
            <p className="text-sm text-slate-500">
              Set each employee's employment type, pay schedule, and base rate. These values auto-populate every new payroll run.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-900/50">
                  {['Employee', 'Branch', 'Employment Type', 'Pay Schedule', 'Base Rate', ''].map(h => (
                    <th key={h} className="px-4 py-3 text-left">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {staffLoading ? (
                  <tr><td colSpan={6} className="py-16 text-center text-sm text-slate-400">Loading…</td></tr>
                ) : staff.length === 0 ? (
                  <tr><td colSpan={6} className="py-16 text-center text-sm text-slate-400">No staff found, add staff in Staff Management first.</td></tr>
                ) : staff.map(m => (
                  <PayRateRow key={m.id} member={m} features={features} config={config} tenantId={tenant.id}
                    onSaved={(id, form) => setStaff(s => s.map(x => x.id === id ? { ...x, ...form } : x))} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Run Payroll ────────────────────────────────────────── */}
      {tab === 'run' && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-4 font-bold text-slate-900 dark:text-white">Pay Period</h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Period Label</label>
                <input type="text" value={run.period_label} className={inp} placeholder="e.g. July 2026"
                  onChange={e => setRun(r => ({ ...r, period_label: e.target.value }))} />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Start Date</label>
                <DateInput value={run.period_start}
                  onChange={e => setRun(r => ({ ...r, period_start: e.target.value }))} />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">End Date</label>
                <DateInput value={run.period_end}
                  onChange={e => setRun(r => ({ ...r, period_end: e.target.value }))} />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Pay Date</label>
                <DateInput value={run.pay_date}
                  onChange={e => setRun(r => ({ ...r, pay_date: e.target.value }))} />
              </div>
            </div>
            <div className="mt-4">
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Notes (optional)</label>
              <input type="text" value={run.notes} className={inp} placeholder="e.g. Includes July bonus"
                onChange={e => setRun(r => ({ ...r, notes: e.target.value }))} />
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800">
              <p className="text-xs text-slate-500">
                Gross pay is pre-filled from staff pay rates. Edit any value inline. Net = Gross − PAYE − NSSA − Other deductions.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-900/50">
                    {['Employee', 'Type', 'Gross ($)', 'PAYE ($)', 'NSSA ($)', 'Other ($)', 'Net Pay ($)', 'Notes'].map(h => (
                      <th key={h} className={`px-3 py-3 ${h.includes('$') ? 'text-right' : 'text-left'}`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {entries.length === 0 ? (
                    <tr><td colSpan={8} className="py-16 text-center text-sm text-slate-400">No active staff, set pay rates in the Pay Rates tab first.</td></tr>
                  ) : entries.map((e, i) => (
                    <Fragment key={e.user_id || i}>
                    <tr className="border-b border-slate-100 dark:border-slate-800">
                      <td className="px-3 py-2 text-sm font-medium text-slate-900 dark:text-white">
                        <div className="flex items-center gap-1.5">
                          <button onClick={() => toggleEntryDetails(i)} title="Payslip breakdown (earnings / deductions)"
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800">
                            {expandedEntry === i ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                          </button>
                          {e.employee_name}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-xs text-slate-500">{ET_LABELS[e.employment_type] || e.employment_type}</td>
                      <td className="px-3 py-2">
                        {e.pay_type === 'hourly' && features.hourly !== false ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <input type="number" value={e.hours || ''} step="0.5" min="0" placeholder="hrs" title="Hours worked this period"
                              className={`${cell} !w-16`} onChange={ev => updateEntry(i, 'hours', stripLeadingZero(ev.target.value))} />
                            <span className="text-xs text-slate-400">h</span>
                            <span className="px-1 text-right text-sm text-slate-700 dark:text-slate-300">{formatCurrency(entryGross(e))}</span>
                          </div>
                        ) : Array.isArray(e.earnings) && e.earnings.length
                          ? <span className="block px-2 py-1 text-right text-sm text-slate-700 dark:text-slate-300">{formatCurrency(entryGross(e))}</span>
                          : <input type="number" value={e.gross_pay} step="0.01" min="0" className={cell} onChange={ev => updateEntry(i, 'gross_pay', stripLeadingZero(ev.target.value))} />}
                      </td>
                      <td className="px-3 py-2"><input type="number" value={e.paye}      step="0.01" min="0" className={cell} onChange={ev => updateEntry(i, 'paye', stripLeadingZero(ev.target.value))} /></td>
                      <td className="px-3 py-2"><input type="number" value={e.nssa}      step="0.01" min="0" className={cell} onChange={ev => updateEntry(i, 'nssa', stripLeadingZero(ev.target.value))} /></td>
                      <td className="px-3 py-2">
                        {Array.isArray(e.deductions)
                          ? <span className="block px-2 py-1 text-right text-sm text-slate-700 dark:text-slate-300">{formatCurrency(entryOther(e))}</span>
                          : <input type="number" value={e.other_deductions} step="0.01" min="0" className={cell} onChange={ev => updateEntry(i, 'other_deductions', stripLeadingZero(ev.target.value))} />}
                      </td>
                      <td className="px-3 py-2 text-right text-sm font-bold text-green-700 dark:text-green-400">{formatCurrency(parseFloat(e.net_pay) || 0)}</td>
                      <td className="px-3 py-2">
                        <input type="text" value={e.notes} placeholder="-"
                          className="w-full rounded border border-slate-200 bg-transparent px-2 py-1 text-sm text-slate-500 focus:border-brand-500 focus:outline-none dark:border-slate-700"
                          onChange={ev => updateEntry(i, 'notes', ev.target.value)} />
                      </td>
                    </tr>
                    {expandedEntry === i && (
                      <tr className="border-b border-slate-100 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-800/30">
                        <td colSpan={8} className="px-5 py-4">
                          <div className="grid gap-4 sm:grid-cols-2">
                            {[['earnings', 'Earnings', 'Basic Salary'], ['deductions', 'Deductions (besides PAYE & NSSA)', 'e.g. Pension']].map(([kind, title, ph]) => (
                              <div key={kind} className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
                                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
                                <div className="space-y-1.5">
                                  {e[kind].map((l, li) => (
                                    <div key={li} className="flex items-center gap-2">
                                      <input type="text" value={l.label} placeholder={ph}
                                        onChange={ev => updateEntryLine(i, kind, li, 'label', ev.target.value)}
                                        className="flex-1 rounded border border-slate-200 bg-transparent px-2 py-1 text-sm dark:border-slate-700 dark:text-white" />
                                      <input type="number" value={l.amount} step="0.01" min="0" placeholder="0.00"
                                        onChange={ev => updateEntryLine(i, kind, li, 'amount', stripLeadingZero(ev.target.value))}
                                        className="w-28 rounded border border-slate-200 bg-transparent px-2 py-1 text-right text-sm dark:border-slate-700 dark:text-white" />
                                      <button onClick={() => removeEntryLine(i, kind, li)} className="p-1 text-slate-400 hover:text-red-500"><X className="h-3.5 w-3.5" /></button>
                                    </div>
                                  ))}
                                </div>
                                <button onClick={() => addEntryLine(i, kind)}
                                  className="mt-2 flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700 dark:text-brand-400">
                                  <Plus className="h-3 w-3" /> Add {kind === 'earnings' ? 'earning' : 'deduction'} line
                                </button>
                                {/* Vendor-enabled pay elements, one tap
                                    adds a labelled line */}
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {(kind === 'earnings' ? EARNING_PRESETS : DEDUCTION_PRESETS)
                                    .filter(p => features[p.key] !== false)
                                    .map(p => {
                                      // Config-driven labels + prefills:
                                      // overtime shows its multiplier, per
                                      // diem its daily rate, pension
                                      // prefills rate% of the entry gross.
                                      let label = p.label
                                      let amount = ''
                                      if (p.key === 'overtime' && config.overtime?.rate) label = `Overtime (${config.overtime.rate}×)`
                                      if (p.key === 'per_diem' && config.per_diem?.rate) label = `Per Diem (${formatCurrency(config.per_diem.rate)}/day)`
                                      if (p.key === 'pension' && config.pension?.rate) amount = (entryGross(e) * Number(config.pension.rate) / 100).toFixed(2)
                                      return (
                                        <button key={p.key}
                                          onClick={() => updateEntry(i, kind, [...(e[kind] || []), { label: p.label, amount }])}
                                          className="rounded-full border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:border-brand-300 hover:text-brand-600 dark:border-slate-700 dark:text-slate-400">
                                          + {label}
                                        </button>
                                      )
                                    })}
                                  {kind === 'deductions' && outstandingByUser[e.user_id] > 0 && (features.advances !== false || features.ewa) && (
                                    <button
                                      onClick={() => updateEntry(i, 'deductions', [...(e.deductions || []), { label: 'Advance Recovery', amount: outstandingByUser[e.user_id].toFixed(2) }])}
                                      className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-400">
                                      + Advance Recovery ({formatCurrency(outstandingByUser[e.user_id])} due)
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                          {outstandingByUser[e.user_id] > 0 && (features.advances !== false || features.ewa) && (
                            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-700 dark:bg-amber-900/20 dark:text-amber-400">
                              {e.employee_name} has {formatCurrency(outstandingByUser[e.user_id])} in outstanding advances/EWA — recover it via a deduction line, then record the repayment in the Advances tab.
                            </p>
                          )}
                          <div className="mt-3 flex items-center justify-between">
                            <p className="text-xs text-slate-500">
                              These lines print on the payslip exactly as entered — Gross and Other columns above show their totals.
                            </p>
                            <button onClick={() => downloadPayslipPdf(e, run, staffById[e.user_id] || {}, business)}
                              className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
                              <FileText className="h-3.5 w-3.5" /> Download payslip
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  ))}
                </tbody>
                {entries.length > 0 && (
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold dark:border-slate-700 dark:bg-slate-900/60">
                      <td colSpan={2} className="px-3 py-3 text-sm text-slate-700 dark:text-slate-300">Totals, {entries.length} employees</td>
                      <td className="px-3 py-3 text-right text-sm text-slate-900 dark:text-white">{formatCurrency(totalGross)}</td>
                      <td colSpan={3} className="px-3 py-3 text-right text-xs text-slate-500">Deductions: {formatCurrency(totalDed)}</td>
                      <td className="px-3 py-3 text-right text-sm text-green-700 dark:text-green-400">{formatCurrency(totalNet)}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            <div className="flex flex-wrap gap-3 border-t border-slate-200 px-5 py-4 dark:border-slate-800">
              <button onClick={() => handleSaveRun('draft')} disabled={runSaving || entries.length === 0}
                className="rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300">
                Save Draft
              </button>
              <button onClick={() => handleSaveRun('processed')} disabled={runSaving || entries.length === 0}
                className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                {runSaving ? 'Processing…' : 'Process Payroll'}
              </button>
              <button onClick={() => downloadPayslipsPdf(entries, run, staffById, business)} disabled={entries.length === 0}
                className="flex items-center gap-2 rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300">
                <FileText className="h-4 w-4" /> Payslips PDF
              </button>
              <button onClick={() => exportEntries(entries, run.period_label)} disabled={entries.length === 0}
                className="flex items-center gap-2 rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300">
                <Download className="h-4 w-4" /> Export CSV
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── History ────────────────────────────────────────────── */}
      {tab === 'history' && (
        <div className="space-y-3">
          {histLoading ? (
            <div className="py-16 text-center text-sm text-slate-400">Loading…</div>
          ) : history.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-200 py-20 dark:border-slate-700">
              <Calendar className="mb-3 h-10 w-10 text-slate-300 dark:text-slate-700" />
              <p className="text-sm font-medium text-slate-500">No payroll runs yet</p>
              <p className="mt-1 text-xs text-slate-400">Create your first run in the Run Payroll tab</p>
            </div>
          ) : history.map(r => (
            <motion.div key={r.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
              className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="flex items-center gap-4">
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-white">{r.period_label}</p>
                    <p className="text-xs text-slate-500">{r.period_start} → {r.period_end} · {r.employee_count} employees</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_CFG[r.status]?.cls || ''}`}>
                    {STATUS_CFG[r.status]?.label || r.status}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <div className="text-right">
                    <p className="text-[10px] uppercase text-slate-500">Gross</p>
                    <p className="text-sm font-bold text-slate-900 dark:text-white">{formatCurrency(r.total_gross)}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] uppercase text-slate-500">Net Pay</p>
                    <p className="text-sm font-bold text-green-700 dark:text-green-400">{formatCurrency(r.total_net)}</p>
                  </div>
                  <div className="flex gap-2">
                    {r.status === 'draft' && (
                      <button onClick={() => handleSetRunStatus(r, 'processed')}
                        className="rounded-lg border border-blue-200 px-3 py-1.5 text-xs font-semibold text-blue-600 hover:bg-blue-50 dark:border-blue-900/40 dark:text-blue-400">
                        Mark Processed
                      </button>
                    )}
                    {r.status === 'processed' && (
                      <button onClick={() => handleSetRunStatus(r, 'paid')}
                        className="rounded-lg border border-green-200 px-3 py-1.5 text-xs font-semibold text-green-600 hover:bg-green-50 dark:border-green-900/40 dark:text-green-400">
                        Mark Paid
                      </button>
                    )}
                    <button onClick={() => handleExpandRun(r.id)}
                      className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
                      {expandedRun === r.id ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                      Details
                    </button>
                    <button onClick={() => handleDeleteRun(r.id)}
                      className="rounded-lg border border-red-200 p-1.5 text-red-500 hover:bg-red-50 dark:border-red-900/40">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {expandedRun === r.id && (
                <div className="border-t border-slate-200 dark:border-slate-800">
                  <div className="flex justify-end gap-2 px-5 pt-3">
                    <button onClick={() => downloadPayslipsPdf(expandedEntries, r, staffById, business)}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
                      <FileText className="h-3 w-3" /> Payslips PDF
                    </button>
                    <button onClick={() => exportEntries(expandedEntries, r.period_label)}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400">
                      <Download className="h-3 w-3" /> Export CSV
                    </button>
                  </div>
                  <div className="overflow-x-auto px-5 pb-4 pt-2">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-700">
                          {['Employee', 'Type', 'Gross', 'PAYE', 'NSSA', 'Other', 'Net Pay', ''].map(h => (
                            <th key={h} className={`pb-2 text-xs font-semibold text-slate-500 ${h === 'Employee' || h === 'Type' ? 'text-left pr-4' : 'text-right pl-4'}`}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {expandedEntries.map(e => (
                          <tr key={e.id} className="border-b border-slate-100 dark:border-slate-800">
                            <td className="py-2 pr-4 font-medium text-slate-900 dark:text-white">{e.employee_name}</td>
                            <td className="py-2 pr-4 text-xs text-slate-500">{ET_LABELS[e.employment_type] || e.employment_type}</td>
                            <td className="py-2 pl-4 text-right text-slate-700 dark:text-slate-300">{formatCurrency(e.gross_pay)}</td>
                            <td className="py-2 pl-4 text-right text-slate-700 dark:text-slate-300">{formatCurrency(e.paye)}</td>
                            <td className="py-2 pl-4 text-right text-slate-700 dark:text-slate-300">{formatCurrency(e.nssa)}</td>
                            <td className="py-2 pl-4 text-right text-slate-700 dark:text-slate-300">{formatCurrency(e.other_deductions)}</td>
                            <td className="py-2 pl-4 text-right font-bold text-green-700 dark:text-green-400">{formatCurrency(e.net_pay)}</td>
                            <td className="py-2 pl-4 text-right">
                              <button onClick={() => downloadPayslipPdf(e, r, staffById[e.user_id] || { name: e.employee_name }, business)}
                                title="Download payslip"
                                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-brand-600 dark:hover:bg-slate-800">
                                <FileText className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </motion.div>
          ))}
        </div>
      )}

      {/* ── Advances & Earned Wage Access ────────────────────────── */}
      {tab === 'advances' && (features.advances !== false || features.ewa) && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-1 font-bold text-slate-900 dark:text-white">Record advance / EWA draw</h2>
            <p className="mb-4 text-xs text-slate-500">
              Money given to an employee before payday. Recover it through a deduction line in the payroll run, then mark the repayment here.
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <select value={advForm.user_id} onChange={e => setAdvForm(f => ({ ...f, user_id: e.target.value }))} className={inp}>
                <option value="">Employee…</option>
                {staff.filter(m => m.is_active !== false).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              <select value={advForm.kind} onChange={e => setAdvForm(f => ({ ...f, kind: e.target.value }))} className={inp}>
                {features.advances !== false && <option value="advance">Salary Advance</option>}
                {features.ewa && <option value="ewa">Earned Wage Access</option>}
              </select>
              <input type="number" value={advForm.amount} step="0.01" min="0" placeholder="Amount"
                onChange={e => setAdvForm(f => ({ ...f, amount: stripLeadingZero(e.target.value) }))} className={inp} />
              <DateInput value={advForm.given_date} onChange={e => setAdvForm(f => ({ ...f, given_date: e.target.value }))} />
              <input type="text" value={advForm.reason} placeholder="Reason (optional)"
                onChange={e => setAdvForm(f => ({ ...f, reason: e.target.value }))} className={inp} />
            </div>
            {(() => {
              const member = staff.find((m) => m.id === advForm.user_id)
              const pct = advForm.kind === 'ewa' ? config.ewa?.maxPercent : config.advances?.maxPercent
              const cap = member && pct ? (parseFloat(member.base_pay) || 0) * Number(pct) / 100 : null
              return cap ? (
                <p className="mt-2 text-xs text-slate-500">
                  Cap for {member.name}: {formatCurrency(cap)} ({pct}% of base pay — set in Payroll elements)
                </p>
              ) : null
            })()}
            <button onClick={handleCreateAdvance}
              className="mt-4 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700">
              Record
            </button>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-900/50">
                    {['Employee', 'Type', 'Given', 'Amount', 'Repaid', 'Outstanding', 'Status', ''].map(h => (
                      <th key={h} className={`px-4 py-3 ${['Amount', 'Repaid', 'Outstanding'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {advLoading ? (
                    <tr><td colSpan={8} className="py-16 text-center text-sm text-slate-400">Loading…</td></tr>
                  ) : advances.length === 0 ? (
                    <tr><td colSpan={8} className="py-16 text-center text-sm text-slate-400">No advances or EWA draws recorded.</td></tr>
                  ) : advances.map(a => (
                    <tr key={a.id} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{a.employee_name}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{a.kind === 'ewa' ? 'EWA' : 'Advance'}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{a.given_date}</td>
                      <td className="px-4 py-3 text-right text-sm text-slate-700 dark:text-slate-300">{formatCurrency(a.amount)}</td>
                      <td className="px-4 py-3 text-right text-sm text-slate-700 dark:text-slate-300">{formatCurrency(a.amount_repaid)}</td>
                      <td className="px-4 py-3 text-right text-sm font-semibold text-slate-900 dark:text-white">{formatCurrency(a.outstanding)}</td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${ADV_STATUS[a.status]?.cls || ''}`}>
                          {ADV_STATUS[a.status]?.label || a.status}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {a.status === 'outstanding' && (
                          <div className="flex justify-end gap-2">
                            <button onClick={() => handleRepayAdvance(a)}
                              className="rounded-lg border border-green-200 px-3 py-1 text-xs font-semibold text-green-600 hover:bg-green-50 dark:border-green-900/40">
                              Record repayment
                            </button>
                            <button onClick={() => handleCancelAdvance(a)}
                              className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-50 dark:border-slate-700">
                              Cancel
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ── Settings: vendor-managed pay elements ────────────────── */}
      {tab === 'settings' && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-1 font-bold text-slate-900 dark:text-white">Payroll elements</h2>
          <p className="mb-5 text-xs text-slate-500">
            Choose which pay elements this business uses. Disabled elements hide from the run editor — nothing is deleted.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries(FEATURE_LABELS).map(([key, f]) => (
              <div key={key}
                className={`rounded-xl border p-3 transition-colors ${features[key] !== false ? 'border-brand-300 bg-brand-50/50 dark:border-brand-800 dark:bg-brand-900/10' : 'border-slate-200 dark:border-slate-700'}`}>
                <label className="flex cursor-pointer items-start gap-3">
                  <input type="checkbox" checked={features[key] !== false}
                    onChange={e => setFeatures(prev => ({ ...prev, [key]: e.target.checked }))}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600" />
                  <span>
                    <span className="block text-sm font-semibold text-slate-900 dark:text-white">{f.label}</span>
                    <span className="block text-xs text-slate-500">{f.desc}</span>
                  </span>
                </label>
                {features[key] !== false && (CONFIG_FIELDS[key] || []).map((field) => {
                  const raw = config[key]?.[field.key]
                  const value = Array.isArray(raw) ? raw.join(', ') : (raw ?? '')
                  return (
                    <div key={field.key} className="mt-2 pl-7">
                      <label className="mb-0.5 block text-[10px] font-medium text-slate-500">
                        {field.label} <span className="text-slate-400">— {field.hint}</span>
                      </label>
                      <input
                        type={field.type || 'number'} value={value}
                        step={field.step} min={field.min} max={field.max}
                        onChange={e => setConfig(prev => ({ ...prev, [key]: { ...prev[key], [field.key]: e.target.value } }))}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
          <p className="mt-4 text-xs text-slate-400">
            PAYE and NSSA stay on every run — they're statutory. Tax amounts are entered manually per employee.
          </p>
          <button onClick={handleSaveFeatures} disabled={featSaving}
            className="mt-4 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
            {featSaving ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      )}
    </div>
  )
}
