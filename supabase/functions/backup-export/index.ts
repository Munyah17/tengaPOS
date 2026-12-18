// Tenant data export + restore for the Backups & Recovery add-on.
//
//   POST { action: 'export', tenant_id }   platform staff JWT, or the
//                                        tenant's own vendor — dumps the
//                                        tenant's rows to a JSON file in
//                                        the private tenant-backups bucket
//                                        and records a backup_snapshots row.
//   POST { action: 'restore', tenant_id,   same callers — REPLACES the
//          path, confirm: 'RESTORE' }      tenant's live data with the
//                                        snapshot's contents. A fresh
//                                        'pre_restore' safety snapshot is
//                                        taken first so a mistaken
//                                        restore is itself reversible.
//   POST { action: 'download_url',         platform staff or any user of
//          tenant_id, path }              that tenant — 5-min signed URL.
//   POST { action: 'scheduled' }           service-role / cron — exports
//                                        every tenant whose
//                                        backup_expires_at > now().
//
// Storage quota is enforced against the paid tier: when a tenant's
// snapshots exceed backup_tier_gb the oldest scheduled snapshots are
// pruned (manual + pre_restore ones are kept, the owner deletes them
// themselves).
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
const CHUNK = 400 // rows per insert / ids per .in() call

// Tables a tenant restore would need, exported as { table: rows[] }.
// Ordered parents-before-children so a restore inserts in dependency
// order (and deletes in reverse). Business data only — platform/billing
// state (signup_checkouts, *_requests, backup_*, desktop_*, api_*,
// platform_invoices, payment_sessions) is never in a tenant restore.
const EXPORT_TABLES = [
  // org + catalogue
  'branches', 'users', 'categories', 'suppliers', 'customers',
  'products', 'product_recipes',
  // sales
  'orders', 'order_items', 'transactions', 'returns', 'voids',
  'special_orders', 'discount_authorizations', 'order_discount_reviews',
  'drawer_events', 'cash_ups', 'cash_transactions',
  // bar mode
  'bar_tabs', 'bar_tab_items', 'happy_hour_rules', 'empties_returns',
  'age_verifications',
  // stock
  'stock_takes', 'stock_take_counts', 'stock_adjustments',
  'stock_receipts', 'stock_transfers',
  'purchase_orders', 'requisitions',
  // money + expenses
  'expenses', 'petty_cash_transactions',
  // fiscal
  'receipt_configs', 'fiscal_devices', 'tenant_fiscal_configs', 'fiscal_receipts',
  // clinic mode
  'doctors', 'insurers', 'appointments', 'eye_prescriptions',
  'prescriptions', 'prescription_dispenses', 'medication_schedules',
  // workshop / manufacturing
  'vehicles', 'technicians', 'job_cards', 'job_card_counters',
  'bill_of_materials', 'production_runs', 'equipment_rentals',
  // accounting & ERP
  'fixed_assets', 'equity_entries', 'other_liabilities',
  'manual_debtor_entries', 'creditor_bills', 'creditor_payments',
  'credit_debit_notes', 'invoice_payments',
  'bank_reconciliations', 'bank_statement_lines',
  'payroll_runs', 'payroll_entries',
  // misc tenant data
  'documents', 'boq_documents', 'tasks', 'task_comments',
  'staff_invites', 'sos_alerts', 'whatsapp_receipt_sends',
  'tenant_activity_log',
] as const

// Tables without a tenant_id column — exported/restored through a parent.
// order_items.order_id -> orders.id
const VIA_PARENT: Record<string, { parent: string; column: string }> = {
  order_items: { parent: 'orders', column: 'order_id' },
}

async function fetchTenantRows(
  admin: ReturnType<typeof createClient>,
  table: string,
  tenantId: string,
  orderIds: string[] | null,
): Promise<{ rows: unknown[]; error?: string }> {
  const via = VIA_PARENT[table]
  if (via) {
    // order_items: pull through the tenant's own order ids, chunked so the
    // .in() list stays under PostgREST's URL length limit.
    const ids = orderIds || []
    const rows: unknown[] = []
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data, error } = await admin.from(table).select('*').in(via.column, ids.slice(i, i + CHUNK)).limit(50000)
      if (error) return { rows, error: error.message }
      rows.push(...(data || []))
    }
    return { rows }
  }
  const { data, error } = await admin.from(table).select('*').eq('tenant_id', tenantId).limit(50000)
  if (error) return { rows: [], error: error.message }
  return { rows: data || [] }
}

async function exportTenant(admin: ReturnType<typeof createClient>, tenantId: string, kind: string, tierGb: number | null) {
  const dump: Record<string, unknown[]> = {}
  const skipped: Record<string, string> = {}
  let totalRows = 0
  let orderIds: string[] | null = null
  for (const table of EXPORT_TABLES) {
    const { rows, error } = await fetchTenantRows(admin, table, tenantId, orderIds)
    if (error) { skipped[table] = error; continue }
    dump[table] = rows
    totalRows += rows.length
    if (table === 'orders') orderIds = rows.map((r) => (r as { id: string }).id)
  }

  const payload = JSON.stringify({
    tenant_id: tenantId, exported_at: new Date().toISOString(), kind,
    tables: Object.keys(dump), skipped, data: dump,
  })
  const path = `${tenantId}/${Date.now()}-${kind}.json`
  const bytes = new TextEncoder().encode(payload)

  const { error: upErr } = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: 'application/json', upsert: false })
  if (upErr) throw new Error(`Upload failed: ${upErr.message}`)

  await admin.from('backup_snapshots').insert({
    tenant_id: tenantId, kind, storage_path: path,
    size_bytes: bytes.length, tables: Object.keys(dump).length, rows: totalRows,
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

  return { path, bytes: bytes.length, rows: totalRows, skipped: Object.keys(skipped).length ? skipped : undefined }
}

async function restoreTenant(
  admin: ReturnType<typeof createClient>,
  tenantId: string,
  path: string,
) {
  const { data: file, error: dlErr } = await admin.storage.from(BUCKET).download(path)
  if (dlErr || !file) throw new Error(`Could not read snapshot: ${dlErr?.message || 'empty file'}`)
  let backup: { tenant_id?: string; data?: Record<string, unknown[]> }
  try {
    backup = JSON.parse(await file.text())
  } catch {
    throw new Error('Snapshot file is not valid JSON')
  }
  if (backup.tenant_id !== tenantId) throw new Error('Snapshot does not belong to this tenant')
  const data = backup.data || {}

  // Safety net first: a full export of the CURRENT state, so this restore
  // is itself undoable. Not counted against the tenant's scheduled quota
  // (kind=pre_restore is never auto-pruned).
  const { data: tenant } = await admin.from('tenants').select('backup_tier_gb').eq('id', tenantId).single()
  const safety = await exportTenant(admin, tenantId, 'pre_restore', null)

  // Phase 1 — delete current rows, children before parents (reverse order).
  const errors: Record<string, string> = {}
  const { data: currentOrders } = await admin.from('orders').select('id').eq('tenant_id', tenantId).limit(100000)
  const currentOrderIds = (currentOrders || []).map((o: { id: string }) => o.id)
  for (const table of [...EXPORT_TABLES].reverse()) {
    const via = VIA_PARENT[table]
    if (via) {
      for (let i = 0; i < currentOrderIds.length; i += CHUNK) {
        const { error } = await admin.from(table).delete().in(via.column, currentOrderIds.slice(i, i + CHUNK))
        if (error) errors[`delete:${table}`] = error.message
      }
      continue
    }
    const { error } = await admin.from(table).delete().eq('tenant_id', tenantId)
    if (error) errors[`delete:${table}`] = error.message
  }

  // Phase 2 — reinsert in dependency order. Upsert covers any row that
  // survived a failed delete (e.g. a table added later with an FK the
  // ordering didn't anticipate). Failed tables retry — a second pass
  // resolves orderings the static list got wrong.
  const inserted: Record<string, number> = {}
  let pending = EXPORT_TABLES.filter((t) => Array.isArray(data[t]) && (data[t] as unknown[]).length > 0)
  for (let pass = 0; pass < 3 && pending.length; pass++) {
    const failed: string[] = []
    for (const table of pending) {
      const rows = data[table] as Record<string, unknown>[]
      let tableFailed = false
      for (let i = 0; i < rows.length; i += CHUNK) {
        const { error } = await admin.from(table).upsert(rows.slice(i, i + CHUNK), { onConflict: 'id' })
        if (error) { errors[`insert:${table}`] = error.message; tableFailed = true; break }
      }
      if (tableFailed) failed.push(table)
      else inserted[table] = (inserted[table] || 0) + rows.length
    }
    pending = failed
    if (!failed.length) break
    // If a pass made zero progress, further passes won't help.
    if (failed.length === pending.length && pass > 0) break
  }

  return {
    restored: inserted,
    errors: Object.keys(errors).length ? errors : undefined,
    safety_snapshot: safety.path,
  }
}

async function callerScope(admin: ReturnType<typeof createClient>, callerId: string, tenantId: string) {
  const [{ data: appUser }, { data: userRow }] = await Promise.all([
    admin.from('app_users').select('role, is_active').eq('id', callerId).maybeSingle(),
    admin.from('users').select('tenant_id, role').eq('id', callerId).maybeSingle(),
  ])
  const isStaff = !!(appUser?.is_active && ['super_admin', 'admin'].includes(appUser.role))
  const isOwner = userRow?.tenant_id === tenantId && userRow?.role === 'vendor'
  const isTenantUser = userRow?.tenant_id === tenantId
  return { isStaff, isOwner, isTenantUser }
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

      const { isStaff, isOwner } = await callerScope(admin, caller.id, tenantId)
      if (!isStaff && !isOwner) return json({ error: 'Not authorized' }, 403)

      const { data: tenant } = await admin.from('tenants').select('backup_expires_at, backup_tier_gb').eq('id', tenantId).single()
      if (!tenant?.backup_expires_at || new Date(tenant.backup_expires_at) < new Date()) {
        return json({ error: 'Backups & Recovery add-on is not active for this tenant' }, 402)
      }
      const out = await exportTenant(admin, tenantId, 'manual', tenant.backup_tier_gb)
      return json({ ok: true, ...out })
    }

    if (body.action === 'restore') {
      if (!caller) return json({ error: 'Not authenticated' }, 401)
      const tenantId = String(body.tenant_id || '')
      const path = String(body.path || '')
      if (!tenantId || !path.startsWith(`${tenantId}/`)) return json({ error: 'Invalid path' }, 400)
      if (body.confirm !== 'RESTORE') return json({ error: 'Pass confirm: "RESTORE" to proceed' }, 400)

      const { isStaff, isOwner } = await callerScope(admin, caller.id, tenantId)
      if (!isStaff && !isOwner) return json({ error: 'Not authorized' }, 403)

      const { data: tenant } = await admin.from('tenants').select('backup_expires_at').eq('id', tenantId).single()
      if (!tenant?.backup_expires_at || new Date(tenant.backup_expires_at) < new Date()) {
        return json({ error: 'Backups & Recovery add-on is not active for this tenant' }, 402)
      }
      const out = await restoreTenant(admin, tenantId, path)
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
      const { isStaff, isTenantUser } = await callerScope(admin, caller.id, tenantId)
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
