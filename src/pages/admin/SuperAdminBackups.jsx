import { useEffect, useState } from 'react'
import { Database, Cloud, Clock, AlertTriangle } from 'lucide-react'
import { supabase } from '@/lib/supabase'

export default function SuperAdminBackups() {
  const [tenants, setTenants] = useState([])
  const [snapshots, setSnapshots] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    Promise.all([
      supabase
        .from('tenants')
        .select('id, name, slug, plan_type, status, backup_tier_gb, backup_expires_at')
        .not('backup_expires_at', 'is', null)
        .order('backup_expires_at', { ascending: false }),
      supabase
        .from('backup_snapshots')
        .select('tenant_id, kind, size_bytes, rows, created_at')
        .order('created_at', { ascending: false })
        .limit(2000),
    ]).then(([{ data: t }, { data: s }]) => {
      setTenants(t || [])
      setSnapshots(s || [])
      setLoading(false)
    })
  }, [])

  const statsFor = (tenantId) => {
    const snaps = snapshots.filter((s) => s.tenant_id === tenantId)
    const totalBytes = snaps.reduce((sum, s) => sum + Number(s.size_bytes || 0), 0)
    return { count: snaps.length, totalBytes, last: snaps[0] || null }
  }

  const now = new Date()

  return (
    <div className="p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Backups &amp; Recovery</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Paid add-on — weekly cloud snapshots (Sundays 02:15 UTC) plus on-demand exports and restores.
          The platform database itself is backed up daily by Supabase (Dashboard → Database → Backups).
        </p>
      </div>

      {loading ? (
        <div className="flex h-40 items-center justify-center text-slate-500">Loading…</div>
      ) : tenants.length === 0 ? (
        <div className="flex h-40 flex-col items-center justify-center gap-2 text-slate-500">
          <Database className="h-8 w-8 opacity-30" />
          <span className="text-sm">No tenants have the Backups &amp; Recovery add-on yet</span>
        </div>
      ) : (
        <div className="space-y-3">
          {tenants.map((tenant) => {
            const stats = statsFor(tenant.id)
            const active = tenant.backup_expires_at && new Date(tenant.backup_expires_at) > now
            const usedGb = stats.totalBytes / 1073741824
            const tierGb = tenant.backup_tier_gb || 0
            const overQuota = tierGb > 0 && usedGb > tierGb
            return (
              <div key={tenant.id} className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
                <div className="flex flex-wrap items-center gap-3">
                  <p className="font-semibold text-slate-900 dark:text-white">{tenant.name}</p>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    active
                      ? 'bg-green-500/10 text-green-600 dark:text-green-400'
                      : 'bg-slate-500/10 text-slate-500'
                  }`}>
                    {active ? `Active until ${new Date(tenant.backup_expires_at).toLocaleDateString('en-GB')}` : `Lapsed ${new Date(tenant.backup_expires_at).toLocaleDateString('en-GB')}`}
                  </span>
                  {tierGb > 0 && (
                    <span className="flex items-center gap-1.5 rounded-full bg-blue-500/10 px-3 py-1 text-xs font-semibold text-blue-600 dark:text-blue-400">
                      <Cloud className="h-3 w-3" /> {tierGb}GB tier
                    </span>
                  )}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-4 text-xs text-slate-500">
                  <span>{stats.count} snapshot{stats.count === 1 ? '' : 's'}</span>
                  <span className={overQuota ? 'font-semibold text-amber-600' : ''}>
                    {usedGb.toFixed(2)}GB stored{tierGb > 0 ? ` of ${tierGb}GB` : ''}
                    {overQuota && <AlertTriangle className="ml-1 inline h-3 w-3" />}
                  </span>
                  {stats.last && (
                    <span className="flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      Last: {stats.last.kind} · {new Date(stats.last.created_at).toLocaleString()}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
