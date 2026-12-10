import { useEffect, useState } from 'react'
import { Store, CheckCircle, XCircle, Clock, Banknote, Zap, CalendarClock } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import toast from 'react-hot-toast'

const fmtUsd = (n) => `$${Number(n || 0).toFixed(2)}`

export default function AdminBranchRequests() {
  const { user } = useAuthStore()
  const [requests, setRequests] = useState([])
  const [tenants, setTenants] = useState([])
  const [paidBranches, setPaidBranches] = useState([])
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState(false)

  // Manual grant
  const [grantTenant, setGrantTenant] = useState('')
  const [grantName, setGrantName] = useState('')
  const [grantMonths, setGrantMonths] = useState(1)

  const load = async () => {
    const [{ data: reqs }, { data: tenantData }, { data: paid }] = await Promise.all([
      supabase.from('branch_requests').select('*, tenants(name, slug), branches(name)').order('created_at', { ascending: false }).limit(100),
      supabase.from('tenants').select('id, name').eq('status', 'active').order('name'),
      supabase.from('branches').select('id, name, billing_status, billing_paid_until, is_active, tenants(name)')
        .neq('billing_status', 'included').is('deleted_at', null).order('billing_paid_until', { ascending: true }).limit(100),
    ])
    setRequests(reqs || [])
    setTenants(tenantData || [])
    setPaidBranches(paid || [])
    setLoading(false)
  }

  // eslint-disable-next-line react-hooks/set-state-in-effect -- async load; setState runs after the await
  useEffect(() => { load() }, [])

  const decide = async (req, approve) => {
    setWorking(true)
    try {
      if (approve) {
        // SECURITY DEFINER function — creates the branch for setup
        // requests, extends + reactivates for renewals.
        const { error } = await supabase.rpc('approve_branch_request', { p_request_id: req.id })
        if (error) throw error
        await supabase.from('audit_logs').insert({
          actor_id: user?.id,
          actor_email: user?.email,
          action: 'branch_request_approved',
          target_type: 'branch_request',
          target_id: req.id,
          details: { tenant_name: req.tenants?.name, kind: req.kind, branch_name: req.name, months: req.months },
        })
      } else {
        const { error } = await supabase
          .from('branch_requests')
          .update({ status: 'rejected', decided_at: new Date().toISOString(), decided_by: user?.id })
          .eq('id', req.id)
        if (error) throw error
      }
      toast.success(approve ? `Approved — ${req.kind === 'renewal' ? 'hosting renewed' : `branch created for ${req.tenants?.name}`}` : 'Request rejected')
      load()
    } catch (err) {
      toast.error(err.message)
    } finally {
      setWorking(false)
    }
  }

  const manualGrant = async () => {
    if (!grantTenant || !grantName.trim()) { toast.error('Pick a business and enter a branch name'); return }
    setWorking(true)
    try {
      // Same path as a cash request: insert a pending request, then run
      // it through approve_branch_request so the branch gets created
      // with correct billing fields.
      const { data: reqRow, error: insErr } = await supabase.from('branch_requests').insert({
        tenant_id: grantTenant,
        kind: 'setup',
        name: grantName.trim(),
        months: grantMonths,
        amount: 0,
        method: 'cash',
      }).select('id').single()
      if (insErr) throw insErr
      const { error } = await supabase.rpc('approve_branch_request', { p_request_id: reqRow.id })
      if (error) throw error
      const t = tenants.find((x) => x.id === grantTenant)
      await supabase.from('audit_logs').insert({
        actor_id: user?.id,
        actor_email: user?.email,
        action: 'branch_manually_granted',
        target_type: 'tenant',
        target_id: grantTenant,
        details: { tenant_name: t?.name, branch_name: grantName.trim(), months: grantMonths },
      })
      toast.success(`Branch "${grantName.trim()}" created for ${t?.name}`)
      setGrantName('')
      load()
    } catch (err) {
      toast.error(err.message)
    } finally {
      setWorking(false)
    }
  }

  const pending = requests.filter((r) => r.status === 'pending')

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Branch Requests</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Paid additional branches — $50 setup + $10/month hosting. Cash approvals and manual grants.
        </p>
      </div>

      {/* Pending requests */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
        <div className="mb-3 flex items-center gap-2">
          <Banknote className="h-5 w-5 text-amber-500" />
          <h2 className="font-bold text-slate-900 dark:text-white">Pending Requests ({pending.length})</h2>
        </div>
        {loading ? (
          <p className="py-6 text-center text-sm text-slate-500">Loading…</p>
        ) : pending.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">No pending requests, all caught up.</p>
        ) : (
          <div className="space-y-2">
            {pending.map((req) => (
              <div key={req.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800/40 dark:bg-amber-900/10">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-900 dark:text-white">
                    {req.tenants?.name} — {req.kind === 'renewal' ? 'Renewal' : 'New branch'}: {req.name}
                  </p>
                  <p className="text-xs text-slate-500">
                    {fmtUsd(req.amount)} · {req.method} · {req.months} month{req.months !== 1 ? 's' : ''} hosting ·
                    requested {new Date(req.created_at).toLocaleDateString('en-GB')}
                  </p>
                </div>
                <button
                  onClick={() => decide(req, true)}
                  disabled={working}
                  className="flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-xs font-bold text-white hover:bg-green-700 disabled:opacity-60"
                >
                  <CheckCircle className="h-3.5 w-3.5" /> Approve
                </button>
                <button
                  onClick={() => decide(req, false)}
                  disabled={working}
                  className="flex items-center gap-1.5 rounded-lg bg-red-600/10 px-4 py-2 text-xs font-semibold text-red-500 hover:bg-red-600/20 disabled:opacity-60"
                >
                  <XCircle className="h-3.5 w-3.5" /> Reject
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Manual grant */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
        <div className="mb-3 flex items-center gap-2">
          <Zap className="h-5 w-5 text-indigo-500" />
          <h2 className="font-bold text-slate-900 dark:text-white">Manual Grant (comp a branch)</h2>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <select
            value={grantTenant}
            onChange={(e) => setGrantTenant(e.target.value)}
            className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none dark:border-white/10 dark:bg-slate-800 dark:text-white"
          >
            <option value="">- Select business -</option>
            {tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <input
            value={grantName}
            onChange={(e) => setGrantName(e.target.value)}
            placeholder="Branch name"
            className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none dark:border-white/10 dark:bg-slate-800 dark:text-white"
          />
          <select
            value={grantMonths}
            onChange={(e) => setGrantMonths(Number(e.target.value))}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none dark:border-white/10 dark:bg-slate-800 dark:text-white"
          >
            {[1, 3, 6, 12].map((m) => <option key={m} value={m}>{m} month{m > 1 ? 's' : ''}</option>)}
          </select>
          <button
            onClick={manualGrant}
            disabled={working}
            className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            Create
          </button>
        </div>
      </div>

      {/* Paid branches + upcoming expiries */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
        <div className="mb-3 flex items-center gap-2">
          <Store className="h-5 w-5 text-green-500" />
          <h2 className="font-bold text-slate-900 dark:text-white">Paid Branches ({paidBranches.length})</h2>
        </div>
        {paidBranches.length === 0 ? (
          <p className="py-4 text-center text-sm text-slate-500">No paid branches yet.</p>
        ) : (
          <div className="space-y-2">
            {paidBranches.map((b) => {
              const lapsed = b.billing_status === 'lapsed'
              return (
                <div key={b.id} className="flex items-center gap-3 rounded-xl border border-slate-100 px-4 py-2.5 dark:border-white/5">
                  <CalendarClock className={`h-4 w-4 flex-shrink-0 ${lapsed ? 'text-red-500' : 'text-slate-400'}`} />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {b.tenants?.name} — {b.name}
                  </span>
                  <span className={`text-xs ${lapsed ? 'font-bold text-red-500' : 'text-slate-500'}`}>
                    {lapsed ? 'Suspended' : `paid until ${b.billing_paid_until ? new Date(b.billing_paid_until).toLocaleDateString('en-GB') : '—'}`}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* History */}
      {requests.filter((r) => r.status !== 'pending').length > 0 && (
        <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
          <div className="mb-3 flex items-center gap-2">
            <Clock className="h-4 w-4 text-slate-400" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Request History</h2>
          </div>
          <div className="space-y-1.5">
            {requests.filter((r) => r.status !== 'pending').slice(0, 20).map((r) => (
              <div key={r.id} className="flex items-center gap-3 text-xs text-slate-500">
                <span className={`rounded-full px-2 py-0.5 font-bold ${
                  r.status === 'approved' || r.status === 'paid'
                    ? 'bg-green-500/15 text-green-500'
                    : 'bg-red-500/15 text-red-500'
                }`}>{r.status}</span>
                <span className="min-w-0 flex-1 truncate">
                  {r.tenants?.name} · {r.kind === 'renewal' ? 'renewal' : 'setup'} · {r.name || r.branches?.name} · {fmtUsd(r.amount)}
                </span>
                <span>{new Date(r.created_at).toLocaleDateString('en-GB')}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
