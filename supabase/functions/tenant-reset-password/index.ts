// Tenant (vendor) staff password reset, a Vendor/Shop Manager resets a
// staff member's sign-in password directly, generates a temporary one
// unless the caller supplies their own. Mirrors manage-user's
// reset_password action, but scoped to the caller's own tenant and
// tenant-level roles only (platform app_users are unreachable here).
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// Roles a shop_manager is allowed to reset, they must not be able to
// take over a peer manager's account (or the vendor's, guarded below)
// by resetting its password.
const MANAGER_RESETTABLE = ['supervisor', 'cashier', 'shop_assistant']

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

// Readable temporary password, unambiguous chars only, a vendor reads
// this out over the phone or writes it on a slip for the staff member.
function tempPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  const pick = (n: number) => Array.from(bytes.slice(0, n), (b) => alphabet[b % alphabet.length]).join('')
  return `${pick(4)}-${pick(4)}-${pick(4)}`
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
      return json({ error: 'Only the business owner or a shop manager can reset staff passwords' }, 403)
    }

    const { user_id, new_password } = await req.json()
    if (!user_id) return json({ error: 'Missing field: user_id' }, 400)
    if (new_password !== undefined && new_password !== null && String(new_password).length < 8) {
      return json({ error: 'Password must be at least 8 characters' }, 400)
    }

    const { data: target } = await admin
      .from('users')
      .select('id, email, name, role, is_active, tenant_id')
      .eq('id', user_id)
      .maybeSingle()
    // Same-tenant staff only, anything else looks identical to a bad
    // id so callers can't probe for accounts in other tenants.
    if (!target || target.tenant_id !== callerRow.tenant_id || !target.is_active) {
      return json({ error: 'Staff member not found' }, 404)
    }
    if (target.role === 'vendor') {
      return json({ error: 'The owner account password can only be changed by its owner' }, 403)
    }
    if (callerRow.role === 'shop_manager' && !MANAGER_RESETTABLE.includes(target.role)) {
      return json({ error: 'Shop managers can only reset supervisor, cashier and assistant accounts' }, 403)
    }

    const password = new_password ? String(new_password) : tempPassword()
    const { error: updErr } = await admin.auth.admin.updateUserById(target.id, { password })
    if (updErr) return json({ error: updErr.message }, 400)

    // Email the staff member their new credentials, best-effort through
    // the platform mailer (service-role call, mode 'direct'): the reset
    // must not depend on the tenant's mailbox actually being configured.
    if (target.email) {
      try {
        const { data: tenant } = await admin.from('tenants').select('name').eq('id', callerRow.tenant_id).maybeSingle()
        await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/send-tenant-email`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
          },
          body: JSON.stringify({
            mode: 'direct',
            to: target.email,
            subject: `Your tengaPOS password was reset ${tenant?.name || ''}`,
            body: `Your tengaPOS sign-in for ${tenant?.name || 'your business'} was reset by ${callerRow.role === 'vendor' ? 'the business owner' : 'your manager'}.\n\nEmail: ${target.email}\nNew password: ${password}\n\nPlease sign in and change this password as soon as you can (Settings > Security & Data > Password). If you didn't expect this, tell your manager right away.`,
          }),
        })
      } catch { /* non-fatal, the password still comes back to the caller */ }
    }

    return json({ ok: true, password })
  } catch (err: unknown) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500)
  }
})
