// Paynow result URL for subscription checkouts.
// Paynow POSTs urlencoded status updates here; we verify the SHA-512 hash
// with the platform integration key, then activate the tenant's plan.
// Deploy with --no-verify-jwt (Paynow cannot send a Supabase JWT).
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

async function sha512(str: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-512', new TextEncoder().encode(str))
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
}

serve(async (req) => {
  try {
    const integKey = Deno.env.get('PLATFORM_PAYNOW_KEY')
    if (!integKey) return new Response('Not configured', { status: 503 })

    const bodyText = await req.text()
    const fields = new URLSearchParams(bodyText)

    const reference = fields.get('reference') || ''
    const paynowRef = fields.get('paynowreference') || ''
    const amount = fields.get('amount') || '0'
    const status = fields.get('status') || ''
    const receivedHash = fields.get('hash') || ''

    // Verify hash: concatenate all fields except hash, in received order, + key
    let concat = ''
    for (const [k, v] of fields.entries()) {
      if (k.toLowerCase() !== 'hash') concat += v
    }
    const computed = await sha512(concat + integKey)
    if (computed !== receivedHash.toUpperCase()) {
      return new Response('Invalid hash', { status: 400 })
    }

    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // Platform invoices never create a signup_checkouts row -- their
    // reference carries a distinct PINV- prefix (see signup-checkout's
    // platform_invoice branch) so they're handled entirely separately here.
    if (reference.startsWith('PINV-')) {
      const paidNow = status.toLowerCase() === 'paid' || status.toLowerCase() === 'awaiting delivery'
      if (!paidNow) return new Response('OK', { status: 200 })

      // Idempotency: same guard as stripe-webhook -- only proceed if this
      // UPDATE actually flips a payable invoice, so a retried Paynow
      // callback can't double-insert the ledger row.
      const { data: updated } = await admin
        .from('platform_invoices')
        .update({ status: 'paid', paid_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('reference', reference)
        .in('status', ['sent', 'overdue'])
        .select('id, tenant_id, amount, currency')
        .maybeSingle()

      if (updated) {
        await admin.from('subscription_payments').insert({
          tenant_id: updated.tenant_id,
          platform_invoice_id: updated.id,
          provider: 'paynow',
          provider_ref: paynowRef,
          plan_type: 'platform_invoice',
          amount: Number(amount) || updated.amount,
          currency: updated.currency,
        })
        await admin.from('audit_logs').insert({
          action: 'platform_invoice_paid',
          actor_email: 'paynow-callback',
          target_type: 'platform_invoice',
          target_id: updated.id,
          details: { provider: 'paynow', reference },
        })
      }
      return new Response('OK', { status: 200 })
    }

    const { data: checkout } = await admin
      .from('signup_checkouts')
      .select('id, tenant_id, plan_type, amount, status, branch_request_id, cloud_access_request_id, developer_wallet_topup_id, backup_request_id')
      .eq('reference', reference)
      .maybeSingle()
    if (!checkout) return new Response('Unknown reference', { status: 404 })

    const paid = status.toLowerCase() === 'paid' || status.toLowerCase() === 'awaiting delivery'
    const cancelled = status.toLowerCase() === 'cancelled'

    if (paid && checkout.status !== 'paid') {
      const isFiscal = String(checkout.plan_type).startsWith('fiscal_')
      const isAccountingErp = String(checkout.plan_type).startsWith('erp_')
      const isAiInsights = String(checkout.plan_type).startsWith('ai_')
      const isWhatsappReceipts = String(checkout.plan_type).startsWith('wa_')
      const isHosting = String(checkout.plan_type).startsWith('hosting_')
      const isBranch = checkout.plan_type === 'branch_setup'
      const isBranchRenewal = checkout.plan_type === 'branch_renewal'
      const isCloudAccess = checkout.plan_type === 'cloud_access'
      const isApiWalletTopup = checkout.plan_type === 'api_wallet_topup'
      const isBackup = checkout.plan_type === 'backup'
      const FISCAL_MONTHS: Record<string, number> = {
        fiscal_monthly: 1, fiscal_quarterly: 3, fiscal_halfyear: 6, fiscal_yearly: 12,
      }
      const ERP_MONTHS: Record<string, number> = {
        erp_monthly: 1, erp_quarterly: 3, erp_halfyear: 6, erp_yearly: 12,
      }
      const AI_MONTHS: Record<string, number> = {
        ai_monthly: 1, ai_quarterly: 3, ai_halfyear: 6, ai_yearly: 12,
      }
      const WHATSAPP_MONTHS: Record<string, number> = {
        wa_monthly: 1, wa_yearly: 12,
        wa_starter_monthly: 1, wa_starter_yearly: 12,
        wa_growth_monthly: 1, wa_growth_yearly: 12,
        wa_business_monthly: 1, wa_business_yearly: 12,
      }
      const isWhatsappTopup = String(checkout.plan_type).startsWith('wa_topup_')
      const HOSTING_MONTHS: Record<string, number> = {
        hosting_monthly: 1, hosting_yearly: 12,
      }
      const months = isFiscal
        ? (FISCAL_MONTHS[checkout.plan_type] || 1)
        : isAccountingErp
        ? (ERP_MONTHS[checkout.plan_type] || 1)
        : isAiInsights
        ? (AI_MONTHS[checkout.plan_type] || 1)
        : isWhatsappReceipts
        ? (WHATSAPP_MONTHS[checkout.plan_type] || 1)
        : isHosting
        ? (HOSTING_MONTHS[checkout.plan_type] || 1)
        : (PLAN_MONTHS[checkout.plan_type] || 6)
      const now = new Date()
      const renewal = new Date(now)
      renewal.setMonth(renewal.getMonth() + months)

      if (isFiscal) {
        // Unlock the ZIMRA Fiscalisation add-on for the paid period
        const { data: t } = await admin.from('tenants').select('features').eq('id', checkout.tenant_id).maybeSingle()
        await admin.from('tenants').update({
          features: { ...(t?.features || {}), fiscalisation: true },
          fiscal_expires_at: renewal.toISOString(),
        }).eq('id', checkout.tenant_id)
      } else if (isAccountingErp) {
        // Unlock the Accounting & ERP bundle for the paid period. Monthly
        // subscribers are pinned to the 1st of the next calendar month
        // (rather than "now + 1 month" rolling) so the 5-day-after-expiry
        // auto-lock (lock_expired_accounting_erp, hourly pg_cron) lines up
        // with "locked 5 days into an unpaid calendar month." Quarterly/
        // halfyear/yearly keep the rolling-N-months expiry.
        const erpExpiry = checkout.plan_type === 'erp_monthly'
          ? new Date(now.getFullYear(), now.getMonth() + 1, 1)
          : renewal
        const { data: t } = await admin.from('tenants').select('features').eq('id', checkout.tenant_id).maybeSingle()
        await admin.from('tenants').update({
          features: { ...(t?.features || {}), accounting_erp: true },
          accounting_erp_expires_at: erpExpiry.toISOString(),
        }).eq('id', checkout.tenant_id)
      } else if (isAiInsights) {
        // Unlock AI Insights for the paid period
        const { data: t } = await admin.from('tenants').select('features').eq('id', checkout.tenant_id).maybeSingle()
        await admin.from('tenants').update({
          features: { ...(t?.features || {}), ai_insights: true },
          ai_insights_expires_at: renewal.toISOString(),
        }).eq('id', checkout.tenant_id)
      } else if (isWhatsappTopup) {
        // Prepaid receipt credits -- they never expire and are only
        // spent once the month's included quota runs out. Pack size is
        // looked up from platform_settings (server-side, never the
        // client-sent amount).
        const { data: wp } = await admin.from('platform_settings').select('value').eq('key', 'whatsapp_receipts_pricing').maybeSingle()
        const pack = (wp?.value as { topups?: Record<string, { credits?: number }> } | null)?.topups?.[checkout.plan_type as string]
        const credits = pack?.credits ?? 0
        if (credits > 0) {
          const { data: t } = await admin.from('tenants').select('whatsapp_receipts_credits').eq('id', checkout.tenant_id).maybeSingle()
          await admin.from('tenants').update({
            whatsapp_receipts_credits: (t?.whatsapp_receipts_credits || 0) + credits,
          }).eq('id', checkout.tenant_id)
        }
      } else if (isWhatsappReceipts) {
        // Unlock WhatsApp Receipts for the paid period + set the tier
        // (its monthly quota comes from the pricing table at send time).
        // Legacy wa_monthly/wa_yearly grandfather onto 'starter'.
        const tierMatch = String(checkout.plan_type).match(/^wa_(starter|growth|business)_/)
        const { data: t } = await admin.from('tenants').select('features').eq('id', checkout.tenant_id).maybeSingle()
        await admin.from('tenants').update({
          features: { ...(t?.features || {}), whatsapp_receipts: true },
          whatsapp_receipts_expires_at: renewal.toISOString(),
          whatsapp_receipts_tier: tierMatch ? tierMatch[1] : 'starter',
        }).eq('id', checkout.tenant_id)
      } else if (isHosting) {
        await admin.from('tenants').update({ hosting_expires_at: renewal.toISOString() }).eq('id', checkout.tenant_id)
      } else if (isBranch || isBranchRenewal) {
        // Paid additional branch, same flow as stripe-webhook: the
        // request row carries branch details + months, never metadata.
        const { data: reqRow } = checkout.branch_request_id
          ? await admin.from('branch_requests').select('*').eq('id', checkout.branch_request_id).maybeSingle()
          : { data: null }
        if (!reqRow || reqRow.tenant_id !== checkout.tenant_id) {
          return new Response('Branch request not found', { status: 400 })
        }
        const reqMonths = (reqRow.months as number) || 1

        if (isBranch) {
          // Mark paid first, the billing trigger on branches requires a
          // consumable paid request at INSERT time and links them itself.
          const paidUntil = new Date(now)
          paidUntil.setMonth(paidUntil.getMonth() + reqMonths)
          await admin.from('branch_requests')
            .update({ status: 'paid', paid_until: paidUntil.toISOString() })
            .eq('id', reqRow.id)
            .eq('status', 'pending')
          const { error: insErr } = await admin.from('branches').insert({
            tenant_id: checkout.tenant_id,
            name: reqRow.name,
            address: reqRow.address,
            phone: reqRow.phone,
            is_main: false,
            is_active: true,
          })
          if (insErr) return new Response(`Branch insert failed: ${insErr.message}`, { status: 500 })
        } else {
          // Renewal: extend coverage from the later of now / current
          // expiry, and reactivate a lapsed (suspended) branch.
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
          }).eq('id', reqRow.branch_id).eq('tenant_id', checkout.tenant_id)
          await admin.from('branch_requests')
            .update({ status: 'paid', paid_until: until.toISOString() })
            .eq('id', reqRow.id)
            .eq('status', 'pending')
        }
      } else if (isCloudAccess) {
        // Cloud Access: request row carries branch_id + months, same
        // trust model as branch payments in stripe-webhook.
        const { data: reqRow } = checkout.cloud_access_request_id
          ? await admin.from('cloud_access_requests').select('*').eq('id', checkout.cloud_access_request_id).maybeSingle()
          : { data: null }
        if (!reqRow || reqRow.tenant_id !== checkout.tenant_id) {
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
        }).eq('id', reqRow.branch_id).eq('tenant_id', checkout.tenant_id)
        await admin.from('cloud_access_requests')
          .update({ status: 'paid', paid_until: until.toISOString() })
          .eq('id', reqRow.id)
          .eq('status', 'pending')
      } else if (isApiWalletTopup) {
        // Developer wallet top-up: crediting is atomic + idempotent in
        // credit_developer_wallet (only flips a 'pending' topup).
        if (!checkout.developer_wallet_topup_id) {
          return new Response('Wallet top-up not found', { status: 400 })
        }
        await admin.rpc('credit_developer_wallet', { p_topup_id: checkout.developer_wallet_topup_id })
      } else if (isBackup) {
        // Backups & Recovery: request row carries tier_gb + months, same
        // trust model as branch/cloud-access payments.
        const { data: reqRow } = checkout.backup_request_id
          ? await admin.from('backup_requests').select('*').eq('id', checkout.backup_request_id).maybeSingle()
          : { data: null }
        if (!reqRow || reqRow.tenant_id !== checkout.tenant_id) {
          return new Response('Backup request not found', { status: 400 })
        }
        const reqMonths = (reqRow.months as number) || 1
        const { data: tRow } = await admin
          .from('tenants').select('backup_expires_at, features').eq('id', checkout.tenant_id).maybeSingle()
        const base = tRow?.backup_expires_at && new Date(tRow.backup_expires_at) > now
          ? new Date(tRow.backup_expires_at)
          : now
        const until = new Date(base)
        until.setMonth(until.getMonth() + reqMonths)
        await admin.from('tenants').update({
          backup_tier_gb: reqRow.tier_gb,
          backup_expires_at: until.toISOString(),
          features: { ...(tRow?.features || {}), backups: true },
        }).eq('id', checkout.tenant_id)
        await admin.from('backup_requests')
          .update({ status: 'paid', paid_until: until.toISOString() })
          .eq('id', reqRow.id)
          .eq('status', 'pending')
      } else {
        // Every plan now carries a separate hosting fee (BYOD included, not
        // just Standard/Pro hardware) -- same "new signups only" gating as
        // stripe-webhook's equivalent branch.
        const isHostingSubjectPlan = ['standard_plan', 'pro_package', 'byod_monthly', 'byod_yearly'].includes(checkout.plan_type)
        const featuresBake = await bakePlanFeaturesOnFirstActivation(admin, checkout.tenant_id, checkout.plan_type)
        await admin.from('tenants').update({
          status: 'active',
          plan_type: checkout.plan_type,
          plan_start_date: now.toISOString(),
          next_renewal_date: renewal.toISOString(),
          approved_at: now.toISOString(),
          ...featuresBake,
          ...(isHostingSubjectPlan ? { hosting_expires_at: now.toISOString() } : {}),
        }).eq('id', checkout.tenant_id)
      }

      await admin.from('signup_checkouts')
        .update({ status: 'paid', updated_at: now.toISOString() })
        .eq('id', checkout.id)

      await admin.from('subscription_payments').insert({
        tenant_id: checkout.tenant_id,
        checkout_id: checkout.id,
        provider: 'paynow',
        provider_ref: paynowRef,
        plan_type: checkout.plan_type,
        amount: Number(amount) || checkout.amount,
        currency: 'USD',
      })

      await admin.from('audit_logs').insert({
        action: 'subscription_paid',
        actor_email: 'paynow-callback',
        target_type: 'tenant',
        target_id: checkout.tenant_id,
        details: { plan_type: checkout.plan_type, reference, provider: 'paynow' },
      })
    } else if (cancelled) {
      await admin.from('signup_checkouts')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('id', checkout.id)
      // Ops heads-up, they abandoned/cancelled the Paynow payment.
      try {
        await admin.from('email_outbox').insert({
          tenant_id: checkout.tenant_id,
          template: 'checkout_failed_admin',
          extra: { what: checkout.plan_type, amount: checkout.amount, reason: 'Paynow payment cancelled' },
        })
      } catch { /* non-fatal */ }
    }

    return new Response('OK', { status: 200 })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return new Response(msg, { status: 500 })
  }
})
