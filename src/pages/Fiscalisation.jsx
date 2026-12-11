import { useState, useEffect } from 'react'
import {
  Cpu, CheckCircle, Loader, Power, PowerOff,
  Calendar, Hash, Wifi, Sun, Moon, AlertTriangle,
} from 'lucide-react'
import { useFiscalStore } from '@/stores/fiscalStore'
import { useAuthStore } from '@/stores/authStore'
import { pingDevice, registerDevice, getDeviceConfig, getDeviceStatus, openFiscalDay, closeFiscalDay } from '@/lib/fiscalApi'
import { supabase } from '@/lib/supabase'
import { loadWithOfflineCache } from '@/lib/offlineCache'
import toast from 'react-hot-toast'

const isSupabaseConfigured = !!(
  import.meta.env.VITE_SUPABASE_URL &&
  !import.meta.env.VITE_SUPABASE_URL.includes('your-project')
)

export default function Fiscalisation() {
  const fiscal = useFiscalStore()
  const { tenant } = useAuthStore()
  const [fiscalForm, setFiscalForm] = useState({
    deviceID: fiscal.deviceID,
    activationKey: fiscal.activationKey,
    deviceSerialNo: fiscal.deviceSerialNo,
    deviceModelName: fiscal.deviceModelName,
    deviceModelVersionNo: fiscal.deviceModelVersionNo,
    tin: fiscal.tin,
    vatNumber: fiscal.vatNumber,
    branchName: fiscal.branchName,
    branchAddress: fiscal.branchAddress,
    branchContacts: fiscal.branchContacts,
    environment: fiscal.environment || 'production',
  })
  const [pingLoading, setPingLoading] = useState(false)
  const [dayLoading, setDayLoading] = useState(false)
  const [registerLoading, setRegisterLoading] = useState(false)

  useEffect(() => {
    if (!tenant?.id) return
    const loadFiscalConfig = () => loadWithOfflineCache(
      ['fiscalConfig', tenant.id],
      () => supabase.from('tenant_fiscal_configs')
        .select('*')
        .eq('tenant_id', tenant.id)
        .maybeSingle()
        .then(({ data, error }) => { if (error) throw error; return data }),
      {
        onData: (data) => {
          if (!data) return
          fiscal.loadFromDB(data)
          setFiscalForm({
            deviceID:             data.device_id             || '',
            activationKey:        data.activation_key        || '',
            deviceSerialNo:       data.device_serial_no      || '',
            deviceModelName:      data.device_model_name     || '',
            deviceModelVersionNo: data.device_model_version_no || '',
            tin:                  data.tin                   || '',
            vatNumber:            data.vat_number            || '',
            branchName:           data.branch_name           || '',
            branchAddress:        data.branch_address        || '',
            branchContacts:       data.branch_contacts       || '',
            environment:          data.fdms_environment      || 'production',
          })

          // FDMS is the source of truth for day status + counters — local
          // values drift whenever ops ran during an outage (offline
          // fallbacks still increment them). Resync on every load.
          if (data.is_enabled && data.is_registered) {
            getDeviceStatus({ tenantId: tenant.id, deviceID: data.device_id })
              .then(async (s) => {
                if (!s || s.error) return
                const open = s.fiscalDayStatus === 'FiscalDayOpened'
                const dayNo = typeof s.lastFiscalDayNo === 'number' ? s.lastFiscalDayNo : null
                const globalNo = typeof s.lastReceiptGlobalNo === 'number' ? s.lastReceiptGlobalNo : null
                fiscal.setFiscalDayStatus(open ? 'open' : 'closed', dayNo ?? undefined)
                if (globalNo != null) fiscal.setConfig({ lastReceiptGlobalNo: globalNo })
                await supabase
                  .from('tenant_fiscal_configs')
                  .update({
                    fiscal_day_status: open ? 'open' : 'closed',
                    ...(dayNo != null ? { fiscal_day_no: dayNo } : {}),
                    ...(globalNo != null ? { last_receipt_global_no: globalNo } : {}),
                    updated_at: new Date().toISOString(),
                  })
                  .eq('tenant_id', tenant.id)
              })
              .catch(() => { /* offline, keep whatever the DB said */ })
          }
        },
      },
    )
    loadFiscalConfig()
    window.addEventListener('tengapos:force-refresh', loadFiscalConfig)
    return () => window.removeEventListener('tengapos:force-refresh', loadFiscalConfig)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant?.id])

  const handleOpenDay = async () => {
    if (!tenant?.id) { toast.error('Not authenticated'); return }
    setDayLoading(true)
    try {
      const data = await openFiscalDay({ tenantId: tenant.id })
      if (data?.warning) {
        toast(`Fiscal day opened locally (ZIMRA unreachable: ${data.warning})`, { duration: 6000 })
        fiscal.setFiscalDayStatus('open')
      } else {
        toast.success(`Fiscal day #${data.fiscalDayNo} opened successfully`)
        fiscal.setFiscalDayStatus('open')
      }
    } catch (err) {
      toast.error(err.message || 'Failed to open fiscal day')
    } finally {
      setDayLoading(false)
    }
  }

  const handleCloseDay = async () => {
    if (!tenant?.id) { toast.error('Not authenticated'); return }
    setDayLoading(true)
    try {
      const data = await closeFiscalDay({ tenantId: tenant.id })
      if (data?.warning) {
        toast(`Fiscal day closed locally (ZIMRA unreachable: ${data.warning})`, { duration: 6000 })
        fiscal.setFiscalDayStatus('closed')
      } else {
        toast.success(`Fiscal day #${data.fiscalDayNo} closed ${data.receiptCount} receipts, total ${data.totalSales?.toFixed(2)}`)
        fiscal.setFiscalDayStatus('closed')
      }
    } catch (err) {
      toast.error(err.message || 'Failed to close fiscal day')
    } finally {
      setDayLoading(false)
    }
  }

  const updateForm = (field) => (e) =>
    setFiscalForm((prev) => ({ ...prev, [field]: e.target.value }))

  const persistFiscalConfig = async () => {
    const { error } = await supabase
      .from('tenant_fiscal_configs')
      .upsert({
        tenant_id:              tenant.id,
        device_id:              fiscalForm.deviceID?.trim()      || null,
        activation_key:         fiscalForm.activationKey?.trim() || null,
        device_serial_no:       fiscalForm.deviceSerialNo?.trim() || null,
        device_model_name:      fiscalForm.deviceModelName       || 'tengaPOS-v2',
        device_model_version_no: fiscalForm.deviceModelVersionNo || '2.0.0',
        tin:                    fiscalForm.tin                   || null,
        vat_number:             fiscalForm.vatNumber             || null,
        branch_name:            fiscalForm.branchName            || null,
        branch_address:         fiscalForm.branchAddress         || null,
        branch_contacts:        fiscalForm.branchContacts        || null,
        fdms_environment:       fiscalForm.environment           || 'production',
        updated_at:             new Date().toISOString(),
      }, { onConflict: 'tenant_id' })
    if (error) throw error
    fiscal.setConfig(fiscalForm)
  }

  const handleSave = async () => {
    if (!tenant?.id) return
    try {
      await persistFiscalConfig()
      toast.success('ZIMRA configuration saved')
    } catch (err) {
      toast.error(err.message || 'Failed to save configuration')
    }
  }

  const fiscalUnlocked = tenant?.features?.fiscalisation === true

  // Certificate expiry: once the device cert lapses the device goes dead
  // with ZIMRA (every call fails until re-registered) — warn ahead of time.
  const certDaysLeft = fiscal.certificateValidTill
    // eslint-disable-next-line react-hooks/purity -- day-granularity countdown; a render-time clock read is fine here
    ? Math.ceil((new Date(fiscal.certificateValidTill).getTime() - Date.now()) / 86.4e6)
    : null

  const handleEnable = async () => {
    const next = !fiscal.isEnabled
    if (next && !fiscalUnlocked) {
      toast.error('ZIMRA Fiscalisation is a paid add-on, request it in Settings first')
      return
    }
    fiscal.setEnabled(next)
    if (tenant?.id) {
      await supabase
        .from('tenant_fiscal_configs')
        .upsert({ tenant_id: tenant.id, is_enabled: next, updated_at: new Date().toISOString() }, { onConflict: 'tenant_id' })
    }
    toast.success(next ? 'ZIMRA fiscalisation enabled' : 'ZIMRA fiscalisation disabled')
  }

  const handleRegisterDevice = async () => {
    if (!tenant?.id) { toast.error('Not authenticated'); return }
    if (!fiscalForm.deviceID) { toast.error('Enter the Device ID from the ZIMRA device order'); return }
    if (!fiscalForm.deviceSerialNo) { toast.error('Enter the device serial number, it is required for the CSR'); return }
    if (!fiscalForm.activationKey) { toast.error('Enter activation key from ZIMRA'); return }
    if (!isSupabaseConfigured) { toast.error('Service not available, contact support'); return }

    setRegisterLoading(true)
    try {
      // The edge function reads device ID/serial/model from the saved
      // config, so persist the form before calling ZIMRA.
      await persistFiscalConfig()
      const result = await registerDevice({
        tenantId: tenant.id,
        activationKey: fiscalForm.activationKey,
      })
      if (result?.error) throw new Error(result.error)
      if (result?.warning) {
        toast(result.warning, { duration: 6000 })
        fiscal.setRegistered(true)
        return
      }
      toast.success('Device registered with ZIMRA! Ready to use.')
      fiscal.setRegistered(true)
      // Spec flow: after registration fetch device config (taxes, qrUrl,
      // certificate validity), non-fatal if it fails.
      try {
        await getDeviceConfig({ tenantId: tenant.id, deviceID: fiscalForm.deviceID })
      } catch { /* getConfig can be retried later */ }
    } catch (err) {
      toast.error('Registration failed: ' + (err.message || 'Unknown error'))
    } finally {
      setRegisterLoading(false)
    }
  }

  const handlePing = async () => {
    if (!fiscal.isEnabled) {
      toast.error('Enable ZIMRA fiscalisation first')
      return
    }
    // Check the form field being typed into, not the last-saved store value
    //, otherwise a Device ID entered but not yet saved reads as empty here.
    if (!fiscalForm.deviceID) {
      toast.error('Enter a Device ID before testing')
      return
    }
    if (!isSupabaseConfigured) {
      toast.error('Service not available, contact support')
      return
    }
    setPingLoading(true)
    try {
      await pingDevice({ tenantId: tenant.id, deviceID: fiscalForm.deviceID })
      toast.success('ZIMRA FDMS is reachable, device connected!')
    } catch (err) {
      const msg = err?.message || ''
      toast.error(msg.includes('FunctionNotFound') || msg.includes('404')
        ? 'ZIMRA service unavailable, contact support. Check: 1) Edge functions deployed 2) ZIMRA_BASE_URL set 3) Device exists'
        : `Connection failed: ${msg || 'Unknown error'}`
      )
    } finally {
      setPingLoading(false)
    }
  }

  const inputClass =
    'w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-white'
  const labelClass = 'mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300'
  // Fiscalisation switched off, the whole configuration is greyed out
  // (visible but not editable or submittable) until it's enabled again.
  const locked = !fiscal.isEnabled

  return (
    <div className="p-6">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Fiscalisation</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            ZIMRA FDMS device configuration and fiscal day management
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleEnable}
            title={!fiscalUnlocked && !fiscal.isEnabled ? 'Request this add-on in Settings first' : undefined}
            className={`flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors ${
              fiscal.isEnabled
                ? 'bg-green-600 text-white hover:bg-green-700'
                : 'border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            {fiscal.isEnabled ? (
              <><Power className="h-4 w-4" /> Enabled</>
            ) : (
              <><PowerOff className="h-4 w-4" /> Disabled</>
            )}
          </button>
        </div>
      </div>

      {!fiscalUnlocked && (
        <div className="mb-6 rounded-2xl border-2 border-amber-300 bg-amber-50 p-5 dark:border-amber-700/50 dark:bg-amber-900/20">
          <h4 className="font-bold text-amber-900 dark:text-amber-200">ZIMRA Fiscalisation isn't active yet</h4>
          <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
            This is a paid add-on. Request it from Settings and it'll unlock here once approved.
          </p>
        </div>
      )}

      {fiscal.isRegistered && certDaysLeft !== null && certDaysLeft <= 30 && (
        <div className={`mb-6 rounded-2xl border-2 p-5 ${
          certDaysLeft <= 0
            ? 'border-red-300 bg-red-50 dark:border-red-700/50 dark:bg-red-900/20'
            : 'border-amber-300 bg-amber-50 dark:border-amber-700/50 dark:bg-amber-900/20'
        }`}>
          <div className="flex items-start gap-3">
            <AlertTriangle className={`mt-0.5 h-5 w-5 ${certDaysLeft <= 0 ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`} />
            <div>
              <h4 className={`font-bold ${certDaysLeft <= 0 ? 'text-red-900 dark:text-red-200' : 'text-amber-900 dark:text-amber-200'}`}>
                {certDaysLeft <= 0
                  ? 'Fiscal device certificate has EXPIRED'
                  : `Fiscal device certificate expires in ${certDaysLeft} day${certDaysLeft === 1 ? '' : 's'}`}
              </h4>
              <p className={`mt-1 text-sm ${certDaysLeft <= 0 ? 'text-red-800 dark:text-red-300' : 'text-amber-800 dark:text-amber-300'}`}>
                {certDaysLeft <= 0
                  ? 'All ZIMRA submissions will fail until the device is re-registered. Contact ZIMRA for a new activation key, then re-register below.'
                  : `Valid until ${new Date(fiscal.certificateValidTill).toLocaleDateString('en-GB')}. Arrange a new activation key with ZIMRA before it lapses — once it expires, fiscal submissions stop working.`}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── Fiscal Day Toggle ─────────────────────────────────── */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">Fiscal Day Status</h2>
            <p className="text-sm text-slate-500">Open a new fiscal day at the start of each shift. Close it before signing out.</p>
          </div>
          <div className="flex items-center gap-3">
            <div className={`flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm font-semibold ${fiscal.fiscalDayStatus === 'open' ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'}`}>
              {fiscal.fiscalDayStatus === 'open' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              {fiscal.fiscalDayStatus === 'open'
                ? `Day #${fiscal.fiscalDayNo || '-'} Open`
                : fiscal.fiscalDayStatus === 'closing' ? 'Day Closing…' : 'Day Closed'}
            </div>
            {fiscal.fiscalDayStatus !== 'open' ? (
              <button
                onClick={handleOpenDay}
                disabled={dayLoading || !fiscal.isEnabled}
                className="flex items-center gap-2 rounded-xl bg-green-600 px-4 py-2 text-sm font-bold text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {dayLoading ? <Loader className="h-4 w-4 animate-spin" /> : <Sun className="h-4 w-4" />}
                Open Fiscal Day
              </button>
            ) : (
              <button
                onClick={handleCloseDay}
                disabled={dayLoading}
                className="flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-white dark:hover:bg-slate-800"
              >
                {dayLoading ? <Loader className="h-4 w-4 animate-spin" /> : <Moon className="h-4 w-4" />}
                Close Fiscal Day
              </button>
            )}
          </div>
        </div>
        {!fiscal.isEnabled && (
          <p className="mt-3 text-xs text-amber-600 dark:text-amber-400">Enable ZIMRA fiscalisation (toggle above) before opening a fiscal day.</p>
        )}
      </div>


      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* Device credentials */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center gap-2">
              <Cpu className="h-5 w-5 text-brand-600 dark:text-brand-400" />
              <h2 className="font-bold text-slate-900 dark:text-white">Device Credentials</h2>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className={labelClass}>FDMS Environment</label>
                <select
                  value={fiscalForm.environment}
                  onChange={updateForm('environment')}
                  disabled={locked || fiscal.isRegistered}
                  className={inputClass}
                >
                  <option value="test">Test (fdmsapitest) — development only</option>
                  <option value="production">Production (fdmsapi) — live fiscalization</option>
                </select>
                {fiscalForm.environment === 'test' && (
                  <p className="mt-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                    Receipts sent to the TEST gateway are NOT legally fiscalised. Only use this while ZIMRA is provisioning the device — switch to Production once a live activation key is issued.
                  </p>
                )}
                {fiscal.isRegistered && (
                  <p className="mt-1.5 text-xs text-slate-500">
                    Locked to the environment this device's certificate was issued on — a test cert will fail every call against production (401) and vice versa. Changing it requires re-registration.
                  </p>
                )}
              </div>
              <div>
                <label className={labelClass}>Device ID</label>
                <input
                  type="text"
                  value={fiscalForm.deviceID}
                  onChange={updateForm('deviceID')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="e.g. 49426"
                />
              </div>
              <div>
                <label className={labelClass}>Activation Key</label>
                <input
                  type="password"
                  autoComplete="off"
                  value={fiscalForm.activationKey}
                  onChange={updateForm('activationKey')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="••••••••"
                />
              </div>
              <div>
                <label className={labelClass}>Device Serial No.</label>
                <input
                  type="text"
                  value={fiscalForm.deviceSerialNo}
                  onChange={updateForm('deviceSerialNo')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="SN-XXXXXXXXXX"
                />
              </div>
              <div>
                <label className={labelClass}>Device Model Name</label>
                <input
                  type="text"
                  value={fiscalForm.deviceModelName}
                  onChange={updateForm('deviceModelName')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="e.g. TengaFDMS-v1"
                />
              </div>
            </div>
          </div>

          {/* Taxpayer info */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-4 font-bold text-slate-900 dark:text-white">Taxpayer Information</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={labelClass}>TIN</label>
                <input
                  type="text"
                  value={fiscalForm.tin}
                  onChange={updateForm('tin')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="1234567890"
                />
              </div>
              <div>
                <label className={labelClass}>VAT Number</label>
                <input
                  type="text"
                  value={fiscalForm.vatNumber}
                  onChange={updateForm('vatNumber')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="VAT-XXXXXXXXXX"
                />
              </div>
            </div>
          </div>

          {/* Branch info */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-4 font-bold text-slate-900 dark:text-white">Branch / Trading Address</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className={labelClass}>Branch / Trading Name</label>
                <input
                  type="text"
                  value={fiscalForm.branchName}
                  onChange={updateForm('branchName')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="My Store, Main Branch"
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelClass}>Trading Address</label>
                <input
                  type="text"
                  value={fiscalForm.branchAddress}
                  onChange={updateForm('branchAddress')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="123 Main Street, Harare, Zimbabwe"
                />
              </div>
              <div>
                <label className={labelClass}>Contact Number</label>
                <input
                  type="text"
                  value={fiscalForm.branchContacts}
                  onChange={updateForm('branchContacts')}
                  disabled={locked}
                  className={inputClass}
                  placeholder="+263 77 123 4567"
                />
              </div>
            </div>
          </div>

          {/* Actions */}
          {locked && (
            <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
              {fiscalUnlocked
                ? "ZIMRA fiscalisation is disabled. Use the toggle at the top right to enable it."
                : "ZIMRA fiscalisation isn't active on your account yet. Request it in Settings."}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <button
              onClick={handleSave}
              disabled={locked}
              className="rounded-xl bg-brand-600 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Save Configuration
            </button>
            <button
              onClick={handlePing}
              disabled={pingLoading || !isSupabaseConfigured || locked}
              className="flex items-center gap-2 rounded-xl border border-slate-200 px-6 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              title={!isSupabaseConfigured ? 'Supabase not configured' : undefined}
            >
              {pingLoading ? (
                <Loader className="h-4 w-4 animate-spin" />
              ) : (
                <Wifi className="h-4 w-4" />
              )}
              Test Connection
            </button>
            {!fiscal.isRegistered && (
              <button
                onClick={handleRegisterDevice}
                disabled={
                  registerLoading || locked || !isSupabaseConfigured
                  || !fiscalForm.deviceID || !fiscalForm.activationKey || !fiscalForm.deviceSerialNo
                }
                className="flex items-center gap-2 rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                title={
                  !fiscalForm.deviceID || !fiscalForm.activationKey || !fiscalForm.deviceSerialNo
                    ? 'Enter Device ID, Serial Number and Activation Key first'
                    : 'Register this device with ZIMRA FDMS'
                }
              >
                {registerLoading ? (
                  <Loader className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle className="h-4 w-4" />
                )}
                Register Device
              </button>
            )}
          </div>
        </div>

        {/* Status sidebar */}
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="mb-4 font-bold text-slate-900 dark:text-white">Device Status</h3>
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-500">Enabled</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    fiscal.isEnabled
                      ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {fiscal.isEnabled ? 'Yes' : 'No'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-500">Registered</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    fiscal.isRegistered
                      ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                      : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                  }`}
                >
                  {fiscal.isRegistered ? 'Registered' : 'Not registered'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-slate-500">Fiscal Day</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    fiscal.fiscalDayStatus === 'open'
                      ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {fiscal.fiscalDayStatus === 'open' ? 'Open' : 'Closed'}
                </span>
              </div>
            </div>

            <div className="mt-4 space-y-2 border-t border-slate-200 pt-4 dark:border-slate-700">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Hash className="h-3.5 w-3.5" />
                Fiscal Day No: <span className="font-medium text-slate-900 dark:text-white">{fiscal.fiscalDayNo}</span>
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Calendar className="h-3.5 w-3.5" />
                Last Receipt: <span className="font-medium text-slate-900 dark:text-white">#{fiscal.lastReceiptGlobalNo}</span>
              </div>
              {fiscal.isRegistered && fiscal.certificateValidTill && (
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <CheckCircle className="h-3.5 w-3.5 text-green-500" />
                  Cert valid till:{' '}
                  <span className="font-medium text-slate-900 dark:text-white">
                    {new Date(fiscal.certificateValidTill).toLocaleDateString('en-GB')}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <h3 className="mb-3 font-bold text-slate-900 dark:text-white">QR Verification URL</h3>
            <p className="mb-2 text-xs text-slate-500">Used on fiscal receipts</p>
            <input
              type="text"
              value={fiscal.qrUrl}
              onChange={(e) => fiscal.setConfig({ qrUrl: e.target.value })}
              disabled={locked}
              className={inputClass}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
