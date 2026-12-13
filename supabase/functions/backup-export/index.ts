// Tenant data export for the Backups & Recovery add-on.
//
//   POST { action: 'export', tenant_id }  platform staff JWT, or the
//                                       tenant's own vendor — dumps the
//                                       tenant's rows to a JSON file in
//                                       the private tenant-backups bucket
//                                       and records a backup_snapshots row.
//   POST { action: 'scheduled' }          service-role / cron — exports
//                                       every tenant whose
//                                       backup_expires_at > now().
//
// Storage quota is enforced against the paid tier: when a tenant's
// snapshots exceed backup_tier_gb the oldest scheduled snapshots are
// pruned (manual ones are kept, the owner deletes them themselves).
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const BUCKET = 'tenant-backups'
// Tables a tenant restore would need, exported as { table: rows[] }.
// Ordered so the file's table list is deterministic.
const EXPORT_TABLES = [
  'products', 'categories', 'customers', 'suppliers',
  'orders', 'order_items', 'transactions', 'invoices',
  'branches', 'users', 'staff_shifts', 'expenses',
  'stock_movements', 'documents',
] as const

async function exportTenant(admin: ReturnType<typeof createClient>, tenantId: string, kind: string, tierGb: number | null) {
  const dump: Record<string, unknown[]> = {}
  let totalRows = 0
  for (const table of EXPORT_TABLES) {
    const { data } = await admin.from(table).select('*').eq('tenant_id', tenantId).limit(50000)
    dump[table] = data || []
    totalRows += dump[table].length
  }

  const payload = JSON.stringify({ tenant_id: tenantId, exported_at: new Date().toISOString(), kind, tables: EXPORT_TABLES, data: dump })
  const path = `${tenantId}/${Date.now()}-${kind}.json`
  const bytes = new TextEncoder().encode(payload)

  const { error: upErr } = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: 'application/json', upsert: false })
  if (upErr) throw new Error(`Upload failed: ${upErr.message}`)

  await admin.from('backup_snapshots').insert({
    tenant_id: tenantId, kind, storage_path: path,
    size_bytes: bytes.length, tables: EXPORT_TABLES.length, rows: totalRows,
  })

  // Quota enforcement: prune oldest SCHEDULED snapshots past the paid tier.
  if (tierGb) {
    const cap = tierGb * 1073741824
    const { data: snaps } = await admin
      .from('backup_snapshots').select('id, storage_path, size_bytes, created_at')
      .eq('tenant_id', tenantId).eq('kind', 'scheduled').order('created_at', { ascending: true })
    let total = (snaps || []).reduce((s, r) => s + Number(r.size_bytes || 0), 0)
    const toDelete: string[] = []
    const ids: string[] = []
    for (const s of snaps || []) {
      if (total <= cap) break
      toDelete.push(s.storage_path)
      ids.push(s.id)
      total -= Number(s.size_bytes || 0)
    }
    if (ids.length) {
      await admin.storage.from(BUCKET).remove(toDelete)
      await admin.from('backup_snapshots').delete().in('id', ids)
    }
  }

  return { path, bytes: bytes.length, rows: totalRows }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const body = await req.json().catch(() => ({}))

    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '')
    const { data: { user: caller } } = await admin.auth.getUser(jwt)
    const isService = jwt === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

    if (body.action === 'scheduled') {
      if (!isService) return json({ error: 'Service role only' }, 401)
      const { data: tenants } = await admin
        .from('tenants')
        .select('id, backup_tier_gb')
        .gt('backup_expires_at', new Date().toISOString())
        .eq('status', 'active')
      const results: Array<{ tenant_id: string; ok: boolean; error?: string }> = []
      for (const t of tenants || []) {
        try {
          await exportTenant(admin, t.id, 'scheduled', t.backup_tier_gb)
          results.push({ tenant_id: t.id, ok: true })
        } catch (e) {
          results.push({ tenant_id: t.id, ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      }
      return json({ exported: results.filter((r) => r.ok).length, results })
    }

    if (body.action === 'export') {
      if (!caller) return json({ error: 'Not authenticated' }, 401)
      const tenantId = String(body.tenant_id || '')
      if (!tenantId) return json({ error: 'tenant_id required' }, 400)

      // Caller must be platform staff OR the tenant's own vendor.
      const [{ data: appUser }, { data: userRow }] = await Promise.all([
        admin.from('app_users').select('role, is_active').eq('id', caller.id).maybeSingle(),
        admin.from('users').select('tenant_id, role').eq('id', caller.id).maybeSingle(),
      ])
      const isStaff = appUser?.is_active && ['super_admin', 'admin'].includes(appUser.role)
      const isOwner = userRow?.tenant_id === tenantId && userRow?.role === 'vendor'
      if (!isStaff && !isOwner) return json({ error: 'Not authorized' }, 403)

      const { data: tenant } = await admin.from('tenants').select('backup_expires_at, backup_tier_gb').eq('id', tenantId).single()
      if (!tenant?.backup_expires_at || new Date(tenant.backup_expires_at) < new Date()) {
        return json({ error: 'Backups & Recovery add-on is not active for this tenant' }, 402)
      }
      const out = await exportTenant(admin, tenantId, 'manual', tenant.backup_tier_gb)
      return json({ ok: true, ...out })
    }

    if (body.action === 'download_url') {
      if (!caller) return json({ error: 'Not authenticated' }, 401)
      const tenantId = String(body.tenant_id || '')
      const path = String(body.path || '')
      // Path is namespaced <tenant_id>/...; refuse anything outside it.
      if (!tenantId || !path.startsWith(`${tenantId}/`)) {
        return json({ error: 'Invalid path' }, 400)
      }
      const [{ data: appUser }, { data: userRow }] = await Promise.all([
        admin.from('app_users').select('role, is_active').eq('id', caller.id).maybeSingle(),
        admin.from('users').select('tenant_id, role').eq('id', caller.id).maybeSingle(),
      ])
      const isStaff = appUser?.is_active && ['super_admin', 'admin'].includes(appUser.role)
      const isTenantUser = userRow?.tenant_id === tenantId
      if (!isStaff && !isTenantUser) return json({ error: 'Not authorized' }, 403)

      const { data: signed } = await admin.storage.from(BUCKET).createSignedUrl(path, 300)
      if (!signed?.signedUrl) return json({ error: 'File unavailable' }, 404)
      return json({ url: signed.signedUrl })
    }

    return json({ error: 'Unknown action' }, 400)
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
