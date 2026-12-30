import { useEffect, useState } from 'react'
import { Check, X, Save, Loader2, DollarSign, Megaphone, Image, Trash2 } from 'lucide-react'
import { PLANS, DEFAULT_FEATURES, FEATURE_LABELS as FEATURE_LABEL_ENTRIES, fetchPlanFeatures, DEFAULT_PLAN_CATALOG } from '@/lib/planCatalog'
import { getSetting, updateSetting, DEFAULT_FISCAL_PRICING, DEFAULT_BRANCH_PRICING, DEFAULT_ONBOARDING_PRICING } from '@/lib/platformSettings'
import { stripLeadingZero } from '@/utils/formatters'
import { useAuthStore } from '@/stores/authStore'
import { supabase } from '@/lib/supabase'
import { uploadSiteAsset } from '@/lib/db'
import toast from 'react-hot-toast'

// Shared canonical labels (planCatalog) re-shaped for this page's mapping.
const FEATURE_LABELS = FEATURE_LABEL_ENTRIES.map(([key, label]) => ({ key, label }))

export default function SuperAdminPricing() {
  const { user, role } = useAuthStore()
  const [planPricing, setPlanPricing] = useState(DEFAULT_PLAN_CATALOG)
  const [planFeatures, setPlanFeatures] = useState(DEFAULT_FEATURES)
  const [fiscalPricing, setFiscalPricing] = useState(DEFAULT_FISCAL_PRICING)
  const [branchPricing, setBranchPricing] = useState(DEFAULT_BRANCH_PRICING)
  const [onboardingPricing, setOnboardingPricing] = useState(DEFAULT_ONBOARDING_PRICING)
  const [banner, setBanner] = useState({ enabled: false, title: '', text: '', type: 'info', imageUrl: '', buttons: [] })
  const [saving, setSaving] = useState(false)
  const [uploadingImage, setUploadingImage] = useState(false)
  const isSuperAdmin = role === 'super_admin'
  const canEditBanner = role === 'super_admin' || role === 'admin'

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingImage(true)
    try {
      const url = await uploadSiteAsset(file)
      setBanner((b) => ({ ...b, imageUrl: url }))
    } catch (err) {
      toast.error(err.message || 'Failed to upload image')
    } finally {
      setUploadingImage(false)
      e.target.value = ''
    }
  }

  useEffect(() => {
    // Per-plan AND per-field merge: entries saved before a catalog field
    // existed still render it from the defaults.
    getSetting('plan_pricing', DEFAULT_PLAN_CATALOG).then((v) => setPlanPricing(
      Object.fromEntries(Object.entries(DEFAULT_PLAN_CATALOG).map(([pk, def]) => [pk, { ...def, ...((v || {})[pk] || {}) }]))
    ))
    fetchPlanFeatures().then(setPlanFeatures)
    getSetting('fiscalisation_pricing', DEFAULT_FISCAL_PRICING).then((v) => setFiscalPricing({ ...DEFAULT_FISCAL_PRICING, ...(v || {}) }))
    getSetting('branch_pricing', DEFAULT_BRANCH_PRICING).then((v) => setBranchPricing({ ...DEFAULT_BRANCH_PRICING, ...(v || {}) }))
    getSetting('onboarding_pricing', DEFAULT_ONBOARDING_PRICING).then((v) => setOnboardingPricing({ ...DEFAULT_ONBOARDING_PRICING, ...(v || {}) }))
    getSetting('site_banner', null).then((v) => v && setBanner((b) => ({ ...b, ...v, buttons: v.buttons || [] })))
  }, [])

  const setBannerButton = (index, field, value) =>
    setBanner((b) => {
      const buttons = [...(b.buttons || [])]
      buttons[index] = { ...(buttons[index] || { label: '', url: '' }), [field]: value }
      return { ...b, buttons }
    })

  const setPlanPrice = (key, price) =>
    setPlanPricing((p) => ({ ...p, [key]: { ...p[key], price: Number(price) || 0 } }))
  const setPlanField = (key, field, value) =>
    setPlanPricing((p) => ({ ...p, [key]: { ...p[key], [field]: value } }))
  const setFiscalPrice = (key, price) =>
    setFiscalPricing((p) => ({ ...p, [key]: { ...p[key], price: Number(price) || 0 } }))
  const setBranchPrice = (key, price) =>
    setBranchPricing((p) => ({ ...p, [key]: Number(price) || 0 }))
  const togglePlanFeature = (planKey, featureKey) =>
    setPlanFeatures((pf) => ({ ...pf, [planKey]: { ...pf[planKey], [featureKey]: !pf[planKey]?.[featureKey] } }))
  const setPlanFeatureValue = (planKey, field, value) =>
    setPlanFeatures((pf) => ({ ...pf, [planKey]: { ...pf[planKey], [field]: value } }))
  // Custom feature rows are admin-typed marketing entries (e.g. 'Priority
  // support', 'Free installation') -- display-only, they cannot gate app
  // functionality since enforcement keys are defined in code. They ride
  // the plan matrix so they bake into tenants and render on Checkout.
  const addCustomFeature = (planKey) =>
    setPlanFeatureValue(planKey, 'custom_features', [...(planFeatures[planKey]?.custom_features || []), ''])
  const setCustomFeature = (planKey, index, value) =>
    setPlanFeatures((pf) => {
      const rows = [...(pf[planKey]?.custom_features || [])]
      rows[index] = value
      return { ...pf, [planKey]: { ...pf[planKey], custom_features: rows } }
    })
  // Feature bullet TEXT is editable per plan as a marketing override stored
  // in feature_labels -- the underlying key (pos, inventory, ...) is the
  // enforcement truth and never renamed. Blank input drops the override and
  // the canonical label returns.
  const setFeatureLabel = (planKey, featureKey, value, canonical) =>
    setPlanFeatures((pf) => {
      const overrides = { ...(pf[planKey]?.feature_labels || {}) }
      if (!value.trim() || value.trim() === canonical) delete overrides[featureKey]
      else overrides[featureKey] = value
      return { ...pf, [planKey]: { ...pf[planKey], feature_labels: overrides } }
    })
  const removeCustomFeature = (planKey, index) =>
    setPlanFeatures((pf) => ({
      ...pf,
      [planKey]: {
        ...pf[planKey],
        custom_features: (pf[planKey]?.custom_features || []).filter((_, i) => i !== index),
      },
    }))

  const saveAll = async () => {
    setSaving(true)
    try {
      if (isSuperAdmin) {
        await updateSetting('plan_pricing', planPricing, user?.id)
        await updateSetting('fiscalisation_pricing', fiscalPricing, user?.id)
        await updateSetting('branch_pricing', branchPricing, user?.id)
        await updateSetting('onboarding_pricing', onboardingPricing, user?.id)
        // Strip blank custom rows so they never bake into tenants.
        const sanitizedFeatures = Object.fromEntries(
          Object.entries(planFeatures).map(([pk, matrix]) => [
            pk,
            matrix?.custom_features || matrix?.feature_labels
              ? {
                  ...matrix,
                  ...(matrix.custom_features
                    ? { custom_features: matrix.custom_features.map((c) => String(c).trim()).filter(Boolean) }
                    : {}),
                  ...(matrix.feature_labels
                    ? { feature_labels: Object.fromEntries(Object.entries(matrix.feature_labels).filter(([, v]) => String(v).trim())) }
                    : {}),
                }
              : matrix,
          ])
        )
        await updateSetting('plan_features', sanitizedFeatures, user?.id)
        setPlanFeatures(sanitizedFeatures)
      }
      if (canEditBanner) {
        await updateSetting('site_banner', banner, user?.id)
      }
      await supabase.from('audit_logs').insert({
        actor_id: user?.id,
        actor_email: user?.email,
        action: isSuperAdmin ? 'pricing_updated' : 'banner_updated',
        target_type: 'platform_settings',
        details: isSuperAdmin
          ? { plan_pricing: planPricing, fiscalisation_pricing: fiscalPricing, banner_enabled: banner.enabled }
          : { banner_enabled: banner.enabled },
      })
      toast.success(isSuperAdmin ? 'Pricing published, applies across the whole system' : 'Announcement banner saved')
    } catch (err) {
      toast.error(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Pricing Tiers</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {isSuperAdmin
              ? 'Edit prices here, checkout, landing page, and revenue reports all update instantly.'
              : 'Plan pricing is read-only here, you can still edit the announcement popup below.'}
          </p>
        </div>
        {(isSuperAdmin || canEditBanner) && (
          <button
            onClick={saveAll}
            disabled={saving}
            className="flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {isSuperAdmin ? 'Publish Prices' : 'Save Banner'}
          </button>
        )}
      </div>

      {/* Site banner control */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
        <div className="mb-3 flex items-center gap-2">
          <Megaphone className="h-5 w-5 text-indigo-500" />
          <h2 className="font-bold text-slate-900 dark:text-white">Website Announcement Popup</h2>
          <button
            onClick={() => setBanner((b) => ({ ...b, enabled: !b.enabled }))}
            disabled={!canEditBanner}
            className={`ml-auto relative flex h-6 w-11 items-center rounded-full transition-colors ${
              banner.enabled ? 'bg-green-600' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <span className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${banner.enabled ? 'translate-x-6' : 'translate-x-1'}`} />
          </button>
        </div>
        <p className="mb-3 text-xs text-slate-500">
          Shows once per visitor session as a popup on the public website, promotions, notices, launches.
          Remember to hit {isSuperAdmin ? 'Publish Prices' : 'Save Banner'} to save.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <input
            value={banner.title}
            onChange={(e) => setBanner((b) => ({ ...b, title: e.target.value }))}
            disabled={!canEditBanner}
            placeholder="Title (e.g. 20% Off Launch Week!)"
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white"
          />
          <select
            value={banner.type}
            onChange={(e) => setBanner((b) => ({ ...b, type: e.target.value }))}
            disabled={!canEditBanner}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none dark:border-white/10 dark:bg-slate-800 dark:text-white"
          >
            <option value="info">Info (blue)</option>
            <option value="promo">Promo (green)</option>
            <option value="warning">Notice (amber)</option>
          </select>
        </div>

        <textarea
          value={banner.text}
          onChange={(e) => setBanner((b) => ({ ...b, text: e.target.value }))}
          disabled={!canEditBanner}
          rows={2}
          placeholder="Description, e.g. Get 20% off the Pro Package hardware bundle, this month only."
          className="mt-3 w-full resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white"
        />

        <div className="mt-3">
          <p className="mb-1.5 text-xs font-semibold text-slate-500">Background image (optional)</p>
          {banner.imageUrl ? (
            <div className="flex items-center gap-3">
              <img src={banner.imageUrl} alt="" className="h-16 w-28 rounded-lg object-cover" />
              {canEditBanner && (
                <button
                  type="button"
                  onClick={() => setBanner((b) => ({ ...b, imageUrl: '' }))}
                  className="flex items-center gap-1.5 rounded-xl border border-red-200 px-3 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 dark:border-red-500/30 dark:text-red-400 dark:hover:bg-red-500/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </button>
              )}
            </div>
          ) : (
            canEditBanner && (
              <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 py-3 text-sm font-semibold text-slate-500 hover:border-indigo-400 hover:text-indigo-500 dark:border-white/15 dark:text-slate-400">
                {uploadingImage ? <Loader2 className="h-4 w-4 animate-spin" /> : <Image className="h-4 w-4" />}
                {uploadingImage ? 'Uploading…' : 'Upload image'}
                <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} disabled={uploadingImage} />
              </label>
            )
          )}
        </div>

        <p className="mb-1.5 mt-3 text-xs font-semibold text-slate-500">Buttons (optional, up to 2)</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="flex gap-2">
              <input
                value={banner.buttons?.[i]?.label || ''}
                onChange={(e) => setBannerButton(i, 'label', e.target.value)}
                disabled={!canEditBanner}
                placeholder={`Button ${i + 1} label`}
                className="w-1/2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white"
              />
              <input
                value={banner.buttons?.[i]?.url || ''}
                onChange={(e) => setBannerButton(i, 'url', e.target.value)}
                disabled={!canEditBanner}
                placeholder="Link (/checkout or https://...)"
                className="w-1/2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white"
              />
            </div>
          ))}
        </div>
      </div>

      {/* Fiscalisation add-on pricing */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
        <div className="mb-3 flex items-center gap-2">
          <DollarSign className="h-5 w-5 text-green-500" />
          <h2 className="font-bold text-slate-900 dark:text-white">ZIMRA Fiscalisation Add-on (optional)</h2>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Object.entries(fiscalPricing).map(([key, p]) => (
            <div key={key} className="rounded-xl border border-slate-100 p-3 dark:border-white/5">
              <p className="text-xs font-semibold text-slate-500">{p.label}</p>
              <div className="mt-1 flex items-center gap-1">
                <span className="text-slate-500">$</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={p.price}
                  onChange={(e) => setFiscalPrice(key, stripLeadingZero(e.target.value))}
                  disabled={!isSuperAdmin}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm font-bold text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white"
                />
              </div>
              <p className="mt-1 text-[10px] text-slate-400">{p.months} month{p.months !== 1 ? 's' : ''}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Additional branch billing */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
        <div className="mb-3 flex items-center gap-2">
          <DollarSign className="h-5 w-5 text-purple-500" />
          <h2 className="font-bold text-slate-900 dark:text-white">Additional Branches (per branch)</h2>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { key: 'setup', label: 'Once-off setup', hint: 'charged when the branch is added' },
            { key: 'monthly', label: 'Monthly hosting', hint: 'per branch, per month' },
          ].map(({ key, label, hint }) => (
            <div key={key} className="rounded-xl border border-slate-100 p-3 dark:border-white/5">
              <p className="text-xs font-semibold text-slate-500">{label}</p>
              <div className="mt-1 flex items-center gap-1">
                <span className="text-slate-500">$</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={branchPricing[key]}
                  onChange={(e) => setBranchPrice(key, stripLeadingZero(e.target.value))}
                  disabled={!isSuperAdmin}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm font-bold text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white"
                />
              </div>
              <p className="mt-1 text-[10px] text-slate-400">{hint}</p>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-400">
          Branches that already existed stay free, the fee only applies to branches added after the rule went live.
        </p>
      </div>

      {/* Physical onboarding add-on */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
        <div className="mb-3 flex items-center gap-2">
          <DollarSign className="h-5 w-5 text-emerald-500" />
          <h2 className="font-bold text-slate-900 dark:text-white">Physical Onboarding (optional add-on)</h2>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-100 p-3 dark:border-white/5">
            <p className="text-xs font-semibold text-slate-500">Once-off fee</p>
            <div className="mt-1 flex items-center gap-1">
              <span className="text-slate-500">$</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={onboardingPricing.price}
                onChange={(e) => setOnboardingPricing((p2) => ({ ...p2, price: Number(stripLeadingZero(e.target.value)) || 0 }))}
                disabled={!isSuperAdmin}
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm font-bold text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white"
              />
            </div>
            <p className="mt-1 text-[10px] text-slate-400">BYOD plans only; in-app self-serve setup stays free</p>
          </div>
        </div>
        <p className="mt-2 text-xs text-slate-400">
          Charged server-side by checkout when a new signup opts in — the amount billed always comes from this setting, never the client.
        </p>
      </div>

      {/* Plan cards with editable prices */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Object.entries(PLANS).map(([key, plan]) => {
          const Icon = plan.icon
          const features = planFeatures[key]
          const priced = planPricing[key]
          return (
            <div key={key} className={`rounded-2xl border p-5 ${plan.border} ${plan.bg}`}>
              <div className="flex items-center gap-3">
                <Icon className={`h-6 w-6 ${plan.color}`} />
                <div>
                  <p className="font-bold text-slate-900 dark:text-white">{plan.label}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{plan.desc}</p>
                </div>
              </div>

              {priced?.price != null ? (
                <div className="mt-3 flex items-center gap-2">
                  <span className="text-xl font-bold text-slate-500">$</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={priced.price}
                    onChange={(e) => setPlanPrice(key, stripLeadingZero(e.target.value))}
                    disabled={!isSuperAdmin}
                    className="w-28 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-2xl font-extrabold text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/20 dark:bg-white/10 dark:text-white"
                  />
                  <span className="text-xs text-slate-500">
                    {priced.recurring ? '/ month' : `once-off · ${priced.renewalMonths} months`}
                  </span>
                </div>
              ) : (
                <p className="mt-3 text-2xl font-extrabold text-slate-900 dark:text-white">Custom quote</p>
              )}
              {plan.renewalNote && (
                <p className="mt-1 text-xs font-semibold text-green-500">{plan.renewalNote}</p>
              )}

              {/* Presentation & billing details -- everything customer-facing
                  about the plan is configured here, never hardcoded in the
                  landing/checkout pages. */}
              {isSuperAdmin && priced && (
                <div className="mt-3 space-y-2 rounded-xl border border-slate-200/70 bg-white/40 p-3 dark:border-white/10 dark:bg-white/5">
                  <label className="block">
                    <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Display name</span>
                    <input
                      type="text"
                      value={priced.name || ''}
                      onChange={(e) => setPlanField(key, 'name', e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Description (landing & checkout)</span>
                    <textarea
                      rows={2}
                      value={priced.description || ''}
                      onChange={(e) => setPlanField(key, 'description', e.target.value)}
                      className="w-full resize-none rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
                    />
                  </label>
                  {!!priced.price && (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block">
                        <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Hosting $/mo</span>
                        <input
                          type="number" min="0" step="0.01"
                          value={priced.hostingMonthly ?? 0}
                          onChange={(e) => setPlanField(key, 'hostingMonthly', Number(stripLeadingZero(e.target.value)) || 0)}
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Hosting $/yr</span>
                        <input
                          type="number" min="0" step="0.01"
                          value={priced.hostingYearly ?? 0}
                          onChange={(e) => setPlanField(key, 'hostingYearly', Number(stripLeadingZero(e.target.value)) || 0)}
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
                        />
                      </label>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Badge text</span>
                      <input
                        type="text"
                        value={priced.badge || ''}
                        placeholder="e.g. Most Popular"
                        onChange={(e) => setPlanField(key, 'badge', e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Button label</span>
                      <input
                        type="text"
                        value={priced.cta || ''}
                        placeholder="Get Started"
                        onChange={(e) => setPlanField(key, 'cta', e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:border-indigo-400 focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 pt-0.5">
                    {[
                      ['featured', 'Featured card'],
                      ['visible', 'Show on website'],
                      ['onboardingEligible', 'Onboarding upsell'],
                    ].map(([field, lbl]) => (
                      <label key={field} className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={!!priced[field]}
                          onChange={(e) => setPlanField(key, field, e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                        />
                        {lbl}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-1.5 border-t border-slate-200/50 pt-4 dark:border-white/10">
                {FEATURE_LABELS.map(({ key: fk, label }) => {
                  const on = !!features?.[fk]
                  const displayLabel = features?.feature_labels?.[fk] || label
                  return (
                    <div key={fk} className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        disabled={!isSuperAdmin}
                        onClick={() => togglePlanFeature(key, fk)}
                        title={isSuperAdmin ? (on ? 'Click to remove from this plan' : 'Click to include in this plan') : undefined}
                        className={`flex-shrink-0 ${isSuperAdmin ? 'cursor-pointer rounded hover:bg-black/5 dark:hover:bg-white/10' : 'cursor-default'}`}
                      >
                        {on
                          ? <Check className="h-3.5 w-3.5 text-green-500" />
                          : <X className="h-3.5 w-3.5 text-slate-400 dark:text-slate-600" />}
                      </button>
                      {isSuperAdmin ? (
                        <input
                          type="text"
                          value={displayLabel}
                          onChange={(e) => setFeatureLabel(key, fk, e.target.value, label)}
                          title="Edit the bullet text customers see on checkout"
                          className={`w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-xs hover:border-slate-200 focus:border-indigo-400 focus:bg-white focus:outline-none dark:hover:border-white/15 dark:focus:bg-white/5 ${
                            on ? 'text-slate-700 dark:text-slate-300' : 'text-slate-400 dark:text-slate-600'
                          }`}
                        />
                      ) : (
                        <span className={on ? 'text-slate-700 dark:text-slate-300' : 'text-slate-400 dark:text-slate-600'}>
                          {displayLabel}
                        </span>
                      )}
                    </div>
                  )
                })}
                {(features?.custom_features || []).length > 0 || isSuperAdmin ? (
                  <div className="mt-2 space-y-1.5 border-t border-slate-200/50 pt-2 dark:border-white/10">
                    {(features?.custom_features || []).map((cf, i) => (
                      <div key={i} className="flex items-center gap-1.5">
                        <Check className="h-3.5 w-3.5 flex-shrink-0 text-green-500" />
                        {isSuperAdmin ? (
                          <>
                            <input
                              type="text"
                              value={cf}
                              placeholder="Type a custom feature..."
                              onChange={(e) => setCustomFeature(key, i, e.target.value)}
                              className="w-full rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-300"
                            />
                            <button
                              type="button"
                              onClick={() => removeCustomFeature(key, i)}
                              title="Remove"
                              className="flex-shrink-0 text-slate-400 hover:text-red-500"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <span className="text-slate-700 dark:text-slate-300">{cf}</span>
                        )}
                      </div>
                    ))}
                    {isSuperAdmin && (
                      <button
                        type="button"
                        onClick={() => addCustomFeature(key)}
                        className="mt-1 text-[11px] font-semibold text-brand-600 hover:text-brand-500 dark:text-brand-400"
                      >
                        + Add custom feature
                      </button>
                    )}
                  </div>
                ) : null}
                <div className="pt-2 text-xs text-slate-500">
                  {isSuperAdmin ? (
                    <div className="grid grid-cols-3 gap-2">
                      <label className="block">
                        <span className="mb-0.5 block font-semibold">Branches</span>
                        <input
                          type="number"
                          value={features?.branches ?? 0}
                          onChange={(e) => setPlanFeatureValue(key, 'branches', parseInt(e.target.value, 10) || 0)}
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 font-bold text-slate-900 dark:border-white/10 dark:bg-white/5 dark:text-white"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-0.5 block font-semibold">
                          {features?.max_users_per_branch !== undefined ? 'Users/Branch' : 'Users'}
                        </span>
                        <input
                          type="number"
                          value={features?.max_users_per_branch !== undefined ? features.max_users_per_branch : (features?.max_users ?? 0)}
                          onChange={(e) => setPlanFeatureValue(key, features?.max_users_per_branch !== undefined ? 'max_users_per_branch' : 'max_users', parseInt(e.target.value, 10) || 0)}
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 font-bold text-slate-900 dark:border-white/10 dark:bg-white/5 dark:text-white"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-0.5 block font-semibold">Reports</span>
                        <select
                          value={features?.reports || 'basic'}
                          onChange={(e) => setPlanFeatureValue(key, 'reports', e.target.value)}
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 font-bold text-slate-900 dark:border-white/10 dark:bg-slate-800 dark:text-white"
                        >
                          <option value="basic">basic</option>
                          <option value="advanced">advanced</option>
                        </select>
                      </label>
                      <p className="col-span-3 text-[10px] text-slate-400">-1 means unlimited. Changes apply to new signups & plan changes, existing tenants keep what they bought.</p>
                    </div>
                  ) : ['business', 'enterprise'].includes(key) ? (
                    <>Branches, users & reports are <b>negotiated on a need basis</b></>
                  ) : features?.max_users_per_branch !== undefined ? (
                    <>
                      Branches: <b>{features.branches}</b> ·
                      Users/Branch: <b>{features.max_users_per_branch}</b> ·
                      Reports: <b className="capitalize">{features?.reports}</b>
                    </>
                  ) : (
                    <>
                      Branches: <b>{features?.branches === -1 ? 'Unlimited' : features?.branches}</b> ·
                      Users: <b>{features?.max_users === -1 ? 'Unlimited' : features?.max_users}</b> ·
                      Reports: <b className="capitalize">{features?.reports}</b>
                    </>
                  )}
                </div>
              </div>
            </div>
          )
        })}
      </div>

      <p className="mt-4 text-xs text-slate-500">
        ZIMRA Fiscalisation is an optional add-on on every plan, clients request it from
        Settings, pay online or by cash (cash requests appear on your dashboard for approval).
      </p>
    </div>
  )
}
