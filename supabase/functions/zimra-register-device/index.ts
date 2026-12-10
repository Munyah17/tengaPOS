/**
 * ZIMRA FDMS — Register Device.
 * POST /Public/v1/{deviceID}/RegisterDevice with a CSR generated here. The
 * private key and the certificate ZIMRA returns never leave the server.
 */
import {
  authorizeFiscalCaller, corsHeaders, deviceCommonName, errorResponse, fdmsFetch, type FiscalConfig, FISCAL_ADMIN_ROLES,
  generateKeyAndCsr, HttpError, json, loadFiscalConfig, normalizeCertPem, requireDeviceId, syncDeviceConfig,
} from '../_shared/fdms.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const { tenant_id, environment, force } = await req.json()
    if (!tenant_id) throw new HttpError(400, 'tenant_id required')
    const { admin, userId, userName } = await authorizeFiscalCaller(req, tenant_id, FISCAL_ADMIN_ROLES)

    let cfg = await loadFiscalConfig(admin, tenant_id)
    if (environment === 'test' || environment === 'production') cfg = { ...cfg, fdms_environment: environment }
    if (cfg.is_registered && cfg.device_certificate && !force) {
      throw new HttpError(409, 'This device is already registered with ZIMRA.')
    }
    const deviceId = requireDeviceId(cfg)
    const serialNo = String(cfg.device_serial_no || '').trim()
    const activationKey = String(cfg.activation_key || '').trim()
    if (!serialNo) throw new HttpError(400, 'Device serial number is required (from your ZIMRA device registration).')
    if (activationKey.length !== 8) throw new HttpError(400, 'Activation key must be exactly 8 characters.')

    const { privateKeyPem, csrPem } = await generateKeyAndCsr(deviceCommonName(serialNo, deviceId))
    const res = await fdmsFetch<{ certificate?: string; operationID?: string }>(
      cfg, `/Public/v1/${deviceId}/RegisterDevice`,
      { mtls: false, body: { certificateRequest: csrPem, activationKey } },
    )
    if (!res.certificate) throw new HttpError(502, 'ZIMRA did not return a device certificate.')

    const patch = {
      fdms_environment: cfg.fdms_environment || 'production',
      device_private_key: privateKeyPem,
      device_certificate: normalizeCertPem(res.certificate),
      is_registered: true,
      fiscal_day_status: 'closed',
      // A newly registered device starts its own receipt sequence; open day
      // then takes the real numbers from ZIMRA's GetStatus.
      fiscal_day_no: 0,
      receipt_counter: 0,
      fiscal_day_counters: [],
      last_receipt_global_no: 0,
      last_receipt_hash: null,
      updated_at: new Date().toISOString(),
    }
    const { error } = await admin.from('tenant_fiscal_configs').update(patch).eq('tenant_id', tenant_id)
    if (error) throw error

    let synced: FiscalConfig = { ...cfg, ...patch }
    let warning: string | undefined
    try { synced = await syncDeviceConfig(admin, synced) } catch (e) { warning = (e as Error).message }

    await admin.from('audit_logs').insert({
      actor_id: userId, actor_email: userName, action: 'fiscal_device_registered',
      target_type: 'tenant', target_id: tenant_id,
      details: { device_id: deviceId, environment: patch.fdms_environment, operation_id: res.operationID },
    })

    return json({
      success: true,
      operationID: res.operationID,
      taxpayerName: synced.taxpayer_name || null,
      certificateValidTill: synced.certificate_valid_till || null,
      ...(warning ? { warning } : {}),
    })
  } catch (err) { return errorResponse(err) }
})
