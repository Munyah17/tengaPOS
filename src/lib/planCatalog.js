import { useEffect, useState } from 'react'
import { Smartphone, Star, Zap, Briefcase, Crown } from 'lucide-react'

// ─── Plan metadata ────────────────────────────────────────────────────────────
// Lives outside AdminTenants.jsx because that file is a component module -
// react-refresh only allows component exports there, and SuperAdminPricing
// needs these same constants.

export const PLANS = {
  byod_monthly: {
    label: 'BYOD Monthly',
    icon: Smartphone,
    color: 'text-slate-300',
    bg: 'bg-slate-200 dark:bg-slate-700/50',
    border: 'border-slate-600',
    renewalMonths: 1,
    tier: 1,
    price: 30,
    recurring: true,
    priceLabel: '$30 / month',
    desc: 'Own device · Monthly billing',
  },
  standard_plan: {
    label: 'Standard Plan',
    icon: Star,
    color: 'text-blue-300',
    bg: 'bg-blue-500/20',
    border: 'border-blue-500/40',
    renewalMonths: 6,
    tier: 2,
    price: 170,
    recurring: false,
    priceLabel: '$170 once-off · 6 months included',
    renewalNote: 'Free renewal, Ts & Cs apply',
    desc: 'Combo hardware · Free renewal (Ts & Cs apply)',
  },
  pro_package: {
    label: 'Pro Package',
    icon: Zap,
    color: 'text-indigo-300',
    bg: 'bg-indigo-500/20',
    border: 'border-indigo-500/40',
    renewalMonths: 6,
    tier: 3,
    price: 200,
    recurring: false,
    priceLabel: '$200 once-off · 6 months included',
    renewalNote: 'Free renewal, Ts & Cs apply',
    desc: 'Combo hardware · Free renewal (Ts & Cs apply)',
  },
  business: {
    label: 'Business',
    icon: Briefcase,
    color: 'text-purple-300',
    bg: 'bg-purple-500/20',
    border: 'border-purple-500/40',
    renewalMonths: 12,
    tier: 4,
    price: null,
    recurring: false,
    priceLabel: 'Custom quote',
    desc: 'White-label · Backups · Dedicated tech',
  },
  enterprise: {
    label: 'Enterprise',
    icon: Crown,
    color: 'text-amber-300',
    bg: 'bg-amber-500/20',
    border: 'border-amber-500/40',
    renewalMonths: 12,
    tier: 5,
    price: null,
    recurring: false,
    priceLabel: 'Custom quote',
    desc: 'Full custom · Unlimited · Priority support',
  },
}

export const DEFAULT_FEATURES = {
  byod_monthly: {
    custom_features: ['Offline-first operation', 'Cloud sync & backup', 'Email & chat support', 'Full POS functionality'],
    pos: true, inventory: true, transactions: true,
    reports: 'basic', staff: false, tasks: true,
    kitchen: false, orders: false, dining_board: false,
    drive_through: false, fiscalisation: false,
    branches: 1, max_users: 3, api_access: false,
  },
  standard_plan: {
    custom_features: ['Everything in BYOD', '10″ Android tablet included', 'Bluetooth thermal printer', 'Pre-configured out of box', 'Priority support', 'Free setup & onboarding'],
    pos: true, inventory: true, transactions: true,
    reports: 'basic', staff: true, tasks: true,
    kitchen: true, orders: true, dining_board: false,
    drive_through: false, fiscalisation: false,
    branches: 3, max_users_per_branch: 2, api_access: false,
  },
  pro_package: {
    custom_features: ['Everything in Standard', '12″ Android tablet included', 'Portable Bluetooth printer', 'Multi-branch ready', 'Dedicated support line', 'Hardware warranty included'],
    pos: true, inventory: true, transactions: true,
    reports: 'advanced', staff: true, tasks: true,
    kitchen: true, orders: true, dining_board: true,
    drive_through: true, fiscalisation: false,
    branches: 5, max_users_per_branch: 4, api_access: false,
  },
  business: {
    custom_features: ['Windows laptop', 'Card swipe / POS terminal machine', 'Professional installation', 'Desktop thermal/impact POS printer', 'Full tengaPOS license', 'Priority dedicated support line'],
    pos: true, inventory: true, transactions: true,
    reports: 'advanced', staff: true, tasks: true,
    kitchen: true, orders: true, dining_board: true,
    drive_through: true, fiscalisation: false,
    branches: 10, max_users: 25, api_access: true,
  },
  enterprise: {
    custom_features: ['Custom device & hardware configuration', 'Dedicated cloud infrastructure', 'White-label branding included', 'Custom integrations & API access', 'SLA-backed enterprise support'],
    pos: true, inventory: true, transactions: true,
    reports: 'advanced', staff: true, tasks: true,
    kitchen: true, orders: true, dining_board: true,
    drive_through: true, fiscalisation: false,
    branches: -1, max_users: -1, api_access: true,
    custom_integrations: true,
  },
}

// Canonical customer-facing bullet text per feature key. The Super Admin can
// override any label per plan (feature_labels in the matrix); these are the
// fallback copy. ONE list shared by the Pricing Tiers editor and Checkout --
// they had already drifted into two slightly different versions.
export const FEATURE_LABELS = [
  ['pos', 'POS & Sales'],
  ['inventory', 'Inventory'],
  ['transactions', 'Transactions'],
  ['tasks', 'Task manager'],
  ['staff', 'Staff management'],
  ['kitchen', 'Kitchen display'],
  ['orders', 'Orders board'],
  ['dining_board', 'Dining board'],
  ['drive_through', 'Drive-through'],
  ['fiscalisation', 'ZIMRA Fiscalisation'],
  ['api_access', 'API access'],
  ['custom_integrations', 'Custom integrations'],
]

// The Super Admin edits the per-plan feature matrix on the Pricing Tiers
// page; it persists in platform_settings under 'plan_features'. Readers
// merge it over DEFAULT_FEATURES so keys added in code later still appear
// for matrices saved before they existed. DEFAULT_FEATURES stays the
// offline/unreachable fallback -- it is NOT the editable source of truth.
export async function fetchPlanFeatures() {
  const { getSetting } = await import('./platformSettings')
  const saved = await getSetting('plan_features', null)
  if (!saved) return DEFAULT_FEATURES
  const merged = {}
  for (const plan of Object.keys(DEFAULT_FEATURES)) {
    merged[plan] = { ...DEFAULT_FEATURES[plan], ...(saved[plan] || {}) }
  }
  return merged
}

// React accessor for the configured matrix: DEFAULT_FEATURES until the
// platform setting resolves, so rendering never blocks on the fetch.
export function usePlanFeatures() {
  const [matrix, setMatrix] = useState(DEFAULT_FEATURES)
  useEffect(() => {
    let live = true
    fetchPlanFeatures().then((v) => { if (live) setMatrix(v) })
    return () => { live = false }
  }, [])
  return matrix
}


// ─── Plan catalog: the configuration protocol ────────────────────────────────
// ONE editable source of truth for everything a plan presents and bills:
// price, billing cycle, display copy, hosting rates, onboarding eligibility,
// landing-page presentation. It persists in platform_settings.plan_pricing
// (entries are backward-compatible supersets of the original {price,
// recurring, renewalMonths} shape, which signup-checkout still reads).
// Anything customer-facing MUST come from here -- never hardcode plan
// marketing or billing figures in pages.

export const DEFAULT_PLAN_CATALOG = {
  byod_monthly: {
    price: 30, recurring: true, renewalMonths: 1,
    name: 'Bring Your Own Device',
    description: 'Use your own hardware. Full cloud POS access with all core features included.',
    period: '/ month',
    hostingMonthly: 20, hostingYearly: 200,
    featured: false, badge: '', visible: true, onboardingEligible: true,
    cta: 'Get Started',
  },
  byod_yearly: {
    price: 600, recurring: true, renewalMonths: 12,
    name: 'BYOD Yearly',
    description: 'Use your own hardware, billed annually.',
    period: '/ year',
    hostingMonthly: 20, hostingYearly: 200,
    featured: false, badge: '', visible: false, onboardingEligible: true,
    cta: 'Get Started',
  },
  standard_plan: {
    price: 170, recurring: false, renewalMonths: 6,
    name: 'Standard Plan',
    description: '10″ Android tablet + portable Bluetooth thermal printer + full system access.',
    period: 'once-off',
    hostingMonthly: 20, hostingYearly: 200,
    featured: true, badge: 'Most Popular', visible: true, onboardingEligible: false,
    cta: 'Get Started',
  },
  pro_package: {
    price: 200, recurring: false, renewalMonths: 6,
    name: 'Pro Package',
    description: '12″ Android tablet + Bluetooth portable thermal printer + full system access.',
    period: 'once-off',
    hostingMonthly: 35, hostingYearly: 300,
    featured: false, badge: '', visible: true, onboardingEligible: false,
    cta: 'Get Started',
  },
  business: {
    price: null, recurring: false, renewalMonths: 12,
    name: 'Business Package',
    description: 'Windows laptop + Business POS printer machine + Swipe Machine POS terminal + full system access. The complete counter-ready bundle for serious retail operations.',
    period: '',
    hostingMonthly: 0, hostingYearly: 0,
    featured: false, badge: '', visible: true, onboardingEligible: false,
    cta: 'Submit Inquiry for Quote',
  },
  enterprise: {
    price: null, recurring: false, renewalMonths: 12,
    name: 'Enterprise Package',
    description: 'Custom solution designed for chain stores, franchises, large retailers, and multi-location businesses. Built to your exact operational requirements.',
    period: '',
    hostingMonthly: 0, hostingYearly: 0,
    featured: false, badge: '', visible: true, onboardingEligible: false,
    cta: 'Contact Enterprise Sales',
  },
}

// Merged live catalog: platform_settings.plan_pricing entries override the
// defaults per plan AND per field, so entries saved before a field existed
// still render it. byod_yearly shares the byod_monthly feature matrix but is
// its own billing/catalog entry.
export async function fetchPlanCatalog() {
  const { getSetting } = await import('./platformSettings')
  const saved = await getSetting('plan_pricing', null)
  const merged = {}
  for (const plan of Object.keys(DEFAULT_PLAN_CATALOG)) {
    merged[plan] = { ...DEFAULT_PLAN_CATALOG[plan], ...((saved && saved[plan]) || {}) }
  }
  return merged
}

export function usePlanCatalog() {
  const [catalog, setCatalog] = useState(DEFAULT_PLAN_CATALOG)
  useEffect(() => {
    let live = true
    fetchPlanCatalog().then((v) => { if (live) setCatalog(v) })
    return () => { live = false }
  }, [])
  return catalog
}

// Feature bullets derived from the plan matrix -- enforcement truth plus
// admin-typed marketing rows. Shared by Checkout and the landing page so the
// two can never drift. Per-plan feature_labels overrides win over canonical
// copy; custom_features rows are display-only marketing entries.
export function bulletsForMatrix(matrix) {
  if (!matrix) return []
  const bullets = FEATURE_LABELS.filter(([k]) => matrix[k]).map(([k, label]) => matrix.feature_labels?.[k] || label)
  // Limit bullets only when the matrix actually carries limits -- quoted
  // plans (Business/Enterprise) and partial callers may omit them entirely.
  const parts = []
  if (matrix.branches !== undefined) {
    parts.push(matrix.branches === -1 ? 'Unlimited branches' : `${matrix.branches} branch${matrix.branches === 1 ? '' : 'es'}`)
  }
  if (matrix.max_users_per_branch !== undefined) {
    parts.push(matrix.max_users_per_branch === -1 ? 'unlimited users/branch' : `${matrix.max_users_per_branch} users/branch`)
  } else if (matrix.max_users !== undefined) {
    parts.push(matrix.max_users === -1 ? 'unlimited users' : `${matrix.max_users} users`)
  }
  if (parts.length) bullets.push(parts.join(' · '))
  if (matrix.reports !== undefined) {
    bullets.push(`${matrix.reports === 'advanced' ? 'Advanced' : 'Basic'} reports`)
  }
  for (const cf of matrix.custom_features || []) {
    const trimmed = String(cf || '').trim()
    if (trimmed) bullets.push(trimmed)
  }
  return bullets
}
