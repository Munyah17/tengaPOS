// Stripe webhook, confirms hosted-checkout payments and activates plans.
// Verifies the Stripe-Signature header (HMAC-SHA256) before trusting anything.
// Deploy with --no-verify-jwt (Stripe cannot send a Supabase JWT).
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Fallback copy of the plan feature matrix (canonical: src/lib/planCatalog.js
// DEFAULT_FEATURES; source of truth at runtime: platform_settings
// 'plan_features', edited on the Super Admin Pricing Tiers page). Only used
// when the settings row is unreachable.
const DEFAULT_PLAN_FEATURES: Record<string, Record<string, unknown>> = {
  byod_monthly: {
    pos: true, inventory: true, transactions: true,
    reports: 'basic', staff: false, tasks: true,
    kitchen: false, orders: false, dining_board: false,
    drive_through: false, fiscalisation: false,
    branches: 1, max_users: 3, api_access: false,
  },
  standard_plan: {
    pos: true, inventory: true, transactions: true,
    reports: 'basic', staff: true, tasks: true,
    kitchen: true, orders: true, dining_board: false,
    drive_through: false, fiscalisation: false,
    branches: 3, max_users_per_branch: 2, api_access: false,
  },
  pro_package: {
    pos: true, inventory: true, transactions: true,
    reports: 'advanced', staff: true, tasks: true,
    kitchen: true, orders: true, dining_board: true,
    drive_through: true, fiscalisation: false,
    branches: 5, max_users_per_branch: 4, api_access: false,
  },
  business: {
    pos: true, inventory: true, transactions: true,
    reports: 'advanced', staff: true, tasks: true,
    kitchen: true, orders: true, dining_board: true,
    drive_through: true, fiscalisation: false,
    branches: 10, max_users: 25, api_access: true,
  },
  enterprise: {
    pos: true, inventory: true, transactions: true,
    reports: 'advanced', staff: true, tasks: true,
    kitchen: true, orders: true, dining_board: true,
    drive_through: true, fiscalisation: false,
    branches: -1, max_users: -1, api_access: true,
    custom_integrations: true,
  },
}

// Bake the plan's feature matrix on FIRST activation only. Self-signup
// tenants are provisioned with empty features (the signup trigger writes
// none), so nothing enforced their plan's staff/branch caps. The matrix
// comes from platform_settings (Super Admin-edited) with the hardcoded
// fallback above. Renewals skip this: a matrix already present means the
// tenant activated before or the Super Admin hand-tuned their features --
// neither is ours to clobber. Keys already in features (paid add-on flags
// like accounting_erp/ai_insights/backups) win the merge.
// deno-lint-ignore no-explicit-any
async function bakePlanFeaturesOnFirstActivation(admin: any, tenantId: string, planType: string) {
  const { data: tFeat } = await admin.from('tenants').select('features').eq('id', tenantId).maybeSingle()
  const cur = (tFeat?.features || {}) as Record<string, unknown>
  if (cur.pos !== undefined || cur.branches !== undefined) return {}
  const { data: pfRow } = await admin.from('platform_settings').select('value').eq('key', 'plan_features').maybeSingle()
  // byod_yearly is a billing variant of byod_monthly -- same feature matrix.
  const matrixKey = planType === 'byod_yearly' ? 'byod_monthly' : planType
  const configured = pfRow?.value?.[matrixKey] || null
  const matrix = { ...(DEFAULT_PLAN_FEATURES[matrixKey] || {}), ...(configured || {}) }
  return { features: { ...matrix, ...cur } }
}

const PLAN_MONTHS: Record<string, number> = {
  byod_monthly: 1,
  standard_plan: 6,
  pro_package: 6,
}

async function verifyStripeSignature(payload: string, sigHeader: string, secret: string): Promise<boolean> {
  const parts = Object.fromEntries(
    sigHeader.split(',').map((kv) => kv.split('=') as [string, string]),
  )
  const timestamp = parts['t']
  const expected = parts['v1']
  if (!timestamp || !expected) return false

  // Reject events older than 5 minutes (replay protection)
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`))
  const computed = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('')
  return computed === expected
}

serve(async (req) => {
  try {
    const secret = Deno.env.get('STRIPE_WEBHOOK_SECRET')
    if (!secret) return new Response('Webhook secret not configured', { status: 503 })

    const payload = await req.text()
    const sigHeader = req.headers.get('Stripe-Signature') || ''
    if (!(await verifyStripeSignature(payload, sigHeader, secret))) {
      return new Response('Invalid signature', { status: 400 })
    }

    const event = JSON.parse(payload)

    // A checkout session that expires = they clicked pay, never finished.
    // Ops gets a heads-up with the owner's contact details (outbox drains
    // through send-tenant-email).
    if (event.type === 'checkout.session.expired') {
      try {
        const session = event.data.object
        const tenantId = session.metadata?.tenant_id
        if (tenantId) {
          const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
          await admin.from('email_outbox').insert({
            tenant_id: tenantId,
            template: 'checkout_failed_admin',
            extra: {
              what: session.metadata?.kind || session.metadata?.plan_type || 'checkout',
              amount: (session.amount_total ?? 0) / 100 || undefined,
              reason: 'Stripe checkout session expired',
            },
          })
        }
      } catch { /* non-fatal */ }
      return new Response(JSON.stringify({ received: true }), { status: 200 })
    }

    if (event.type !== 'checkout.session.completed') {
      return new Response(JSON.stringify({ received: true }), { status: 200 })
    }

    const session = event.data.object
    const tenantId = session.metadata?.tenant_id
    const planType = session.metadata?.plan_type
    const reference = session.metadata?.reference
    const kind = session.metadata?.kind || 'plan'
    const metaMonths = Number(session.metadata?.months) || null
    if (!tenantId || !planType) return new Response('Missing metadata', { status: 400 })

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const now = new Date()

    if (kind === 'desktop_license') {
      const purchaseId = session.metadata?.purchase_id
      if (!purchaseId) return new Response('Missing purchase_id', { status: 400 })
      // Idempotent: retried webhook deliveries are no-ops, only a pending
      // purchase flips here.
      const { data: purchase } = await admin
        .from('desktop_license_purchases')
        .update({ status: 'paid', paid_at: now.toISOString() })
        .eq('id', purchaseId)
        .eq('status', 'pending')
        .select('id, tenant_id, amount')
        .maybeSingle()
      if (purchase) {
        await admin.from('audit_logs').insert({
          action: 'desktop_license_paid',
          actor_email: 'stripe-webhook',
          target_type: 'desktop_license_purchase',
          target_id: purchase.id,
          details: { provider: 'stripe', reference, tenant_id: purchase.tenant_id, amount: purchase.amount },
        })
      }
      return new Response(JSON.stringify({ received: true, purchase_id: purchaseId }), { status: 200 })
    }

    if (kind === 'platform_invoice') {
      const invoiceId = session.metadata?.platform_invoice_id
      if (!invoiceId) return new Response('Missing platform_invoice_id', { status: 400 })

      // Idempotency: Stripe retries webhook delivery on timeout. Only
      // proceed (and only insert one ledger row) if this UPDATE actually
      // flipped a row from a payable status -- a retried delivery for an
      // already-paid invoice is a no-op here, not a double payment.
      const { data: updated } = await admin
        .from('platform_invoices')
        .update({ status: 'paid', paid_at: now.toISOString(), updated_at: now.toISOString() })
        .eq('id', invoiceId)
        .in('status', ['sent', 'overdue'])
        .select('id, tenant_id, amount, currency')
        .maybeSingle()

      if (updated) {
        await admin.from('subscription_payments').insert({
          tenant_id: updated.tenant_id,
          platform_invoice_id: updated.id,
          provider: 'stripe',
          provider_ref: session.payment_intent || session.id,
          plan_type: 'platform_invoice',
          amount: updated.amount,
          currency: updated.currency,
        })
        await admin.from('audit_logs').insert({
          action: 'platform_invoice_paid',
          actor_email: 'stripe-webhook',
          target_type: 'platform_invoice',
          target_id: updated.id,
          details: { provider: 'stripe', reference },
        })
      }

      return new Response(JSON.stringify({ received: true }), { status: 200 })
    }

    // Idempotency for plan/add-on checkouts: Stripe retries webhook
    // delivery, and this branch previously re-applied activation AND
    // re-inserted the subscription_payments row on every retry (duplicate
    // ledger rows, and each retry pushed renewal further out). If the
    // checkout is already 'paid', this delivery is a replay, stop here.
    const { data: existingCheckout } = await admin
      .from('signup_checkouts')
      .select('status, branch_request_id, cloud_access_request_id, developer_wallet_topup_id, backup_request_id')
      .eq('reference', reference)
      .maybeSingle()
    if (existingCheckout?.status === 'paid') {
      return new Response(JSON.stringify({ received: true }), { status: 200 })
    }

    const months = metaMonths || PLAN_MONTHS[planType] || 6
    const renewal = new Date(now)
    renewal.setMonth(renewal.getMonth() + months)

    if (kind === 'fiscalisation') {
      // Unlock the ZIMRA Fiscalisation add-on for the paid period
      const { data: t } = await admin.from('tenants').select('features').eq('id', tenantId).maybeSingle()
      await admin.from('tenants').update({
        features: { ...(t?.features || {}), fiscalisation: true },
        fiscal_expires_at: renewal.toISOString(),
      }).eq('id', tenantId)
    } else if (kind === 'accounting_erp') {
      // Unlock the Accounting & ERP bundle for the paid period. Monthly
      // subscribers are pinned to the 1st of the next calendar month
      // (rather than "now + 1 month" rolling) so the 5-day-after-expiry
      // auto-lock (lock_expired_accounting_erp, runs hourly via pg_cron)
      // lines up with "locked 5 days into an unpaid calendar month."
      // Quarterly/halfyear/yearly keep the rolling-N-months expiry.
      const erpExpiry = planType === 'erp_monthly'
        ? new Date(now.getFullYear(), now.getMonth() + 1, 1)
        : renewal
      const { data: t } = await admin.from('tenants').select('features').eq('id', tenantId).maybeSingle()
      await admin.from('tenants').update({
        features: { ...(t?.features || {}), accounting_erp: true },
        accounting_erp_expires_at: erpExpiry.toISOString(),
      }).eq('id', tenantId)
    } else if (kind === 'ai_insights') {
      // Unlock AI Insights for the paid period
      const { data: t } = await admin.from('tenants').select('features').eq('id', tenantId).maybeSingle()
      await admin.from('tenants').update({
        features: { ...(t?.features || {}), ai_insights: true },
        ai_insights_expires_at: renewal.toISOString(),
      }).eq('id', tenantId)
    } else if (kind === 'whatsapp_receipts') {
      // Unlock WhatsApp Receipts for the paid period + set the tier
      // (monthly quota lives in platform_settings.whatsapp_receipts_
      // pricing, read at send time). Legacy wa_monthly/wa_yearly
      // plan types grandfather onto 'starter'.
      const planType = String(session.metadata?.plan_type || existingCheckout?.plan_type || '')
      const tierMatch = planType.match(/^wa_(starter|growth|business)_/)
      const { data: t } = await admin.from('tenants').select('features').eq('id', tenantId).maybeSingle()
      await admin.from('tenants').update({
        features: { ...(t?.features || {}), whatsapp_receipts: true },
        whatsapp_receipts_expires_at: renewal.toISOString(),
        whatsapp_receipts_tier: tierMatch ? tierMatch[1] : 'starter',
      }).eq('id', tenantId)
    } else if (kind === 'whatsapp_topup') {
      // Prepaid receipt credits -- never expire, spent only after the
      // month's included quota runs out. Pack size from
      // platform_settings, never client metadata.
      const planType = String(session.metadata?.plan_type || existingCheckout?.plan_type || '')
      const { data: wp } = await admin.from('platform_settings').select('value').eq('key', 'whatsapp_receipts_pricing').maybeSingle()
      const pack = (wp?.value as { topups?: Record<string, { credits?: number }> } | null)?.topups?.[planType]
      const credits = pack?.credits ?? 0
      if (credits > 0) {
        const { data: t } = await admin.from('tenants').select('whatsapp_receipts_credits').eq('id', tenantId).maybeSingle()
        await admin.from('tenants').update({
          whatsapp_receipts_credits: (t?.whatsapp_receipts_credits || 0) + credits,
        }).eq('id', tenantId)
      }
    } else if (kind === 'hosting') {
      // Extends hosting_expires_at -- App.jsx gates access for a Standard/
      // Pro tenant whose hosting has lapsed (new-signup tenants only, see
      // 1786090000_hosting_fee.sql).
      await admin.from('tenants').update({ hosting_expires_at: renewal.toISOString() }).eq('id', tenantId)
    } else if (kind === 'branch' || kind === 'branch_renewal') {
      // Paid additional branch. The request row carries the branch
      // details + months; amount/period are never trusted from metadata.
      const reqId = session.metadata?.branch_request_id || existingCheckout?.branch_request_id
      const { data: reqRow } = reqId
        ? await admin.from('branch_requests').select('*').eq('id', reqId).maybeSingle()
        : { data: null }
      if (!reqRow || reqRow.tenant_id !== tenantId) {
        return new Response('Branch request not found', { status: 400 })
      }
      const reqMonths = (reqRow.months as number) || 1

      if (kind === 'branch') {
        // Mark paid first, the billing trigger on branches requires a
        // consumable paid request at INSERT time and links them itself.
        const paidUntil = new Date(now)
        paidUntil.setMonth(paidUntil.getMonth() + reqMonths)
        await admin.from('branch_requests')
          .update({ status: 'paid', paid_until: paidUntil.toISOString() })
          .eq('id', reqRow.id)
          .eq('status', 'pending')
        const { error: insErr } = await admin.from('branches').insert({
          tenant_id: tenantId,
          name: reqRow.name,
          address: reqRow.address,
          phone: reqRow.phone,
          is_main: false,
          is_active: true,
        })
        if (insErr) return new Response(`Branch insert failed: ${insErr.message}`, { status: 500 })
      } else {
        // Renewal: extend coverage from the later of now / current expiry,
        // and reactivate a lapsed (suspended) branch.
        const { data: brRow } = await admin
          .from('branches').select('billing_paid_until').eq('id', reqRow.branch_id).maybeSingle()
        const base = brRow?.billing_paid_until && new Date(brRow.billing_paid_until) > now
          ? new Date(brRow.billing_paid_until)
          : now
        const until = new Date(base)
        until.setMonth(until.getMonth() + reqMonths)
        await admin.from('branches').update({
          billing_status: 'active',
          is_active: true,
          billing_paid_until: until.toISOString(),
          updated_at: now.toISOString(),
        }).eq('id', reqRow.branch_id).eq('tenant_id', tenantId)
        await admin.from('branch_requests')
          .update({ status: 'paid', paid_until: until.toISOString() })
          .eq('id', reqRow.id)
          .eq('status', 'pending')
      }
    } else if (kind === 'cloud_access') {
      // Cloud Access subscription: the request row carries branch_id +
      // months; amount/period are never trusted from metadata.
      const reqId = session.metadata?.cloud_access_request_id || existingCheckout?.cloud_access_request_id
      const { data: reqRow } = reqId
        ? await admin.from('cloud_access_requests').select('*').eq('id', reqId).maybeSingle()
        : { data: null }
      if (!reqRow || reqRow.tenant_id !== tenantId) {
        return new Response('Cloud Access request not found', { status: 400 })
      }
      const reqMonths = (reqRow.months as number) || 1
      const { data: brRow } = await admin
        .from('branches').select('cloud_access_paid_until').eq('id', reqRow.branch_id).maybeSingle()
      const base = brRow?.cloud_access_paid_until && new Date(brRow.cloud_access_paid_until) > now
        ? new Date(brRow.cloud_access_paid_until)
        : now
      const until = new Date(base)
      until.setMonth(until.getMonth() + reqMonths)
      await admin.from('branches').update({
        cloud_access_enabled: true,
        cloud_access_paid_until: until.toISOString(),
      }).eq('id', reqRow.branch_id).eq('tenant_id', tenantId)
      await admin.from('cloud_access_requests')
        .update({ status: 'paid', paid_until: until.toISOString() })
        .eq('id', reqRow.id)
        .eq('status', 'pending')
    } else if (kind === 'api_wallet_topup') {
      // Developer wallet top-up: crediting is atomic + idempotent in
      // credit_developer_wallet (only flips a 'pending' topup).
      const topupId = session.metadata?.wallet_topup_id || existingCheckout?.developer_wallet_topup_id
      if (!topupId) return new Response('Wallet top-up not found', { status: 400 })
      await admin.rpc('credit_developer_wallet', { p_topup_id: topupId })
    } else if (kind === 'backup') {
      // Backups & Recovery: request row carries tier_gb + months.
      const reqId = session.metadata?.backup_request_id || existingCheckout?.backup_request_id
      const { data: reqRow } = reqId
        ? await admin.from('backup_requests').select('*').eq('id', reqId).maybeSingle()
        : { data: null }
      if (!reqRow || reqRow.tenant_id !== tenantId) {
        return new Response('Backup request not found', { status: 400 })
      }
      const reqMonths = (reqRow.months as number) || 1
      const { data: tRow } = await admin
        .from('tenants').select('backup_expires_at, features').eq('id', tenantId).maybeSingle()
      const base = tRow?.backup_expires_at && new Date(tRow.backup_expires_at) > now
        ? new Date(tRow.backup_expires_at)
        : now
      const until = new Date(base)
      until.setMonth(until.getMonth() + reqMonths)
      await admin.from('tenants').update({
        backup_tier_gb: reqRow.tier_gb,
        backup_expires_at: until.toISOString(),
        features: { ...(tRow?.features || {}), backups: true },
      }).eq('id', tenantId)
      await admin.from('backup_requests')
        .update({ status: 'paid', paid_until: until.toISOString() })
        .eq('id', reqRow.id)
        .eq('status', 'pending')
    } else {
      // Activate the tenant on the paid plan (clears any trial lock).
      // Every plan now carries a separate hosting fee (BYOD included, not
      // just Standard/Pro hardware) -- setting hosting_expires_at to right
      // now (already "due") rather than leaving it null is what actually
      // marks this tenant as subject to it at all, since null is otherwise
      // indistinguishable from an existing pre-hosting-fee tenant who's
      // rightfully exempt forever.
      const isHostingSubjectPlan = ['standard_plan', 'pro_package', 'byod_monthly', 'byod_yearly'].includes(planType)
      const featuresBake = await bakePlanFeaturesOnFirstActivation(admin, tenantId, planType)
      await admin.from('tenants').update({
        status: 'active',
        plan_type: planType,
        plan_start_date: now.toISOString(),
        next_renewal_date: renewal.toISOString(),
        approved_at: now.toISOString(),
        ...featuresBake,
        ...(isHostingSubjectPlan ? { hosting_expires_at: now.toISOString() } : {}),
      }).eq('id', tenantId)
    }

    // Mark checkout + record the payment. The UPDATE is conditioned on
    // the row NOT already being 'paid', so between two racing webhook
    // deliveries only the one that actually flips the row writes the
    // ledger entry + audit log, a losing delivery's `checkout` is null.
    const { data: checkout } = await admin
      .from('signup_checkouts')
      .update({ status: 'paid', updated_at: now.toISOString() })
      .eq('reference', reference)
      .neq('status', 'paid')
      .select('id, amount')
      .maybeSingle()

    if (checkout) {
      await admin.from('subscription_payments').insert({
        tenant_id: tenantId,
        checkout_id: checkout.id,
        provider: 'stripe',
        provider_ref: session.payment_intent || session.id,
        plan_type: planType,
        amount: (session.amount_total ?? 0) / 100 || checkout?.amount || 0,
        currency: (session.currency || 'usd').toUpperCase(),
      })

      await admin.from('audit_logs').insert({
        action: 'subscription_paid',
        actor_email: 'stripe-webhook',
        target_type: 'tenant',
        target_id: tenantId,
        details: { plan_type: planType, reference, provider: 'stripe' },
      })
    }

    return new Response(JSON.stringify({ received: true }), { status: 200 })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return new Response(msg, { status: 500 })
  }
})
