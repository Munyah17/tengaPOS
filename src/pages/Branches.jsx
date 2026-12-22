import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Store, MapPin, Users, DollarSign, Plus, Edit3, Trash2,
  TrendingUp, BarChart3,
  ArrowLeft, Eye, CreditCard, RefreshCw, CircleDollarSign, Settings2, Send,
} from 'lucide-react'
import { formatCurrency, formatDate } from '@/utils/formatters'
import { useAuthStore } from '@/stores/authStore'
import Modal from '@/components/common/Modal'
import { fetchBranches, insertBranch, updateBranch, deleteBranch, fetchStaff, fetchUserBranchGrants, assignUserBranch, unassignUserBranch, setStaffHomeBranch, fetchBranchOverview, updateBranchSettings, saveBranchTemplate, applyBranchTemplate } from '@/lib/db'
import { loadWithOfflineCache } from '@/lib/offlineCache'
import { supabase } from '@/lib/supabase'
import { useBranchPricing } from '@/lib/platformSettings'
import { BRANCH_CONFIG_FIELDS } from '@/lib/branchConfig'
import toast from 'react-hot-toast'

const CAN_MANAGE = ['vendor']

const ROLE_LABELS = {
  vendor: 'Owner', shop_manager: 'Shop Manager', supervisor: 'Supervisor',
  cashier: 'Cashier', shop_assistant: 'Shop Assistant', tech_support: 'Tech Support',
}

const BLANK = { name: '', location: '', address: '', phone: '', manager: '', status: 'active', refPrefix: '' }

const HOSTING_MONTH_OPTIONS = [
  { value: 1, label: '1 month' },
  { value: 3, label: '3 months' },
  { value: 6, label: '6 months' },
  { value: 12, label: '12 months' },
]

// Config-driven branch management: the vendor sets these once on the
// template, pushes to all branches, and only overrides per-branch when
// one site genuinely differs. Effective = template + branch.settings.
function ConfigField({ field, value, inherited, onChange, onReset }) {
  const overridden = value !== undefined && value !== null && value !== ''
  const shown = overridden ? value : inherited
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-2.5 last:border-0 dark:border-slate-800">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">{field.label}</p>
        {inherited !== undefined && !overridden && (
          <p className="text-[10px] text-slate-400">from template: {String(inherited)}</p>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        {field.type === 'toggle' ? (
          <button
            type="button"
            onClick={() => onChange(field.key, shown !== false && shown !== 'false' ? false : true)}
            className={`relative h-5 w-9 rounded-full transition-colors ${shown === false || shown === 'false' ? 'bg-slate-300 dark:bg-slate-700' : 'bg-brand-600'}`}
          >
            <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${shown === false || shown === 'false' ? 'left-0.5' : 'left-[18px]'}`} />
          </button>
        ) : (
          <input
            type={field.type}
            value={overridden ? value : ''}
            placeholder={inherited !== undefined ? String(inherited) : field.placeholder}
            onChange={(e) => onChange(field.key, e.target.value)}
            className="w-32 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        )}
        {overridden && onReset && (
          <button type="button" onClick={() => onReset(field.key)} title="Reset to template"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800">
            <RefreshCw className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  )
}

const fmtUsd = (n) => `$${Number(n || 0).toFixed(2)}`

function billingBadge(branch) {
  const status = branch.billing_status || 'included'
  if (status === 'active') {
    return {
      cls: 'bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-400',
      text: `Hosting paid until ${formatDate(branch.billing_paid_until)}`,
    }
  }
  if (status === 'lapsed') {
    return {
      cls: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400',
      text: 'Suspended, hosting unpaid',
    }
  }
  return {
    cls: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
    text: 'Included',
  }
}

function BranchDetail({ branch, onBack, staff = [], grants = [], allBranches = [], canManageAccess = false, onGrant, onRevoke, onSetHome, accessBusy = null, template = {}, onSaveSettings }) {
  const profit = branch.revenue - branch.expenses
  const margin = branch.revenue > 0 ? ((profit / branch.revenue) * 100).toFixed(1) : '-'
  const grantSet = new Set(grants.filter((g) => g.branch_id === branch.id).map((g) => g.user_id))
  const overrides = branch.settings || {}

  return (
    <div>
      <button onClick={onBack} className="mb-4 flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white">
        <ArrowLeft className="h-4 w-4" />
        Back to Branches
      </button>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-brand-100 p-3 dark:bg-brand-900/40">
            <Store className="h-6 w-6 text-brand-600 dark:text-brand-400" />
          </div>
          <div>
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">{branch.name}</h2>
            <div className="flex items-center gap-1 text-sm text-slate-500">
              <MapPin className="h-3.5 w-3.5" />{branch.location}
            </div>
          </div>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-bold ${branch.status === 'active' ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400' : 'bg-red-100 text-red-700'}`}>
          {branch.status}
        </span>
      </div>

      {/* KPIs */}
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[
          { label: 'Revenue', value: formatCurrency(branch.revenue), icon: DollarSign, color: 'brand' },
          { label: 'Gross Profit', value: formatCurrency(profit), sub: `${margin}% margin`, icon: TrendingUp, color: 'green' },
          { label: 'Orders', value: branch.orders, icon: BarChart3, color: 'purple' },
          { label: 'Staff', value: branch.staff, icon: Users, color: 'amber' },
        ].map((k) => (
          <div key={k.label} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className={`mb-2 inline-flex rounded-xl p-2 ${k.color === 'brand' ? 'bg-brand-50 dark:bg-brand-900/40' : k.color === 'green' ? 'bg-green-50 dark:bg-green-900/40' : k.color === 'purple' ? 'bg-purple-50 dark:bg-purple-900/40' : 'bg-amber-50 dark:bg-amber-900/40'}`}>
              <k.icon className={`h-4 w-4 ${k.color === 'brand' ? 'text-brand-600 dark:text-brand-400' : k.color === 'green' ? 'text-green-600 dark:text-green-400' : k.color === 'purple' ? 'text-purple-600 dark:text-purple-400' : 'text-amber-600 dark:text-amber-400'}`} />
            </div>
            <div className="text-xl font-extrabold text-slate-900 dark:text-white">{k.value}</div>
            <div className="text-xs text-slate-500">{k.label}</div>
            {k.sub && <div className="text-xs text-slate-400">{k.sub}</div>}
          </div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Branch info */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="mb-4 text-sm font-bold text-slate-900 dark:text-white">Branch Details</h3>
          <dl className="space-y-3">
            {[
              { label: 'Address', value: branch.address },
              { label: 'Phone', value: branch.phone },
              { label: 'Branch Manager', value: branch.manager },
            ].map((d) => (
              <div key={d.label} className="flex items-start gap-3">
                <dt className="w-32 flex-shrink-0 text-xs font-semibold text-slate-500">{d.label}</dt>
                <dd className="text-sm text-slate-900 dark:text-white">{d.value || '-'}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* Top products */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="mb-4 text-sm font-bold text-slate-900 dark:text-white">Top Sellers</h3>
          {branch.topProducts.length === 0 ? (
            <p className="text-sm text-slate-400">No sales recorded for this branch yet.</p>
          ) : (
          <ul className="space-y-2">
            {branch.topProducts.map((p, i) => (
              <li key={p} className="flex items-center gap-3">
                <span className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-xs font-bold ${i === 0 ? 'bg-yellow-400 text-yellow-900' : i === 1 ? 'bg-slate-300 text-slate-700' : 'bg-amber-700 text-white'}`}>
                  {i + 1}
                </span>
                <span className="text-sm text-slate-700 dark:text-slate-300">{p}</span>
              </li>
            ))}
          </ul>
          )}
        </div>

        {/* Inventory snapshot */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
          <h3 className="mb-4 text-sm font-bold text-slate-900 dark:text-white">Low Stock</h3>
          {branch.inventory.length === 0 ? (
            <p className="text-sm text-slate-400">Nothing running low at this branch.</p>
          ) : (
          <div className="space-y-3">
            {branch.inventory.map((item) => {
              const pct = Math.min((item.qty / (item.reorder * 3)) * 100, 100)
              const low = item.qty <= item.reorder
              return (
                <div key={item.name}>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="font-medium text-slate-700 dark:text-slate-300">{item.name}</span>
                    <span className={`font-semibold ${low ? 'text-red-500' : 'text-slate-900 dark:text-white'}`}>
                      {item.qty} units
                      {low && ' ⚠ Low'}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className={`h-2 rounded-full transition-all ${low ? 'bg-red-400' : 'bg-brand-500'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">Reorder at {item.reorder} units</p>
                </div>
              )
            })}
          </div>
          )}
        </div>

        {/* Branch configuration — every field inherits the tenant
            template unless this branch overrides it. Blank = inherit. */}
        {onSaveSettings && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <Settings2 className="h-4 w-4 text-brand-500" /> Configuration
              </h3>
              <span className="text-xs text-slate-400">blank fields inherit the branch template</span>
            </div>
            <div className="mt-2 grid gap-x-8 sm:grid-cols-2">
              {BRANCH_CONFIG_FIELDS.map((f) => (
                <ConfigField
                  key={f.key}
                  field={f}
                  value={overrides[f.key]}
                  inherited={template[f.key]}
                  onChange={(key, v) => {
                    const next = { ...overrides }
                    if (v === '' || v === undefined) delete next[key]
                    else next[key] = v
                    onSaveSettings(branch.id, next)
                  }}
                  onReset={(key) => {
                    const next = { ...overrides }
                    delete next[key]
                    onSaveSettings(branch.id, next)
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {/* Staff access, Vendor-only. Shows who can act in this branch:
            home-branch staff plus anyone granted extra access, with
            grant/revoke and home-branch reassignment controls. */}
        {canManageAccess && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Staff Access</h3>
              <span className="text-xs text-slate-400">Only you can change who sees this branch</span>
            </div>
            <p className="mb-4 text-xs text-slate-500">
              Home branch = their default branch at sign-in. Extra access = they can also switch into this branch.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase text-slate-500 dark:border-slate-800">
                    {['Staff Member', 'Role', 'Access to this branch', 'Home branch', ''].map((h) => (
                      <th key={h} className="px-2 py-2">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {staff.filter((m) => m.role !== 'vendor').length === 0 && (
                    <tr><td colSpan={5} className="px-2 py-6 text-center text-sm text-slate-400">No staff yet</td></tr>
                  )}
                  {staff.filter((m) => m.role !== 'vendor').map((m) => {
                    const isHome = m.branch_id === branch.id
                    const hasGrant = grantSet.has(m.id)
                    const busy = accessBusy === m.id
                    return (
                      <tr key={m.id} className="border-b border-slate-100 dark:border-slate-800">
                        <td className="px-2 py-2.5">
                          <div className="text-sm font-semibold text-slate-900 dark:text-white">{m.name}</div>
                          <div className="text-xs text-slate-400">{m.email}</div>
                        </td>
                        <td className="px-2 py-2.5 text-xs text-slate-500">{ROLE_LABELS[m.role] || m.role}</td>
                        <td className="px-2 py-2.5">
                          {isHome ? (
                            <span className="rounded-full bg-brand-100 px-2.5 py-0.5 text-xs font-bold text-brand-700 dark:bg-brand-900/40 dark:text-brand-400">Home branch</span>
                          ) : hasGrant ? (
                            <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-bold text-green-700 dark:bg-green-900/40 dark:text-green-400">Extra access</span>
                          ) : (
                            <span className="text-xs text-slate-400">No access</span>
                          )}
                        </td>
                        <td className="px-2 py-2.5">
                          <select
                            value={m.branch_id || ''}
                            disabled={busy}
                            onChange={(e) => onSetHome && onSetHome(m, e.target.value || null)}
                            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                          >
                            <option value="">Unassigned</option>
                            {allBranches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                          </select>
                        </td>
                        <td className="px-2 py-2.5 text-right">
                          {!isHome && (hasGrant ? (
                            <button
                              onClick={() => onRevoke && onRevoke(m)}
                              disabled={busy}
                              className="rounded-lg border border-red-200 px-2.5 py-1 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/30"
                            >
                              Revoke
                            </button>
                          ) : (
                            <button
                              onClick={() => onGrant && onGrant(m)}
                              disabled={busy}
                              className="rounded-lg bg-brand-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                            >
                              Grant access
                            </button>
                          ))}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default function Branches() {
  const { role, tenant, branch: homeBranch } = useAuthStore()
  const canManage = CAN_MANAGE.includes(role)
  // Shop managers only see their own branch, full cross-branch visibility
  // stays Vendor-only, matching how staff/products are branch-scoped too.
  const isBranchScoped = role === 'shop_manager'

  const pricing = useBranchPricing()
  const [branches, setBranches] = useState([])
  const [requests, setRequests] = useState([])
  const [, setLoading] = useState(false)
  const [, setSaving] = useState(false)
  const [viewing, setViewing] = useState(null)
  const [editing, setEditing] = useState(null)
  const [showNew, setShowNew] = useState(false)
  const [form, setForm] = useState(BLANK)
  // Pay step, setup (new branch) or renewal (existing branch)
  const [payStep, setPayStep] = useState(null)
  const [payMonths, setPayMonths] = useState(1)
  const [payMethod, setPayMethod] = useState('paynow')
  const [paying, setPaying] = useState(false)
  // Staff-access management for the open branch (Vendor only).
  const [staff, setStaff] = useState([])
  const [grants, setGrants] = useState([])
  const [accessBusy, setAccessBusy] = useState(null)
  // Config template: set once, push to all branches; branches override
  // individual keys in their own detail view.
  const [template, setTemplate] = useState({})
  const [templateDraft, setTemplateDraft] = useState({})
  const [showTemplate, setShowTemplate] = useState(false)
  const [templateBusy, setTemplateBusy] = useState(false)

  const loadBranches = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(['branches', tenant.id], async () => {
      const [rows, overview] = await Promise.all([fetchBranches(tenant.id), fetchBranchOverview(tenant.id).catch(() => ({}))])
      return { rows, overview }
    }, {
      onData: (res) => {
        // Older cached payloads were a bare branch array, not {rows, overview}
        const rows = res?.rows || res || []
        const overview = res?.overview || {}
        setBranches(rows.map(b => ({
        ...b, isMain: b.is_main, status: b.is_active ? 'active' : 'inactive',
        location: b.address || '', manager: '',
        staff: overview?.[b.id]?.staff ?? 0,
        revenue: overview?.[b.id]?.revenue ?? 0,
        expenses: overview?.[b.id]?.expenses ?? 0, orders: overview?.[b.id]?.orders ?? 0,
        topProducts: overview?.[b.id]?.topProducts ?? [],
        inventory: overview?.[b.id]?.inventory ?? [],
      })))
      },
      onError: () => toast.error('Failed to load branches'),
      onLoadingChange: setLoading,
    })
  }

  const loadRequests = async () => {
    if (!tenant?.id) return
    const { data } = await supabase
      .from('branch_requests')
      .select('*')
      .eq('tenant_id', tenant.id)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
    setRequests(data || [])
  }

  const loadTemplate = async () => {
    if (!tenant?.id) return
    const { data } = await supabase.from('tenants').select('branch_template').eq('id', tenant.id).single()
    const t = data?.branch_template || {}
    setTemplate(t)
    setTemplateDraft(t)
  }

  useEffect(() => {
    loadBranches()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async load; setState runs after the await
    loadRequests()
    loadTemplate()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadBranches is re-created every render; tenant?.id is the real trigger
  }, [tenant?.id])

  useEffect(() => {
    window.addEventListener('tengapos:force-refresh', loadBranches)
    return () => window.removeEventListener('tengapos:force-refresh', loadBranches)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant?.id])

  // Load staff + their extra-branch grants whenever the Vendor opens a
  // branch detail, powers the Staff Access card.
  useEffect(() => {
    if (!viewing || !canManage || !tenant?.id) return
    fetchStaff(tenant.id).then(setStaff).catch((err) => console.warn('Failed to load staff for branch access:', err))
    fetchUserBranchGrants(tenant.id).then(setGrants).catch((err) => console.warn('Failed to load branch grants:', err))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewing?.id, canManage, tenant?.id])

  const refreshAccess = async () => {
    const [s, g] = await Promise.all([fetchStaff(tenant.id), fetchUserBranchGrants(tenant.id)])
    setStaff(s); setGrants(g)
  }

  const handleGrantAccess = async (member) => {
    setAccessBusy(member.id)
    try {
      await assignUserBranch(member.id, viewing.id)
      await refreshAccess()
      toast.success(`${member.name} can now access ${viewing.name}`)
    } catch (err) {
      toast.error(err.message || 'Failed to grant access')
    } finally { setAccessBusy(null) }
  }

  const handleRevokeAccess = async (member) => {
    setAccessBusy(member.id)
    try {
      await unassignUserBranch(member.id, viewing.id)
      await refreshAccess()
      toast.success(`Access to ${viewing.name} revoked for ${member.name}`)
    } catch (err) {
      toast.error(err.message || 'Failed to revoke access')
    } finally { setAccessBusy(null) }
  }

  const handleSetHomeBranch = async (member, branchId) => {
    setAccessBusy(member.id)
    try {
      await setStaffHomeBranch(member.id, branchId)
      await refreshAccess()
      toast.success(`${member.name}'s home branch updated`)
    } catch (err) {
      toast.error(err.message || 'Failed to update home branch')
    } finally { setAccessBusy(null) }
  }

  // Per-branch config override — write-on-change, row stores only keys
  // that differ from the template.
  const handleSaveSettings = async (branchId, settings) => {
    try {
      const saved = await updateBranchSettings(branchId, settings)
      setBranches((prev) => prev.map((b) => (b.id === branchId ? { ...b, settings: saved } : b)))
      setViewing((v) => (v && v.id === branchId ? { ...v, settings: saved } : v))
    } catch (err) {
      toast.error(err.message || 'Failed to save configuration')
    }
  }

  const handleSaveTemplate = async (pushAll) => {
    setTemplateBusy(true)
    try {
      await saveBranchTemplate(tenant.id, templateDraft)
      setTemplate(templateDraft)
      if (pushAll) {
        const n = await applyBranchTemplate(tenant.id, templateDraft, BRANCH_CONFIG_FIELDS.map((f) => f.key))
        toast.success(`Template applied to ${n} branch${n === 1 ? '' : 'es'}`)
        loadBranches()
      } else {
        toast.success('Template saved — new keys apply to branches that don\'t override them')
      }
    } catch (err) {
      toast.error(err.message || 'Failed to save template')
    } finally { setTemplateBusy(false) }
  }

  if (viewing) {
    return (
      <div className="p-4 sm:p-6">
        <BranchDetail
          branch={viewing}
          onBack={() => setViewing(null)}
          staff={staff}
          grants={grants}
          allBranches={branches}
          canManageAccess={canManage}
          onGrant={handleGrantAccess}
          onRevoke={handleRevokeAccess}
          onSetHome={handleSetHomeBranch}
          accessBusy={accessBusy}
          template={template}
          onSaveSettings={canManage ? handleSaveSettings : undefined}
        />
      </div>
    )
  }

  const handleSave = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      if (editing) {
        const updated = await updateBranch(editing.id, { name: form.name, address: form.address, phone: form.phone, isActive: form.status === 'active', refPrefix: form.refPrefix.trim() || null })
        setBranches(prev => prev.map(b => b.id === editing.id ? { ...b, ...updated, isMain: updated.is_main, status: updated.is_active ? 'active' : 'inactive' } : b))
        toast.success('Branch updated'); setEditing(null)
      } else if (branches.length === 0) {
        // First branch is always free, paid branches never reach
        // insertBranch (the DB trigger enforces this server-side too).
        const created = await insertBranch(tenant.id, { name: form.name, address: form.address, phone: form.phone, refPrefix: form.refPrefix.trim() || null })
        setBranches(prev => [...prev, { ...created, isMain: false, status: 'active', location: created.address || '', manager: '', staff: 0, revenue: 0, expenses: 0, orders: 0, topProducts: [], inventory: [] }])
        toast.success('Branch added'); setShowNew(false)
      } else {
        // Additional branch → collect payment first; the branch is
        // created server-side once payment is confirmed.
        setPayStep({ kind: 'setup', name: form.name, address: form.address, phone: form.phone })
        setPayMonths(1)
        setPayMethod('paynow')
        setShowNew(false)
      }
      setForm(BLANK)
    } catch (err) {
      toast.error(err.message || 'Failed to save branch')
    } finally {
      setSaving(false)
    }
  }

  const payAmount = payStep?.kind === 'renewal'
    ? pricing.monthly * payMonths
    : pricing.setup + pricing.monthly * payMonths

  const invokeCheckout = async (req) => {
    const { data: { session } } = await supabase.auth.getSession()
    const { data, error } = await supabase.functions.invoke('signup-checkout', {
      body: {
        type: req.kind === 'setup' ? 'branch' : 'branch_renewal',
        branch_request_id: req.id,
        provider: req.method === 'cash' ? 'paynow' : req.method,
        return_url: `${window.location.origin}/app/branches`,
      },
      headers: { Authorization: `Bearer ${session?.access_token}` },
    })
    if (error) {
      let msg = error.message
      try {
        const ctx = await error.context?.json()
        if (ctx?.error) msg = ctx.error
      } catch { /* keep default */ }
      throw new Error(msg)
    }
    if (data?.error) throw new Error(data.error)
    if (!data?.url) throw new Error('No checkout URL returned')
    window.location.assign(data.url)
  }

  const submitPayment = async () => {
    if (!payStep) return
    setPaying(true)
    try {
      const isSetup = payStep.kind === 'setup'
      const base = {
        tenant_id: tenant.id,
        kind: payStep.kind,
        months: payMonths,
        amount: payAmount,
        method: payMethod,
      }
      const payload = isSetup
        ? { ...base, name: payStep.name, address: payStep.address, phone: payStep.phone }
        : { ...base, branch_id: payStep.branch.id, name: payStep.branch.name }

      const { data: reqRow, error: reqErr } = await supabase
        .from('branch_requests')
        .insert(payload)
        .select('id, kind, method')
        .single()
      if (reqErr) throw reqErr

      if (payMethod === 'cash') {
        toast.success(isSetup
          ? 'Branch request sent! Our team will confirm your payment and create the branch.'
          : 'Renewal request sent! Our team will confirm your payment.')
        setPayStep(null)
        loadRequests()
        return
      }
      await invokeCheckout(reqRow)
    } catch (err) {
      toast.error(err.message || 'Could not submit payment')
    } finally {
      setPaying(false)
    }
  }

  const resumeCheckout = async (req) => {
    setPaying(true)
    try { await invokeCheckout(req) } catch (err) {
      toast.error(err.message || 'Could not resume checkout')
    } finally {
      setPaying(false)
    }
  }

  const handleDelete = async (id) => {
    const b = branches.find(x => x.id === id)
    if (b?.isMain || b?.is_main) { toast.error('Cannot delete main branch'); return }
    try {
      await deleteBranch(id)
      setBranches(prev => prev.filter(x => x.id !== id))
      toast.success('Branch removed')
    } catch (err) {
      toast.error(err.message || (navigator.onLine ? 'Failed to delete branch' : "You're offline, this needs a connection to save"))
    }
  }

  const openEdit = (branch) => {
    setForm({ name: branch.name, location: branch.location || branch.address || '', address: branch.address || '', phone: branch.phone || '', manager: branch.manager || '', status: branch.status || 'active', refPrefix: branch.ref_prefix || '' })
    setEditing(branch)
  }

  const visibleBranches = isBranchScoped
    ? branches.filter((b) => b.id === homeBranch?.id)
    : branches
  const totalRevenue = visibleBranches.reduce((s, b) => s + (b.revenue || 0), 0)
  const totalStaff = visibleBranches.reduce((s, b) => s + (b.staff || 0), 0)

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Branches</h1>
          <p className="text-sm text-slate-500">{visibleBranches.length} location{visibleBranches.length !== 1 ? 's' : ''} · {totalStaff} total staff · {formatCurrency(totalRevenue)} combined revenue</p>
        </div>
        {canManage && (
          <button
            onClick={() => { setForm(BLANK); setShowNew(true) }}
            className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-brand-700"
          >
            <Plus className="h-4 w-4" />
            Add Branch
          </button>
        )}
      </div>

      {/* Pending branch payments / requests */}
      {requests.length > 0 && (
        <div className="mb-6 space-y-2">
          {requests.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800 dark:bg-amber-950/30">
              <div className="flex items-center gap-2 text-sm text-amber-800 dark:text-amber-200">
                <CircleDollarSign className="h-4 w-4" />
                <span>
                  {r.kind === 'renewal' ? 'Hosting renewal' : 'New branch'} <b>{r.name || ''}</b>, {formatCurrency(r.amount)}
                  {r.method === 'cash' ? ' · awaiting confirmation' : ' · awaiting payment'}
                </span>
              </div>
              {r.method !== 'cash' && (
                <button
                  onClick={() => resumeCheckout(r)}
                  disabled={paying}
                  className="flex items-center gap-1.5 rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  <CreditCard className="h-3.5 w-3.5" /> Pay now
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Summary row */}
      {visibleBranches.length > 0 && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <DollarSign className="mb-1.5 h-5 w-5 text-brand-500" />
            <div className="text-xl font-extrabold text-slate-900 dark:text-white">{formatCurrency(totalRevenue)}</div>
            <div className="text-xs text-slate-500">Combined Revenue</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <Users className="mb-1.5 h-5 w-5 text-purple-500" />
            <div className="text-xl font-extrabold text-slate-900 dark:text-white">{totalStaff}</div>
            <div className="text-xs text-slate-500">Total Staff</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <Store className="mb-1.5 h-5 w-5 text-green-500" />
            <div className="text-xl font-extrabold text-slate-900 dark:text-white">{visibleBranches.filter(b => b.status === 'active').length}</div>
            <div className="text-xs text-slate-500">Active Branches</div>
          </div>
        </div>
      )}

      {/* Global branch template — configure once, push everywhere */}
      {canManage && visibleBranches.length > 0 && (
        <div className="mb-6 rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <button
            onClick={() => setShowTemplate(!showTemplate)}
            className="flex w-full items-center justify-between px-5 py-4 text-left"
          >
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-brand-100 p-2 dark:bg-brand-900/40">
                <Settings2 className="h-4 w-4 text-brand-600 dark:text-brand-400" />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900 dark:text-white">Branch template</p>
                <p className="text-xs text-slate-400">Configure once — every branch inherits it; override per branch when one site differs</p>
              </div>
            </div>
            <span className="text-xs font-semibold text-brand-600 dark:text-brand-400">{showTemplate ? 'Hide' : 'Configure'}</span>
          </button>
          {showTemplate && (
            <div className="border-t border-slate-100 px-5 pb-5 pt-4 dark:border-slate-800">
              <div className="grid gap-x-8 sm:grid-cols-2">
                {BRANCH_CONFIG_FIELDS.map((f) => (
                  <ConfigField
                    key={f.key}
                    field={f}
                    value={templateDraft[f.key]}
                    inherited={undefined}
                    onChange={(key, v) => {
                      const next = { ...templateDraft }
                      if (v === '' || v === undefined) delete next[key]
                      else next[key] = v
                      setTemplateDraft(next)
                    }}
                  />
                ))}
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  onClick={() => handleSaveTemplate(false)}
                  disabled={templateBusy}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Save template only
                </button>
                <button
                  onClick={() => handleSaveTemplate(true)}
                  disabled={templateBusy}
                  className="flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-xs font-bold text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" /> Save &amp; push to all {visibleBranches.length} branch{visibleBranches.length === 1 ? '' : 'es'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {visibleBranches.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-200 py-20 dark:border-slate-700">
          <Store className="mb-3 h-10 w-10 text-slate-300 dark:text-slate-700" />
          <p className="text-sm font-medium text-slate-500">No branches yet</p>
          {canManage && <p className="mt-1 text-xs text-slate-400">Click "Add Branch" to set up your first location</p>}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <AnimatePresence>
            {visibleBranches.map((branch, i) => (
              <motion.div
                key={branch.id}
                layout
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={{ delay: i * 0.05 }}
                className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
              >
                {/* Header */}
                <div className="mb-4 flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <div className="rounded-xl bg-brand-100 p-2.5 dark:bg-brand-900/40">
                      <Store className="h-5 w-5 text-brand-600 dark:text-brand-400" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-bold text-slate-900 dark:text-white">{branch.name}</h3>
                        {branch.isMain && <span className="rounded-full bg-brand-100 px-2 py-0.5 text-[10px] font-bold uppercase text-brand-700 dark:bg-brand-900/40 dark:text-brand-400">Main</span>}
                      </div>
                      {branch.location && (
                        <div className="flex items-center gap-1 text-xs text-slate-500">
                          <MapPin className="h-3 w-3" />{branch.location}
                        </div>
                      )}
                      <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${billingBadge(branch).cls}`}>
                        {billingBadge(branch).text}
                      </span>
                    </div>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${branch.status === 'active' ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400' : 'bg-slate-100 text-slate-500'}`}>
                    {branch.status}
                  </span>
                </div>

                {/* Stats */}
                <div className="mb-4 grid grid-cols-2 gap-2">
                  <div className="rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800">
                    <DollarSign className="mb-1 h-3.5 w-3.5 text-slate-400" />
                    <div className="text-sm font-bold text-slate-900 dark:text-white">{formatCurrency(branch.revenue)}</div>
                    <div className="text-xs text-slate-400">Revenue</div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800">
                    <Users className="mb-1 h-3.5 w-3.5 text-slate-400" />
                    <div className="text-sm font-bold text-slate-900 dark:text-white">{branch.staff}</div>
                    <div className="text-xs text-slate-400">Staff</div>
                  </div>
                </div>

                {branch.manager && (
                  <p className="mb-3 text-xs text-slate-500">
                    Manager: <span className="font-semibold text-slate-700 dark:text-slate-300">{branch.manager}</span>
                  </p>
                )}

                {/* Actions */}
                <div className="flex gap-2">
                  <button
                    onClick={() => setViewing(branch)}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <Eye className="h-3.5 w-3.5" />View Details
                  </button>
                  {canManage && (
                    <>
                      {(branch.billing_status === 'active' || branch.billing_status === 'lapsed') && (
                        <button
                          onClick={() => { setPayStep({ kind: 'renewal', branch }); setPayMonths(1); setPayMethod('paynow') }}
                          className={`rounded-xl border p-2 ${branch.billing_status === 'lapsed' ? 'border-red-200 text-red-500 hover:bg-red-50 dark:border-red-800 dark:text-red-400' : 'border-slate-200 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800'}`}
                          title="Renew hosting"
                        >
                          <RefreshCw className="h-4 w-4" />
                        </button>
                      )}
                      <button onClick={() => openEdit(branch)} className="rounded-xl border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800">
                        <Edit3 className="h-4 w-4" />
                      </button>
                      {!branch.isMain && (
                        <button onClick={() => handleDelete(branch.id)} className="rounded-xl border border-red-200 p-2 text-red-500 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/30">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      )}

      {/* Add / Edit Modal */}
      <Modal
        isOpen={showNew || !!editing}
        onClose={() => { setShowNew(false); setEditing(null); setForm(BLANK) }}
        title={editing ? `Edit: ${editing.name}` : 'Add Branch'}
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Branch Name *</label>
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Bulawayo Branch"
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Location</label>
            <input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })}
              placeholder="e.g. Bulawayo CBD"
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Street Address</label>
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })}
              placeholder="e.g. 12 Fife St, Bulawayo"
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Phone</label>
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="+263..."
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Status</label>
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Reference Prefix</label>
            <input value={form.refPrefix} onChange={(e) => setForm({ ...form, refPrefix: e.target.value.toUpperCase() })}
              placeholder={`e.g. B${branches.length + 1}`} maxLength={8}
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <p className="mt-1 text-xs text-slate-400">Starts every order/receipt number for this branch, e.g. B2-000123. Blank auto-assigns the next number. Existing receipts never change.</p>
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Branch Manager</label>
            <input value={form.manager} onChange={(e) => setForm({ ...form, manager: e.target.value })}
              placeholder="Manager name"
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>
          <div className="flex gap-3 pt-2">
            <button type="button" onClick={() => { setShowNew(false); setEditing(null); setForm(BLANK) }}
              className="flex-1 rounded-xl border border-slate-200 py-2.5 text-sm font-semibold dark:border-slate-700 dark:text-white">
              Cancel
            </button>
            <button type="submit"
              className="flex-1 rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white hover:bg-brand-700">
              {editing ? 'Save Changes' : branches.length === 0 ? 'Add Branch' : 'Continue to Payment'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Branch payment, setup fee + first hosting months, or renewal */}
      <Modal
        isOpen={!!payStep}
        onClose={() => setPayStep(null)}
        title={payStep?.kind === 'renewal' ? `Renew Hosting ${payStep?.branch?.name}` : 'Pay for New Branch'}
      >
        <div className="space-y-4">
          {payStep?.kind === 'setup' && (
            <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <p className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white"><Store className="h-4 w-4" /> {payStep.name}</p>
              {payStep.address && <p className="mt-1 flex items-center gap-2 text-sm text-slate-500"><MapPin className="h-3.5 w-3.5" />{payStep.address}</p>}
            </div>
          )}

          <div>
            <p className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Hosting period</p>
            <div className="grid grid-cols-2 gap-2">
              {HOSTING_MONTH_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  onClick={() => setPayMonths(o.value)}
                  className={`rounded-xl border px-3 py-2 text-sm font-semibold ${payMonths === o.value ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'}`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Payment method</p>
            <div className="grid grid-cols-3 gap-2">
              {[
                { value: 'paynow', label: 'Paynow' },
                { value: 'stripe', label: 'Card' },
                { value: 'cash', label: 'Cash' },
              ].map((o) => (
                <button
                  key={o.value}
                  onClick={() => setPayMethod(o.value)}
                  className={`rounded-xl border px-3 py-2 text-sm font-semibold ${payMethod === o.value ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'}`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {payMethod === 'cash' && (
              <p className="mt-2 text-xs text-slate-500">Our operations team confirms cash payments, then the branch goes live.</p>
            )}
          </div>

          <div className="space-y-1 rounded-xl bg-slate-50 px-4 py-3 text-sm dark:bg-slate-800">
            {payStep?.kind === 'setup' && (
              <div className="flex justify-between text-slate-600 dark:text-slate-300">
                <span>Once-off setup</span><span>{fmtUsd(pricing.setup)}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Hosting, {payMonths} month{payMonths > 1 ? 's' : ''}</span>
              <span>{fmtUsd(pricing.monthly * payMonths)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-1 font-bold text-slate-900 dark:border-slate-700 dark:text-white">
              <span>Due now</span><span>{fmtUsd(payAmount)}</span>
            </div>
          </div>

          <div className="flex gap-3 pt-2">
            <button onClick={() => setPayStep(null)}
              className="flex-1 rounded-xl border border-slate-200 py-2.5 text-sm font-semibold dark:border-slate-700 dark:text-white">
              Cancel
            </button>
            <button onClick={submitPayment} disabled={paying}
              className="flex-1 rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50">
              {paying ? 'Processing…' : payMethod === 'cash' ? 'Send Request' : `Pay ${fmtUsd(payAmount)}`}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
