// Tenant (vendor) staff creation, a Vendor/Shop Manager adds staff directly,
// with a password, no invitation link. Mirrors create-staff for the platform
// side, but scoped to the caller's own tenant and tenant-level roles only.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const TENANT_ROLES = ['shop_manager', 'supervisor', 'cashier', 'shop_assistant']

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '')
    const { data: { user: caller }, error: authErr } = await admin.auth.getUser(jwt)
    if (authErr || !caller) return json({ error: 'Not authenticated' }, 401)

    const { data: callerRow } = await admin
      .from('users')
      .select('tenant_id, role, is_active')
      .eq('id', caller.id)
      .maybeSingle()
    if (!callerRow?.is_active || !['vendor', 'shop_manager'].includes(callerRow.role)) {
      return json({ error: 'Only the business owner or a shop manager can add staff' }, 403)
    }

    const { data: tenantRow } = await admin
      .from('tenants')
      .select('features')
      .eq('id', callerRow.tenant_id)
      .maybeSingle()
    const features = tenantRow?.features || {}

    const { name, email, password, role, branch_id, username } = await req.json()
    if (!name || !email || !password || !role) {
      return json({ error: 'Missing required fields: name, email, password, role' }, 400)
    }
    const cleanUsername = username ? String(username).trim().toLowerCase() : null
    if (cleanUsername && !/^[a-z0-9._-]{3,30}$/.test(cleanUsername)) {
      return json({ error: 'Username must be 3-30 characters: letters, numbers, dots, underscores, or hyphens only' }, 400)
    }
    // Every tenant has exactly one Vendor (the business owner), that
    // account is created once, at signup. Staff can only ever be added as
    // one of the roles below.
    if (!TENANT_ROLES.includes(role)) {
      return json({ error: `Role must be one of ${TENANT_ROLES.join(', ')}` }, 400)
    }
    if (String(password).length < 8) {
      return json({ error: 'Password must be at least 8 characters' }, 400)
    }

    // Vendor-only branch grants (see 1787100000): a shop_manager may add
    // staff, but only into branches THEY are assigned to, their own access
    // was granted by the Vendor, and they can't widen it for new hires.
    if (callerRow.role === 'shop_manager') {
      const { data: callerUser } = await admin
        .from('users')
        .select('branch_id')
        .eq('id', caller.id)
        .maybeSingle()
      const { data: callerGrants } = await admin
        .from('user_branches')
        .select('branch_id')
        .eq('user_id', caller.id)
      const allowedBranchIds = new Set(
        [callerUser?.branch_id, ...(callerGrants || []).map((g) => g.branch_id)]
          .filter(Boolean)
      )
      if (!allowedBranchIds.size) {
        return json({ error: 'Your account has no branch assigned, ask the business owner to assign you one first' }, 403)
      }
      if (branch_id && !allowedBranchIds.has(branch_id)) {
        return json({ error: 'You can only add staff to branches you are assigned to' }, 403)
      }
    }

    if (features.max_users_per_branch != null) {
      if (!branch_id) return json({ error: 'Select a branch for this staff member' }, 400)
      const { data: branchRow } = await admin
        .from('branches')
        .select('id')
        .eq('id', branch_id)
        .eq('tenant_id', callerRow.tenant_id)
        .maybeSingle()
      if (!branchRow) return json({ error: 'Branch not found' }, 400)
      const { count } = await admin
        .from('users')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', callerRow.tenant_id)
        .eq('branch_id', branch_id)
        // Soft-deleted staff (tenant-delete-staff sets deleted_at) must not
        // hold a seat — the count used to include them, so deleting a member
        // never freed capacity. Suspended-but-not-deleted members still
        // count: suspension is reversible, it's not a seat release.
        .is('deleted_at', null)
      if ((count || 0) >= features.max_users_per_branch) {
        return json({ error: `Your plan allows up to ${features.max_users_per_branch} staff per branch` }, 400)
      }
    }

    let { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name, skip_tenant_setup: 'true' },
    })
    if (createErr?.message?.includes('already been registered')) {
      // Could be a genuine duplicate, or a leftover auth.users row from an
      // earlier attempt that never got its public.users row created (see
      // 1785683005_signup_trigger_self_heal.sql for the same class of bug
      // on the signup path). If nothing in public.users/app_users claims
      // this email, it's an orphan blocking a legitimately new attempt -
      // clean it up and retry once instead of permanently refusing this
      // email.
      const { data: existing } = await admin.auth.admin.listUsers()
      const orphan = existing?.users?.find((u) => u.email === email)
      if (orphan) {
        const [{ data: userRow }, { data: appUserRow }] = await Promise.all([
          admin.from('users').select('id').eq('id', orphan.id).maybeSingle(),
          admin.from('app_users').select('id').eq('id', orphan.id).maybeSingle(),
        ])
        if (!userRow && !appUserRow) {
          await admin.auth.admin.deleteUser(orphan.id)
          const retry = await admin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: { name, skip_tenant_setup: 'true' },
          })
          created = retry.data
          createErr = retry.error
        }
      }
    }
    if (createErr) return json({ error: createErr.message }, 400)

    const { error: insertErr } = await admin.from('users').insert({
      id: created.user.id,
      tenant_id: callerRow.tenant_id,
      name,
      email,
      role,
      branch_id: role === 'vendor' ? null : (branch_id || null),
      username: cleanUsername,
      is_active: true,
    })
    if (insertErr) {
      await admin.auth.admin.deleteUser(created.user.id)
      // Only show username-specific error if it's actually the username constraint
      const msg = insertErr.message?.includes('users_tenant_username_key')
        ? 'That username is already taken in your business, try another'
        : insertErr.message || 'Failed to create staff member'
      return json({ error: msg }, 400)
    }

    return json({ ok: true, id: created.user.id })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
