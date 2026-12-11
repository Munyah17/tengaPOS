import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { fdmsDate, fdmsBaseUrl, fdmsHeaders, fdmsFetch, fdmsErrorMessage } from '../_shared/fdms.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const { tenant_id } = await req.json()
    if (!tenant_id) {
      return new Response(JSON.stringify({ error: 'tenant_id required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // Caller must be a signed-in member of this tenant, opening a fiscal
    // day against ZIMRA is a regulatory action, not a free endpoint.
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const { data: { user: caller } } = await supabase.auth.getUser(jwt)
    if (!caller) {
      return new Response(JSON.stringify({ error: 'Not authenticated' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    const { data: callerRow } = await supabase
      .from('users').select('tenant_id, is_active').eq('id', caller.id).maybeSingle()
    if (!callerRow?.is_active || callerRow.tenant_id !== tenant_id) {
      return new Response(JSON.stringify({ error: 'Not authorized for this tenant' }), {
        status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const { data: cfg, error: cfgErr } = await supabase
      .from('tenant_fiscal_configs')
      .select('*')
      .eq('tenant_id', tenant_id)
      .maybeSingle()

    if (cfgErr) throw cfgErr
    if (!cfg) {
      return new Response(JSON.stringify({ error: 'Fiscal device not configured. Set up your ZIMRA credentials in Settings → Fiscalisation.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    if (!cfg.is_registered) {
      return new Response(JSON.stringify({ error: 'Device not registered with ZIMRA. Complete device registration first.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    // ZIMRA is the source of truth for the fiscal-day sequence. The local
    // counter drifts ahead whenever OpenDay/CloseDay ran during an outage
    // (the local fallback below still increments fiscal_day_no), which is
    // exactly how FISC01 "out of sequence order" happens on the next real
    // call. Ask GetStatus first; only trust the local counter when ZIMRA
    // is unreachable.
    let serverLastDayNo: number | null = null
    let serverLastGlobalNo: number | null = null
    let serverDayOpened = false
    try {
      const sres = await fdmsFetch(
        `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${cfg.device_id}/GetStatus`,
        { method: 'GET', headers: fdmsHeaders(cfg) },
        { certificate: cfg.device_certificate, privateKey: cfg.device_private_key },
      )
      if (sres.ok) {
        const s = await sres.json() as Record<string, unknown>
        if (typeof s?.lastFiscalDayNo === 'number') serverLastDayNo = s.lastFiscalDayNo
        if (typeof s?.lastReceiptGlobalNo === 'number') serverLastGlobalNo = s.lastReceiptGlobalNo
        serverDayOpened = s?.fiscalDayStatus === 'FiscalDayOpened'
      }
    } catch { /* ZIMRA unreachable — fall back to local counters below */ }

    // A day is already open on ZIMRA (opened via the portal or another
    // device while local thought it was closed): sync local state and
    // report success instead of double-opening.
    if (serverDayOpened) {
      const { error: syncErr } = await supabase
        .from('tenant_fiscal_configs')
        .update({
          fiscal_day_status: 'open',
          fiscal_day_no: serverLastDayNo,
          ...(serverLastGlobalNo !== null ? { last_receipt_global_no: serverLastGlobalNo } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('tenant_id', tenant_id)
      if (syncErr) throw syncErr
      return new Response(JSON.stringify({
        success: true, alreadyOpen: true, fiscalDayNo: serverLastDayNo,
      }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    // Local says open but ZIMRA says closed = local drift, not a real open
    // day — fall through and open properly. The "already open" guard only
    // applies when the server state couldn't be confirmed.
    if (serverLastDayNo === null && cfg.fiscal_day_status === 'open') {
      return new Response(JSON.stringify({ error: 'A fiscal day is already open. Close today\'s day before opening a new one.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const fiscalDayNo      = serverLastDayNo !== null ? serverLastDayNo + 1 : (cfg.fiscal_day_no || 0) + 1
    const openedAt         = new Date()
    const fiscalDayOpened  = fdmsDate(openedAt)

    // FDMS v7.2 OpenDay body: fiscalDayNo (optional) + fiscalDayOpened timestamp
    const zimraUrl = `${fdmsBaseUrl(cfg?.fdms_environment)}/Device/v1/${cfg.device_id}/OpenDay`

    let zimraSuccess = false
    let zimraError: string | null = null
    let fdmsDayNo: number | null = null

    try {
      const res = await fdmsFetch(zimraUrl, {
        method:  'POST',
        headers: {
          'Content-Type': 'application/json',
          ...fdmsHeaders(cfg),
        },
        body: JSON.stringify({ fiscalDayNo, fiscalDayOpened }),
      }, { certificate: cfg.device_certificate, privateKey: cfg.device_private_key })
      if (res.ok) {
        const data = await res.json().catch(() => null)
        // FDMS returns the authoritative fiscalDayNo, trust it if present
        fdmsDayNo = typeof data?.fiscalDayNo === 'number' ? data.fiscalDayNo : null
        zimraSuccess = true
      } else {
        zimraError  = await fdmsErrorMessage(res)
      }
    } catch (e: unknown) {
      zimraError = `Network error reaching ZIMRA FDMS: ${(e as Error).message}`
    }

    const effectiveDayNo = fdmsDayNo ?? fiscalDayNo

    // Always update local state, we track fiscal day regardless of ZIMRA
    // reachability. Opening a day also resets the per-day receipt counter
    // (FDMS receiptCounter counts receipts within the fiscal day).
    const { error: updateErr } = await supabase
      .from('tenant_fiscal_configs')
      .update({
        fiscal_day_status:   'open',
        fiscal_day_no:       effectiveDayNo,
        fiscal_day_opened_at: openedAt.toISOString(),
        fiscal_day_receipt_counter: 0,
        // Receipt global numbering is also a ZIMRA sequence — resync it
        // whenever GetStatus told us the server's last number.
        ...(serverLastGlobalNo !== null ? { last_receipt_global_no: serverLastGlobalNo } : {}),
        updated_at:          new Date().toISOString(),
      })
      .eq('tenant_id', tenant_id)

    if (updateErr) throw updateErr

    if (!zimraSuccess) {
      return new Response(JSON.stringify({
        warning:      zimraError,
        fiscalDayNo:  effectiveDayNo,
        fiscalDayOpened,
      }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    return new Response(JSON.stringify({ success: true, fiscalDayNo: effectiveDayNo, fiscalDayOpened }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
