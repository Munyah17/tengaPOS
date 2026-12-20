import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import {
  Search, Building2, Store, RefreshCw, CheckCircle, XCircle,
  Clock, Layers, User,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { CURRENCIES } from '@/utils/constants'
import { formatDate } from '@/utils/formatters'
import {
  fetchBranches, updateBranchSettings, saveBranchTemplate, applyBranchTemplate,
  submitConfigChange, fetchPendingConfigChanges, approveConfigChange, rejectConfigChange,
} from '@/lib/db'
import { BRANCH_CONFIG_FIELDS } from '@/lib/branchConfig'
import { loadWithOfflineCache } from '@/lib/offlineCache'

// One searchable control panel for every configurable knob in the app.
// Grouped by area; each field declares the label the search matches on.
// Save paths are the same as Settings.jsx: Vendors write directly, a Shop
// Manager's General edits go through the tracked submit_config_change
// flow (applies now, reverts in 48h unless the owner approves).

const inputCls =
  'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white'

function Field({ label, children, hint }) {
  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">{label}</label>
      {children}
      {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
    </div>
  )
}

function BranchField({ field, value, inherited, onChange }) {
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
        {overridden && (
          <button type="button" onClick={() => onChange(field.key, undefined)} title="Reset to template"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800">
            <RefreshCw className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  )
}

export default function Configurations() {
  const { tenant, role, branch: homeBranch, initAuth } = useAuthStore()
  const isVendor = role === 'vendor'
  const [query, setQuery] = useState('')

  // General
  const [businessName, setBusinessName] = useState(tenant?.name || '')
  const [currency, setCurrency] = useState(tenant?.currency || 'USD')
  const [generalSaving, setGeneralSaving] = useState(false)

  // Branches + template
  const [branches, setBranches] = useState([])
  const [template, setTemplate] = useState({})
  const [templateDraft, setTemplateDraft] = useState({})
  const [templateSaving, setTemplateSaving] = useState(false)
  const [branchDrafts, setBranchDrafts] = useState({})
  const [branchSaving, setBranchSaving] = useState(null)

  // Pending review queue (Vendor)
  const [pendingChanges, setPendingChanges] = useState([])
  const [deciding, setDeciding] = useState(null)

  /* eslint-disable react-hooks/set-state-in-effect -- syncing form fields to the loaded tenant record */
  useEffect(() => {
    if (!tenant) return
    setBusinessName(tenant.name || '')
    setCurrency(tenant.currency || 'USD')
    const tpl = tenant.branch_template || {}
    setTemplate(tpl)
    setTemplateDraft(tpl)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant?.id])
  /* eslint-enable react-hooks/set-state-in-effect */

  const loadBranches = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['branches', tenant.id],
      () => fetchBranches(tenant.id),
      {
        onData: (res) => {
          // This key is shared with Branches.jsx which caches { rows, overview };
          // this page caches a bare array. Accept either, and never let a
          // malformed cached value become a non-array `branches` state.
          const rows = Array.isArray(res) ? res : Array.isArray(res?.rows) ? res.rows : []
          setBranches(rows)
          const drafts = {}
          for (const b of rows) drafts[b.id] = { ...(b.settings || {}) }
          setBranchDrafts(drafts)
        },
      },
    )
  }
  useEffect(loadBranches, [tenant?.id])

  const loadPending = () => {
    if (!tenant?.id || !isVendor) return
    fetchPendingConfigChanges(tenant.id)
      .then((d) => setPendingChanges(Array.isArray(d) ? d : []))
      .catch((err) => console.warn('Failed to load pending config changes:', err))
  }
  useEffect(loadPending, [tenant?.id, isVendor])

  const pending = pendingChanges.filter((c) => c.status === 'pending')

  const saveGeneral = async () => {
    setGeneralSaving(true)
    try {
      if (isVendor) {
        const { error } = await supabase
          .from('tenants')
          .update({ name: businessName.trim(), currency })
          .eq('id', tenant.id)
        if (error) throw error
        toast.success('Business profile saved')
      } else {
        await submitConfigChange(tenant.id, homeBranch?.id, 'general', null, {
          name: businessName.trim(), currency,
        })
        toast.success("Submitted, applies now and awaits the owner's approval")
      }
      await initAuth()
    } catch (err) {
      toast.error(err.message || 'Could not save')
    } finally {
      setGeneralSaving(false)
    }
  }

  const saveTemplate = async () => {
    setTemplateSaving(true)
    try {
      await saveBranchTemplate(tenant.id, templateDraft)
      toast.success('Template saved, branches inherit it unless they override')
      await initAuth()
    } catch (err) {
      toast.error(err.message || 'Could not save template')
    } finally {
      setTemplateSaving(false)
    }
  }

  const pushTemplate = async () => {
    setTemplateSaving(true)
    try {
      const n = await applyBranchTemplate(tenant.id, templateDraft, [])
      toast.success(`Template pushed, ${n} branch${n === 1 ? '' : 'es'} now inherit it`)
    } catch (err) {
      toast.error(err.message || 'Could not push template')
    } finally {
      setTemplateSaving(false)
    }
  }

  const saveBranch = async (branchId) => {
    setBranchSaving(branchId)
    try {
      const cleaned = Object.fromEntries(
        Object.entries(branchDrafts[branchId] || {}).filter(([, v]) => v !== undefined && v !== '')
      )
      await updateBranchSettings(branchId, cleaned)
      toast.success('Branch configuration saved')
      loadBranches()
    } catch (err) {
      toast.error(err.message || 'Could not save branch')
    } finally {
      setBranchSaving(null)
    }
  }

  const decide = async (change, approve) => {
    setDeciding(change.id)
    try {
      if (approve) await approveConfigChange(change.id)
      else await rejectConfigChange(change.id)
      toast.success(approve ? 'Change approved' : 'Change rejected, values reverted')
      loadPending()
      await initAuth()
    } catch (err) {
      toast.error(err.message || 'Could not update')
    } finally {
      setDeciding(null)
    }
  }

  const setDraft = (branchId, key, value) =>
    setBranchDrafts((d) => ({ ...d, [branchId]: { ...(d[branchId] || {}), [key]: value } }))

  const q = query.trim().toLowerCase()
  const matches = (text) => !q || text.toLowerCase().includes(q)
  const groupVisible = (name, fields) => matches(name) || fields.some((f) => matches(f))
  const fieldVisible = (name) => matches(name)

  const generalFields = ['Business name', 'Currency']
  const visibleBranches = (Array.isArray(branches) ? branches : []).filter((b) =>
    matches(b.name) || BRANCH_CONFIG_FIELDS.some((f) => matches(f.label))
  )

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="mx-auto max-w-4xl space-y-6 p-4 pb-24 sm:p-6"
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Configurations</h1>
          <p className="text-sm text-slate-500">Every configurable feature and function, in one place.</p>
        </div>
      </div>

      <div className="relative">
        <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search configurations, e.g. tax, currency, EcoCash, hours…"
          className="w-full rounded-2xl border border-slate-200 bg-white py-3 pl-10 pr-4 text-sm shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
        />
      </div>

      {/* ─── Business profile ─── */}
      {groupVisible('Business profile', generalFields) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-4 flex items-center gap-2">
            <Building2 className="h-4 w-4 text-brand-600" />
            <h2 className="font-bold text-slate-900 dark:text-white">Business profile</h2>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {fieldVisible('Business name') && (
              <Field label="Business name">
                <input type="text" value={businessName} onChange={(e) => setBusinessName(e.target.value)} className={inputCls} />
              </Field>
            )}
            {fieldVisible('Currency') && (
              <Field label="Currency">
                <select value={currency} onChange={(e) => setCurrency(e.target.value)} className={inputCls}>
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>{c.label}</option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          <button
            onClick={saveGeneral}
            disabled={generalSaving}
            className="mt-4 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-60"
          >
            {generalSaving ? 'Saving…' : isVendor ? 'Save profile' : 'Submit for approval'}
          </button>
          {!isVendor && (
            <p className="mt-2 text-xs text-slate-400">
              Applies now and reverts automatically if the owner doesn't approve within 48h.
            </p>
          )}
        </section>
      )}

      {/* ─── Branch template ─── */}
      {isVendor && groupVisible('Branch template', BRANCH_CONFIG_FIELDS.map((f) => f.label)) && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-1 flex items-center gap-2">
            <Layers className="h-4 w-4 text-brand-600" />
            <h2 className="font-bold text-slate-900 dark:text-white">Branch configuration template</h2>
          </div>
          <p className="mb-4 text-xs text-slate-400">Set once, every branch inherits. Per-branch values below override it.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {BRANCH_CONFIG_FIELDS.filter((f) => fieldVisible(f.label)).map((f) => (
              <Field key={f.key} label={f.label}>
                {f.type === 'toggle' ? (
                  <button
                    type="button"
                    onClick={() => setTemplateDraft((t) => ({ ...t, [f.key]: !(t[f.key] !== false && t[f.key] !== 'false') }))}
                    className={`relative h-6 w-11 rounded-full transition-colors ${templateDraft[f.key] === false || templateDraft[f.key] === 'false' ? 'bg-slate-300 dark:bg-slate-700' : 'bg-brand-600'}`}
                  >
                    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${templateDraft[f.key] === false || templateDraft[f.key] === 'false' ? 'left-0.5' : 'left-[22px]'}`} />
                  </button>
                ) : (
                  <input
                    type={f.type}
                    value={templateDraft[f.key] ?? ''}
                    placeholder={f.placeholder}
                    onChange={(e) => setTemplateDraft((t) => ({ ...t, [f.key]: e.target.value }))}
                    className={inputCls}
                  />
                )}
              </Field>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              onClick={saveTemplate}
              disabled={templateSaving}
              className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-60"
            >
              {templateSaving ? 'Saving…' : 'Save template'}
            </button>
            <button
              onClick={pushTemplate}
              disabled={templateSaving}
              className="rounded-xl border border-brand-600 px-5 py-2.5 text-sm font-bold text-brand-600 hover:bg-brand-50 disabled:opacity-60 dark:hover:bg-brand-950/30"
            >
              Push to all branches
            </button>
          </div>
        </section>
      )}

      {/* ─── Per-branch overrides ─── */}
      {visibleBranches.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <Store className="h-4 w-4 text-brand-600" />
            <h2 className="font-bold text-slate-900 dark:text-white">Branch overrides</h2>
          </div>
          {visibleBranches.map((b) => (
            <div key={b.id} className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
              <div className="mb-2 flex items-center justify-between">
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">{b.name}</p>
                  <p className="text-xs text-slate-400">{b.location || b.address || '—'}</p>
                </div>
                {isVendor && (
                  <button
                    onClick={() => saveBranch(b.id)}
                    disabled={branchSaving === b.id}
                    className="rounded-xl bg-brand-600 px-4 py-2 text-xs font-bold text-white hover:bg-brand-700 disabled:opacity-60"
                  >
                    {branchSaving === b.id ? 'Saving…' : 'Save'}
                  </button>
                )}
              </div>
              <div>
                {BRANCH_CONFIG_FIELDS.map((f) => (
                  <BranchField
                    key={f.key}
                    field={f}
                    value={(branchDrafts[b.id] || {})[f.key]}
                    inherited={template[f.key]}
                    onChange={isVendor ? (k, v) => setDraft(b.id, k, v) : () => {}}
                  />
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      {/* ─── Pending review queue (Vendor) ─── */}
      {isVendor && pending.length > 0 && (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5 dark:border-amber-700/50 dark:bg-amber-900/10">
          <div className="mb-4 flex items-center gap-2">
            <Clock className="h-4 w-4 text-amber-600" />
            <h2 className="font-bold text-amber-900 dark:text-amber-200">
              Pending approvals ({pending.length})
            </h2>
          </div>
          <p className="mb-4 text-xs text-amber-700 dark:text-amber-400">
            Staff changes apply immediately and revert automatically 48h after submission unless you approve.
          </p>
          <div className="space-y-3">
            {pending.map((c) => (
              <div key={c.id} className="rounded-xl border border-amber-200 bg-white p-4 dark:border-amber-800/40 dark:bg-slate-900">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold capitalize text-slate-900 dark:text-white">
                      {c.config_area.replace(/_/g, ' ')}
                    </p>
                    <p className="text-xs text-slate-500">
                      <User className="mr-1 inline h-3 w-3" />
                      {c.submitter?.name || 'Staff'} · {formatDate(c.created_at)} · expires {formatDate(c.expires_at)}
                    </p>
                    <div className="mt-2 space-y-0.5 text-xs">
                      {Object.entries(c.new_values || {}).map(([k, v]) => (
                        <p key={k} className="text-slate-600 dark:text-slate-300">
                          <span className="font-medium">{k}:</span>{' '}
                          <span className="text-slate-400 line-through">{String(c.old_values?.[k] ?? '—')}</span>
                          {' → '}{String(v)}
                        </p>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-shrink-0 gap-1.5">
                    <button
                      onClick={() => decide(c, true)}
                      disabled={deciding === c.id}
                      className="flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-green-700 disabled:opacity-60"
                    >
                      <CheckCircle className="h-3.5 w-3.5" /> Approve
                    </button>
                    <button
                      onClick={() => decide(c, false)}
                      disabled={deciding === c.id}
                      className="flex items-center gap-1 rounded-lg bg-red-100 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-200 disabled:opacity-60 dark:bg-red-950 dark:text-red-300"
                    >
                      <XCircle className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </motion.div>
  )
}
