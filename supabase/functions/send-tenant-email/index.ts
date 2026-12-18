// Sends tenant-facing transactional emails (application approved/rejected/
// stalled, suspended/reinstated, and a daily digest of config changes still
// awaiting the Vendor's approval) via SMTP, the mailbox credentials the
// business owner already has, not a new third-party service.
//
// Call shapes:
//   { tenant_id, template, extra? } , one tenant, called right after a
//                                      Super Admin decision or Vendor action
//   { mode: 'daily_digest' }        , every tenant with something pending,
//                                      called once daily by pg_cron
//   { mode: 'smtp_test', to? }      , connectivity check from the
//                                      Communications hub (platform staff)
//   { mode: 'direct', to, subject, body } , ad-hoc mail sent from the
//                                      dashboard (platform staff), logged to
//                                      email_outbox like every other send
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { SMTPClient } from 'https://deno.land/x/denomailer@1.6.0/mod.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

const CONFIG_AREA_LABEL: Record<string, string> = { general: 'General Settings', receipts_config: 'Receipts Config' }

function template(name: string, tenantName: string, extra: Record<string, unknown> = {}) {
  const templates: Record<string, { subject: string; body: string }> = {
    approved: {
      subject: `${tenantName} is approved, welcome to tengaPOS`,
      body: `Good news, your business, ${tenantName}, has been approved and is now active on tengaPOS. You can sign in and start trading right away.`,
    },
    rejected: {
      subject: `Update on your tengaPOS application`,
      body: `Your application for ${tenantName} wasn't approved.${extra.reason ? `\n\nReason: ${extra.reason}` : ''}\n\nIf you have questions, reply to this email or reach us on WhatsApp.`,
    },
    stalled: {
      subject: `A little more information needed ${tenantName}`,
      body: `We need a bit more information before we can approve ${tenantName}.${extra.reason ? `\n\n${extra.reason}` : ''}\n\nReply to this email or reach us on WhatsApp and we'll pick it back up.`,
    },
    suspended: {
      subject: `${tenantName} access suspended`,
      body: `Access to your tengaPOS account for ${tenantName} has been suspended. Contact support if this is unexpected.`,
    },
    reinstated: {
      subject: `${tenantName} access restored`,
      body: `Your tengaPOS account for ${tenantName} is active again, you can sign in as usual.`,
    },
    pending_change_reminder: {
      subject: `Action needed: ${extra.count} change${extra.count === 1 ? '' : 's'} awaiting your approval ${tenantName}`,
      body: `${extra.count} change${extra.count === 1 ? '' : 's'} made by your team ${extra.count === 1 ? 'is' : 'are'} still awaiting your approval on tengaPOS, and will automatically revert if not approved in time:\n\n${extra.lines}\n\nSign in to Settings > Requests to review.`,
    },
    credentials_reset: {
      subject: `Your tengaPOS password was reset ${tenantName}`,
      body: `Your tengaPOS sign-in for ${tenantName} was reset by our support team.\n\nEmail: ${extra.email}\nTemporary password: ${extra.password}\n\nPlease sign in and change this password as soon as you can. If you didn't expect this, contact us right away.`,
    },
    new_signup: {
      subject: `Welcome to tengaPOS, ${tenantName}!`,
      body: `Hi,\n\nYour tengaPOS account for ${tenantName} has been created. Sign in any time to get started.\n\nIf you have questions, reply to this email or reach us on WhatsApp.`,
    },
    new_signup_admin: {
      subject: `New signup: ${tenantName}`,
      body: `${tenantName} just signed up for tengaPOS.\n\nOwner: ${extra.ownerName || '-'}\nEmail: ${extra.ownerEmail || '-'}\nPhone: ${extra.ownerPhone || '-'}\n\nReview it in the Super Admin portal.`,
    },
    trial_expired: {
      subject: `Your tengaPOS free trial has ended ${tenantName}`,
      body: `Your 7-day free trial for ${tenantName} has ended and access has been paused. Pick a plan any time to pick up right where you left off, sign in to see your options.`,
    },
    trial_expired_admin: {
      subject: `Trial expired: ${tenantName}`,
      body: `${tenantName}'s 7-day free trial just ended with no plan selected, and their account has been suspended.\n\nOwner: ${extra.ownerName || '-'}\nEmail: ${extra.ownerEmail || '-'}\nPhone: ${extra.ownerPhone || '-'}\n\nFollow up if you want to try converting them.`,
    },
    // Daily reminder sequence, days 1-2 -- see notify_trial_reminders().
    trial_reminder: {
      subject: `Reminder: your tengaPOS trial has ended ${tenantName}`,
      body: `Your 7-day free trial for ${tenantName} ended and access is paused. Your data is safe and waiting for you -- pick a plan any time to pick up right where you left off. Sign in to see your options.`,
    },
    // Days 3-5 -- same reminder, now with the automatic discount.
    // trial_discount_expires_at is what actually gates the price at
    // checkout; this copy just tells them it's there, no code needed.
    trial_reminder_discount: {
      subject: `10% off to come back ${tenantName}'s trial has ended`,
      body: `Your 7-day free trial for ${tenantName} ended and access is paused. Your data is safe and waiting for you.\n\nAs a thank you for trying tengaPOS, we've applied a 10% discount to your account automatically -- no code needed, it's already applied when you sign in and choose a plan. This offer won't stay up forever, so it's worth doing sooner rather than later.\n\n(Day ${extra.day} of this reminder.)`,
    },
    // Staff-facing nudge from notify_medication_refills() -- goes to the
    // usual vendor recipient below, same as every other tenant template.
    // The patient themselves gets a separate WhatsApp send (see
    // send-whatsapp-notification), not this email.
    medication_refill_reminder: {
      subject: `Refill due: ${extra.customer_name} ${tenantName}`,
      body: `${extra.customer_name} is due for a refill of ${extra.product_name}, based on their last dispense and the reminder schedule set for them. Consider reaching out, or check Prescriptions for details.`,
    },
    // Add-on expiry sequence (enforce_addon_expiry daily cron). One
    // template, the notice_kind picks the copy; reminder windows are
    // -5d / -1d / +1d / +4d around the paid-until date, then 'suspended'
    // once the add-on has lapsed for 5 days.
    addon_expiry_notice: (() => {
      const addon = (extra.addon as string) || 'a paid add-on'
      const expiry = extra.expires_at
        ? new Date(extra.expires_at as string).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
        : 'soon'
      switch (extra.notice_kind) {
        case 'reminder_minus5': return {
          subject: `${addon} renews in 5 days ${tenantName}`,
          body: `Your ${addon} subscription for ${tenantName} renews on ${expiry}.\n\nRenew early from Settings to keep it running without a break.`,
        }
        case 'reminder_minus1': return {
          subject: `${addon} renews tomorrow ${tenantName}`,
          body: `Your ${addon} subscription for ${tenantName} is due ${expiry}.\n\nRenew from Settings to keep it running without a break.`,
        }
        case 'reminder_plus1': return {
          subject: `${addon} is now overdue ${tenantName}`,
          body: `Your ${addon} subscription for ${tenantName} was due ${expiry} and hasn't been renewed. It's still running on a 5-day grace period -- renew from Settings to keep it.`,
        }
        case 'reminder_plus4': return {
          subject: `Final warning: ${addon} switches off tomorrow ${tenantName}`,
          body: `Your ${addon} subscription for ${tenantName} was due ${expiry} and is still unpaid. It will be suspended tomorrow. Renew now from Settings to keep it running.`,
        }
        case 'suspended': return {
          subject: `${addon} suspended ${tenantName}`,
          body: `Your ${addon} subscription for ${tenantName} was due ${expiry} and the grace period has ended, so the feature has been switched off. Renew any time from Settings and it comes straight back.`,
        }
        default: return {
          subject: `${addon} subscription update ${tenantName}`,
          body: `There's an update on your ${addon} subscription for ${tenantName} (due ${expiry}). Sign in and check Settings for details.`,
        }
      }
    })(),
    // ── Admin alerts (ops mailbox) ──────────────────────────────
    new_request_admin: {
      subject: `Approval needed: ${extra.what || 'Add-on request'} ${tenantName}`,
      body: `${tenantName} submitted a request that needs manual approval.\n\nRequest: ${extra.what || '-'}\nAmount: $${extra.amount || '-'}\nMethod: ${extra.method || '-'}\n\nOwner: ${extra.ownerName || '-'} · ${extra.ownerEmail || '-'} · ${extra.ownerPhone || '-'}\n\nApprove it in the admin portal (Requests section).`,
    },
    checkout_started_admin: {
      subject: `Checkout started: ${tenantName} ${extra.what || 'plan'}`,
      body: `${tenantName} just went to checkout.\n\nItem: ${extra.what || '-'}\nAmount: $${extra.amount || '-'}\nProvider: ${extra.provider || '-'}\n\nOwner: ${extra.ownerName || '-'} · ${extra.ownerEmail || '-'} · ${extra.ownerPhone || '-'}\n\nIf payment doesn't land you'll get a follow-up alert.`,
    },
    checkout_failed_admin: {
      subject: `Payment didn't complete: ${tenantName} ${extra.what || 'checkout'}`,
      body: `${tenantName} went to checkout but the payment never completed (${extra.reason || 'session expired / cancelled'}).\n\nItem: ${extra.what || '-'}\nAmount: $${extra.amount || '-'}\n\nOwner: ${extra.ownerName || '-'} · ${extra.ownerEmail || '-'} · ${extra.ownerPhone || '-'}\n\nWorth a follow-up call while they're still warm.`,
    },
    abandoned_signup_offer: {
      subject: `10% off, finish setting up ${tenantName} on tengaPOS`,
      body: `Hi,\n\nYou started setting up ${tenantName} on tengaPOS but never picked a plan, everything you entered is saved and waiting for you.\n\nTo make it easier to get going, we've applied a 10% discount to your account automatically, no code needed, it's already applied when you sign in and choose a plan. This offer won't stay up forever, so it's worth doing sooner rather than later.\n\nSign in here: https://tengapos.co.zw/login\n\nQuestions? Reply to this email or reach us on WhatsApp.`,
    },
    abandoned_signup_admin: {
      subject: `Follow up: ${tenantName} signed up but hasn't paid`,
      body: `${tenantName} registered more than 24h ago and still hasn't chosen a plan. A 10% win-back offer was just emailed to them automatically.\n\nOwner: ${extra.ownerName || '-'} · ${extra.ownerEmail || '-'} · ${extra.ownerPhone || '-'}\n\nA call or WhatsApp now converts well.`,
    },
    ticket_created_admin: {
      subject: `Support ticket TKT-${String(extra.ticket_no || '????').padStart(4, '0')}: ${extra.subject || '-'}`,
      body: `A new support ticket was just logged.\n\nTicket: TKT-${String(extra.ticket_no || '????').padStart(4, '0')}\nSubject: ${extra.subject || '-'}\nPriority: ${extra.priority || '-'}\nBusiness: ${tenantName}\n\nIt's waiting on the Support Tickets page in the admin portal.`,
    },
    signup_failure_admin: {
      subject: `Signup hit an error: ${extra.email || 'unknown'}`,
      body: `Someone tried to sign up and it didn't complete cleanly.\n\nEmail: ${extra.email || '-'}\nName: ${extra.name || '-'}\nPhone: ${extra.phone || '-'}\nBusiness: ${extra.business || '-'}\nError: ${extra.error_message || '-'}\n\nIf it's a real prospect, reach out and walk them through it.`,
    },
    // ── Tenant-facing money & ops alerts ────────────────────────
    // Fired by DB triggers into email_outbox (migration
    // 1789000000_tenant_notifications.sql) -- payment received/failed,
    // invoice paid, flagged cash-up, and the daily low-stock digest.
    payment_received: {
      subject: `Payment received: $${extra.amount ?? '-'} ${tenantName}`,
      body: `Your payment to tengaPOS went through.\n\nAmount: ${extra.currency || '$'}${extra.amount ?? '-'}\nFor: ${extra.plan_type || '-'}\nProvider: ${extra.provider || '-'}${extra.provider_ref ? `\nReference: ${extra.provider_ref}` : ''}\n\nIt's already active on your account, no further action needed.`,
    },
    payment_failed: {
      subject: `Your payment didn't complete ${tenantName}`,
      body: `A checkout for ${tenantName} was ${extra.status || 'cancelled'} before the payment finished.\n\nItem: ${extra.plan_type || '-'}\nAmount: ${extra.currency || '$'}${extra.amount ?? '-'}\nProvider: ${extra.provider || '-'}\n\nNothing was charged. You can start the checkout again any time from Settings.`,
    },
    invoice_paid: {
      subject: `Invoice payment recorded: ${extra.method || ''} ${extra.amount ?? '-'} ${tenantName}`,
      body: `A payment was recorded against an invoice for ${tenantName}.\n\nAmount: ${extra.amount ?? '-'}\nMethod: ${extra.method || '-'}\nDocument: ${extra.document_id || '-'}\n\nSee Transactions or the invoice record for the full detail.`,
    },
    cashup_discrepancy: {
      subject: `Cash-up discrepancy flagged ${tenantName}`,
      body: `A cash-up for ${tenantName} closed with a discrepancy beyond the allowed margin.\n\nExpected: ${extra.expected_cash ?? '-'}\nCounted: ${extra.counted_cash ?? '-'}\nDifference: ${extra.discrepancy ?? '-'}\n\nThis usually means a miscount, an unrecorded payout, or cash leaving the drawer. Worth checking while the shift is fresh.`,
    },
    low_stock_digest: {
      subject: `Low stock: ${extra.count ?? '-'} item${extra.count === 1 ? '' : 's'} need restocking ${tenantName}`,
      body: `These items at ${tenantName} are at or below their low-stock threshold:\n\n${extra.lines || '-'}\n\nRestock from Inventory to keep the till selling.`,
    },
  }
  return templates[name] || null
}

// These go to the admin's own SMTP mailbox instead of the tenant owner
//, a heads-up to act on, not a tenant-facing email.
const ADMIN_ALERT_TEMPLATES = new Set([
  'new_signup_admin', 'trial_expired_admin',
  'new_request_admin', 'checkout_started_admin', 'checkout_failed_admin',
  'abandoned_signup_admin', 'signup_failure_admin', 'ticket_created_admin',
])

// All tengaPOS mailboxes share one password on this host (cPanel-style
// shared hosting) -- switching mailboxes is just switching the auth
// username to match, no separate secret per box needed. Only the
// trial-conversion discount email uses this: it's a genuine sales pitch
// ("10% off, come back"), and sending it from sales@ instead of the
// generic noreply@ every other automated email uses is the difference
// between "a system emailed me" and "someone actually wants my business."
const SENDER_OVERRIDE: Record<string, string> = {
  trial_reminder_discount: 'sales@tengapos.co.zw',
  abandoned_signup_offer: 'sales@tengapos.co.zw',
}

// Credentials resolve platform_secrets first, then env (the
// Communications hub plug-and-play store, service-role only). Portal
// config wins: it is the authoritative place to fix "wrong
// configuration" — a stale env secret must never shadow what the
// admin typed in. Env remains the fallback for unconfigured fields.
async function channelConfig(admin: ReturnType<typeof createClient>, envName: string) {
  const { data } = await admin.from('platform_secrets').select('value').eq('name', envName.toLowerCase()).maybeSingle()
  if (data?.value) return data.value
  return Deno.env.get(envName) || null
}

async function sendMail(to: string, subject: string, body: string, senderOverride?: string, admin?: ReturnType<typeof createClient>) {
  const cfg = admin
    ? {
        host: await channelConfig(admin, 'SMTP_HOST'),
        port: await channelConfig(admin, 'SMTP_PORT'),
        user: await channelConfig(admin, 'SMTP_USER'),
        pass: await channelConfig(admin, 'SMTP_PASS'),
        from: await channelConfig(admin, 'SMTP_FROM'),
        security: await channelConfig(admin, 'SMTP_SECURITY'),
      }
    : { host: Deno.env.get('SMTP_HOST'), port: Deno.env.get('SMTP_PORT'), user: Deno.env.get('SMTP_USER'), pass: Deno.env.get('SMTP_PASS'), from: Deno.env.get('SMTP_FROM'), security: Deno.env.get('SMTP_SECURITY') }
  const host = cfg.host
  const port = Number(cfg.port || 587)
  const user = senderOverride || cfg.user
  const pass = cfg.pass
  const from = senderOverride || cfg.from || user
  if (!host || !user || !pass) throw new Error('SMTP not configured')

  // smtp_security: 'ssl' forces implicit TLS, 'starttls' forces the
  // port-587 upgrade path, anything else = auto (implicit on 465).
  const sec = (cfg.security || 'auto').toLowerCase()
  const tls = sec === 'ssl' || (sec === 'auto' && port === 465)

  const client = new SMTPClient({
    connection: { hostname: host, port, tls, auth: { username: user, password: pass } },
  })
  await client.send({ from: from!, to, subject, content: body })
  await client.close()
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const body = await req.json()

    // Caller must be platform staff (Super Admin/Admin) or the pg_cron
    // service-role call, checked BEFORE any branch, including
    // daily_digest, which otherwise let any signed-in user (or nobody at
    // all) fire reminder emails to every tenant's owner on demand.
    const jwt = (req.headers.get('Authorization') || '').replace('Bearer ', '')
    const { data: { user: caller } } = await admin.auth.getUser(jwt)
    if (caller) {
      const { data: appUser } = await admin.from('app_users').select('role').eq('id', caller.id).maybeSingle()
      if (!appUser || !['super_admin', 'admin'].includes(appUser.role)) {
        return json({ error: 'Not authorized' }, 403)
      }
    } else if (jwt !== Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) {
      return json({ error: 'Not authenticated' }, 401)
    }

    if (body.mode === 'daily_digest') {
      const { data: pending } = await admin
        .from('pending_config_changes')
        .select('tenant_id, config_area, expires_at, tenants(name)')
        .eq('status', 'pending')
      const byTenant = new Map<string, { name: string; lines: string[] }>()
      for (const row of pending || []) {
        const hoursLeft = Math.max(0, Math.round((new Date(row.expires_at).getTime() - Date.now()) / 3600000))
        const entry = byTenant.get(row.tenant_id) || { name: (row as any).tenants?.name || 'Your business', lines: [] }
        entry.lines.push(`- ${CONFIG_AREA_LABEL[row.config_area] || row.config_area} (reverts in ${hoursLeft}h)`)
        byTenant.set(row.tenant_id, entry)
      }

      let sent = 0
      const errors: string[] = []
      for (const [tenantId, entry] of byTenant) {
        const { data: owner } = await admin.from('users').select('email').eq('tenant_id', tenantId).eq('role', 'vendor').maybeSingle()
        if (!owner?.email) continue
        const t = template('pending_change_reminder', entry.name, { count: entry.lines.length, lines: entry.lines.join('\n') })
        try {
          await sendMail(owner.email, t!.subject, t!.body, undefined, admin)
          sent += 1
        } catch (err) {
          errors.push(`${tenantId}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      return json({ sent, tenants: byTenant.size, errors })
    }

    // Communications hub: SMTP connectivity check. Sends a probe to the
    // caller's own mailbox (or `to`), and surfaces the real failure
    // reason, this is the one place the error detail is the point.
    if (body.mode === 'smtp_test') {
      // Echo the resolved config (minus the password) so the hub shows
      // exactly what would be used, wrong values are the usual failure.
      const using = {
        host: await channelConfig(admin, 'SMTP_HOST'),
        port: Number((await channelConfig(admin, 'SMTP_PORT')) || 587),
        user: await channelConfig(admin, 'SMTP_USER'),
        from: await channelConfig(admin, 'SMTP_FROM'),
        security: (await channelConfig(admin, 'SMTP_SECURITY')) || 'auto',
        pass_set: !!(await channelConfig(admin, 'SMTP_PASS')),
      }
      const to = body.to || using.from || using.user
      if (!to) return json({ error: 'No test recipient', using }, 400)
      try {
        await sendMail(
          to,
          'tengaPOS email server test',
          `SMTP test from the tengaPOS Communications hub.\n\nTime: ${new Date().toISOString()}\nIf you can read this, outbound mail is working.`,
          undefined,
          admin,
        )
        return json({ ok: true, to, using })
      } catch (err) {
        return json({ ok: false, error: err instanceof Error ? err.message : String(err), using })
      }
    }

    // Communications hub: ad-hoc mail from the dashboard (compose /
    // reply). Logged to email_outbox so the Sent tab shows it with the
    // same timestamps as every other send.
    if (body.mode === 'direct') {
      const { to, subject, body: mailBody } = body
      if (!to || !subject || !mailBody) return json({ error: 'to, subject and body are required' }, 400)
      const { data: logRow } = await admin
        .from('email_outbox')
        .insert({ tenant_id: null, template: 'direct', extra: { to, subject }, status: 'pending' })
        .select('id')
        .single()
      try {
        await sendMail(to, subject, mailBody, undefined, admin)
        if (logRow) await admin.from('email_outbox').update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', logRow.id)
        return json({ sent: true })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (logRow) await admin.from('email_outbox').update({ status: 'dead', last_error: msg }).eq('id', logRow.id)
        return json({ sent: false, error: msg }, 500)
      }
    }

    const { tenant_id, template: templateName, extra } = body
    if (!templateName) return json({ error: 'template is required' }, 400)

    const isAdminAlert = ADMIN_ALERT_TEMPLATES.has(templateName)
    if (!tenant_id && !isAdminAlert) return json({ error: 'tenant_id is required' }, 400)

    // (Caller already verified above: platform staff JWT or the
    // service-role bearer, never trust a client-supplied recipient.)

    const [{ data: tenant }, { data: owner }] = await Promise.all([
      tenant_id ? admin.from('tenants').select('name').eq('id', tenant_id).maybeSingle() : Promise.resolve({ data: null }),
      tenant_id ? admin.from('users').select('email, name, phone').eq('tenant_id', tenant_id).eq('role', 'vendor').maybeSingle() : Promise.resolve({ data: null }),
    ])

    const recipient = isAdminAlert ? (Deno.env.get('SMTP_FROM') || Deno.env.get('SMTP_USER')) : owner?.email
    if (!recipient) {
      return json({ error: isAdminAlert ? 'Admin notification address not configured (SMTP_FROM/SMTP_USER)' : 'No owner email found for this tenant' }, 404)
    }

    const t = template(templateName, tenant?.name || (extra?.business as string) || 'a new signup', {
      ...(extra || {}), ownerName: owner?.name, ownerEmail: owner?.email, ownerPhone: owner?.phone,
    })
    if (!t) return json({ error: `Unknown template ${templateName}` }, 400)

    await sendMail(recipient, t.subject, t.body, SENDER_OVERRIDE[templateName], admin)
    return json({ sent: true })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
