import { buildDevice, acquireFiscalMutex, releaseFiscalMutex, mirrorFiscalStatus, authorizeFiscalCall } from '../_shared/fdms-device.ts'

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

    // Queued receipts belong to the open day — they must reach FDMS before
    // its counters can balance, or the close is rejected server-side.
    const flush = await queue.flush()
    if (flush.remaining > 0) {
      return json({ error: `${flush.remaining} offline receipt(s) are still unsent — the day's counters cannot balance until they reach ZIMRA.` }, 409)
    }

    const sdkDay = device.getState()?.fiscalDayNo ?? null
    if (sdkDay == null) {
      // No SDK day state means this day predates the SDK adoption — its
      // counters live in the legacy ledger, not our state. The legacy
      // close-day function remains deployed for exactly this case.
      return json({
        error: 'No SDK-managed fiscal day is open — if this day was opened before the engine migration, close it once from the legacy path, then the next day is fully managed.',
      }, 400)
    }

    let closed
    try {
      closed = await device.closeDay()
    } catch (e) {
      const err = e as { name?: string; validationErrors?: { validationErrorCode?: string }[]; message?: string }
      // Red-flagged days cannot close — FDMS will reject anyway; the SDK
      // refuses up front. Surface WHY with the offending error codes.
      if (err.name === 'DayNotClosableError' || err.validationErrors?.length) {
        return json({
          error: `Fiscal day ${sdkDay} holds red validation errors and cannot close — ZIMRA must clear them (fdmsops support): ${(err.validationErrors || []).map((v) => v.validationErrorCode).join(', ') || err.message}`,
        }, 400)
      }
      throw e
    }

    // Close completes asynchronously on the FDMS side — mirror immediately,
    // the poll loop on getStatus picks up FiscalDayClosed.
    await mirrorFiscalStatus(supabase, cfg.tenant_id, {
      fiscalDayStatus: 'closed',
      fiscalDayNo: sdkDay,
    })
    return json({ success: true, fiscalDayNo: sdkDay, ...closed })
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
