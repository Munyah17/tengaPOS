import { buildDevice, acquireFiscalMutex, releaseFiscalMutex, mirrorFiscalStatus, authorizeFiscalCall } from '../_shared/fdms-device.ts'
import { isNetworkError } from '../_shared/zimrafdms/index.js'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  let mutexTenant: string | null = null
  const mutexOwner = crypto.randomUUID()
  try {
    const auth = await authorizeFiscalCall(req, json)
    if (auth instanceof Response) return auth
    const { supabase, cfg } = auth

    mutexTenant = cfg.tenant_id
    await acquireFiscalMutex(supabase, cfg.tenant_id, mutexOwner)
    const { device, queue } = await buildDevice(supabase, cfg)
    await device.reconcile()

    // Server is the source of truth for the day sequence — a day already
    // open on FDMS (portal, another terminal, or the legacy path) must be
    // ADOPTED into SDK state, not double-opened (FISC01 out-of-sequence).
    let serverDayOpen = false
    let serverLastDayNo: number | null = null
    let serverLastGlobalNo: number | null = null
    try {
      const st = await device.getStatus()
      serverDayOpen = st.fiscalDayStatus === 'FiscalDayOpened'
      serverLastDayNo = st.lastFiscalDayNo ?? null
      serverLastGlobalNo = st.lastReceiptGlobalNo ?? null
    } catch (e) {
      if (!isNetworkError(e)) throw e
    }

    const sdkDay = device.getState()?.fiscalDayNo ?? null

    if (serverDayOpen && sdkDay === serverLastDayNo) {
      return json({ success: true, alreadyOpen: true, fiscalDayNo: serverLastDayNo })
    }

    if (serverDayOpen) {
      // The server has a day open that is not ours — a legacy-managed day
      // (or state loss). SDK openDay hard-refuses an already-open day, and
      // its counter state cannot be reconstructed from GetStatus (the
      // per-day receipt counter is never exposed) — so the only sound move
      // is closing it through the legacy ledger-derived close, then opening
      // fresh below. Same cutover semantics as submit-receipt-v2.
      const flush = await queue.flush()
      if (flush.remaining > 0) {
        return json({ error: `${flush.remaining} offline receipt(s) from the previous day are still unsent — cannot open a new fiscal day until they reach ZIMRA.` }, 409)
      }
      try {
        const closeRes = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/zimra-close-day`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            authorization: req.headers.get('authorization') || '',
          },
          body: JSON.stringify({ tenant_id: cfg.tenant_id }),
        })
        const closeData = await closeRes.json().catch(() => ({}))
        if (closeData?.success !== true) {
          return json({
            error: `A fiscal day is already open on ZIMRA and auto-close failed${closeData?.error ? `: ${closeData.error}` : ''}. Close the day manually from the Fiscalisation page, then retry.`,
          }, 409)
        }
      } catch (e) {
        return json({ error: `A fiscal day is already open on ZIMRA and could not be closed automatically: ${(e as Error).message}` }, 409)
      }
    }

    const opened = await device.openDay()
    await mirrorFiscalStatus(supabase, cfg.tenant_id, {
      fiscalDayStatus: 'open',
      fiscalDayNo: opened.fiscalDayNo,
      fiscalDayOpenedAt: new Date().toISOString(),
    })
    return json({ success: true, fiscalDayNo: opened.fiscalDayNo, fiscalDayOpened: new Date().toISOString() })
  } catch (err) {
    return json({ error: (err as Error).message }, 500)
  } finally {
    if (mutexTenant) {
      const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2')
      const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
      await releaseFiscalMutex(db, mutexTenant, mutexOwner)
    }
  }
})
