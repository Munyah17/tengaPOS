import {
  LayoutDashboard, ShoppingCart, Package, ClipboardList, BarChart3,
  Settings, Users, ChefHat, ListTodo,
  Store, Receipt, Cpu, Sparkles, CreditCard, BriefcaseBusiness, FileText, Inbox, Calculator,
  Wrench, Car, HardHat, FileSignature, Factory, Pill, ShieldCheck, FileBarChart, Landmark, Hammer,
  ClipboardCheck, Wallet, ShieldAlert, PackagePlus, PackageX, Stethoscope, Building2, CalendarClock, Glasses,
  DoorOpen, Percent, Monitor, SlidersHorizontal, Wine, PiggyBank, Boxes, BadgeDollarSign, Warehouse as WarehouseIcon,
  MapPin, Truck, IdCard, Clock, CupSoda, Layers,
} from 'lucide-react'
import { navKeysForUser } from '@/lib/permissions'

// Single source of truth for the tenant app's sidebar entries. Sidebar.jsx
// renders it; the onboarding tour walks the same list so every "feature"
// step maps to something the user can actually see and tap. Mode gates
// (restaurantOnly/workshopOnly/...) hide entries whose POS mode isn't the
// tenant's, exactly like the sidebar does.
export const ALL_NAV_ITEMS = [
  { key: 'dashboard', icon: LayoutDashboard, label: 'Dashboard', path: '/app/dashboard' },
  { key: 'requests', icon: Inbox, label: 'Requests', path: '/app/requests' },
  { key: 'pos', icon: ShoppingCart, label: 'POS', path: '/app/pos' },
  { key: 'inventory', icon: Package, label: 'Inventory', path: '/app/inventory' },
  { key: 'stock_take', icon: ClipboardCheck, label: 'Stock Take', path: '/app/stock-take' },
  { key: 'stock_writeoffs', icon: PackageX, label: 'Stock Write-Offs', path: '/app/write-offs' },
  { key: 'reorder', icon: PackagePlus, label: 'Reorder Suggestions', path: '/app/reorder' },
  { key: 'cash_up', icon: Wallet, label: 'Cash-Up', path: '/app/cash-up' },
  { key: 'orders', icon: ClipboardList, label: 'Orders', path: '/app/orders' },
  { key: 'sales', icon: BadgeDollarSign, label: 'Sales', path: '/app/sales' },
  { key: 'kitchen', icon: ChefHat, label: 'Kitchen', path: '/app/kitchen', restaurantOnly: true },
  { key: 'job_cards', icon: Wrench, label: 'Job Cards', path: '/app/job-cards', workshopOnly: true },
  { key: 'vehicle_registry', icon: Car, label: 'Vehicle Registry', path: '/app/vehicle-registry', workshopOnly: true },
  { key: 'mechanics', icon: HardHat, label: 'Mechanics', path: '/app/mechanics', workshopOnly: true },
  { key: 'quotations', icon: FileSignature, label: 'Quotations', path: '/app/quotations', workshopOnly: true },
  // Core POS feature, not part of the paid Accounting & ERP add-on, the
  // advanced payment-tracking layer within this same page is what's
  // add-on-gated (see accountingErpActive in Invoicing.jsx).
  { key: 'invoicing', icon: FileText, label: 'Invoicing', path: '/app/invoicing' },
  { key: 'production', icon: Factory, label: 'Production', path: '/app/production', manufacturingOnly: true },
  { key: 'equipment_rental', icon: Hammer, label: 'Equipment Rental', path: '/app/equipment-rental', hardwareOnly: true },
  { key: 'prescriptions', icon: Pill, label: 'Prescriptions', path: '/app/prescriptions', pharmacyOnly: true },
  { key: 'doctors', icon: Stethoscope, label: 'Doctors', path: '/app/doctors', pharmacyOnly: true },
  { key: 'insurers', icon: Building2, label: 'Insurers', path: '/app/insurers', pharmacyOnly: true },
  { key: 'controlled_substances', icon: ShieldAlert, label: 'Controlled Substances', path: '/app/controlled-substances', pharmacyOnly: true },
  { key: 'appointments', icon: CalendarClock, label: 'Appointments', path: '/app/appointments', pharmacyOnly: true },
  { key: 'eye_prescriptions', icon: Glasses, label: 'Optometry', path: '/app/optometry', pharmacyOnly: true },
  { key: 'age_verifications', icon: ShieldCheck, label: 'Age Verifications', path: '/app/age-verifications', barOnly: true },
  { key: 'bar_tabs', icon: Wine, label: 'Bar Mode', path: '/app/bar-tabs', barOnly: true },
  { key: 'wholesale', icon: Boxes, label: 'Wholesale', path: '/app/wholesale', wholesaleOnly: true },
  {
    key: 'warehouse', icon: WarehouseIcon, label: 'Warehouse', wholesaleOnly: true,
    children: [
      { key: 'wh_locations', icon: MapPin, label: 'Bays & Locations', path: '/app/warehouse/locations', wholesaleOnly: true },
      { key: 'wh_fleet', icon: Truck, label: 'Fleet & Forklifts', path: '/app/warehouse/fleet', wholesaleOnly: true },
      { key: 'wh_drivers', icon: IdCard, label: 'Drivers', path: '/app/warehouse/drivers', wholesaleOnly: true },
      { key: 'wh_gate', icon: DoorOpen, label: 'Gate Log', path: '/app/warehouse/gate', wholesaleOnly: true },
      { key: 'wh_sheq', icon: ShieldCheck, label: 'SHEQ & Housekeeping', path: '/app/warehouse/sheq', wholesaleOnly: true },
      { key: 'wh_timesheets', icon: Clock, label: 'Timesheets', path: '/app/warehouse/timesheets', wholesaleOnly: true },
      { key: 'wh_issues', icon: CupSoda, label: 'Staff Issues', path: '/app/warehouse/issues', wholesaleOnly: true },
      { key: 'wh_units', icon: Layers, label: 'Pallets & Crates', path: '/app/warehouse/units', wholesaleOnly: true },
    ],
  },
  { key: 'transactions', icon: Receipt, label: 'Transactions', path: '/app/transactions' },
  { key: 'petty_cash', icon: PiggyBank, label: 'Petty Cash & Expenses', path: '/app/petty-cash' },
  { key: 'refund_audit', icon: ShieldAlert, label: 'Refund Auditing', path: '/app/refund-audit' },
  { key: 'security', icon: DoorOpen, label: 'Security', path: '/app/security' },
  { key: 'discount_reviews', icon: Percent, label: 'Discount Reviews', path: '/app/discount-reviews' },
  { key: 'reports', icon: BarChart3, label: 'Reports', path: '/app/reports' },
  { key: 'insights', icon: Sparkles, label: 'AI Insights', path: '/app/insights', addonFeature: 'ai_insights', addonTitle: 'AI Insights is an optional add-on, request it in Settings' },
  { key: 'staff', icon: Users, label: 'Staff Management', path: '/app/staff' },
  { key: 'tasks', icon: ListTodo, label: 'Tasks', path: '/app/tasks' },
  { key: 'branches', icon: Store, label: 'Branches', path: '/app/branches' },
  { key: 'fiscalisation', icon: Cpu, label: 'Fiscalisation', path: '/app/fiscalisation', addonFeature: 'fiscalisation', addonTitle: 'ZIMRA Fiscalisation is an optional add-on, request it in Settings' },
  { key: 'payments', icon: CreditCard, label: 'Payments', path: '/app/payments' },
  {
    key: 'accounting_erp', icon: Calculator, label: 'Accounting & ERP',
    addonFeature: 'accounting_erp', addonTitle: 'Accounting & ERP is an optional add-on, request it in Settings',
    children: [
      { key: 'hr', icon: BriefcaseBusiness, label: 'HR & Payroll', path: '/app/hr' },
      { key: 'customers', icon: Users, label: 'Customers', path: '/app/customers' },
      { key: 'statements', icon: FileBarChart, label: 'Statements', path: '/app/statements' },
      { key: 'accounting', icon: Landmark, label: 'Accounting', path: '/app/accounting' },
    ],
  },
  { key: 'desktop', icon: Monitor, label: 'Desktop App', path: '/app/desktop' },
  { key: 'settings', icon: Settings, label: 'Settings', path: '/app/settings' },
  { key: 'configurations', icon: SlidersHorizontal, label: 'Configurations', path: '/app/configurations' },
]

const MODE_FLAG = {
  restaurant: 'restaurantOnly',
  workshop: 'workshopOnly',
  manufacturing: 'manufacturingOnly',
  pharmacy: 'pharmacyOnly',
  bar: 'barOnly',
  hardware: 'hardwareOnly',
  wholesale: 'wholesaleOnly',
}
const MODE_GATED_FLAGS = Object.values(MODE_FLAG)
const FLAG_TO_MODE = Object.fromEntries(Object.entries(MODE_FLAG).map(([m, f]) => [f, m]))

// Per-mode sidebar layouts: a bar and a pharmacy aren't retail shops with
// extra pages -- their nav should read like their own product. Each layout
// reorders + groups the SAME item objects after role/permission/mode
// filtering, so gating is untouched; anything a layout doesn't mention is
// appended at the end instead of silently vanishing. Entries are item keys,
// { key, label } relabels, or { label, icon, children: [keys] } groups
// (rendered as collapsible parents, same shape as accounting_erp).
// Add-on-gated items (insights/fiscalisation/accounting_erp) must stay
// top-level in a layout -- the locked ADD-ON state only renders there.
const MODE_NAV_LAYOUTS = {
  pharmacy: [
    'dashboard',
    'pos',
    { label: 'Dispensary', icon: Pill, children: ['prescriptions', 'controlled_substances', 'eye_prescriptions', 'appointments'] },
    { label: 'Doctors & Insurers', icon: Stethoscope, children: ['doctors', 'insurers'] },
    { label: 'Stock', icon: Package, children: ['inventory', 'stock_take', 'stock_writeoffs', 'reorder'] },
    { label: 'Sales & Money', icon: BadgeDollarSign, children: ['orders', 'sales', 'transactions', 'cash_up', 'petty_cash', 'invoicing'] },
    'requests',
    'reports',
    'insights',
    'fiscalisation',
    'payments',
    { label: 'Oversight', icon: ShieldAlert, children: ['refund_audit', 'discount_reviews', 'security'] },
    'accounting_erp',
    { label: 'Administration', icon: SlidersHorizontal, children: ['staff', 'tasks', 'branches', 'desktop', 'settings', 'configurations'] },
  ],
  // Bottle store / bar / nightclub / liquor store: the door and the tabs
  // are the job, stock follows, then the money trail.
  bar: [
    'dashboard',
    'pos',
    { key: 'bar_tabs', label: 'Tabs' },
    'age_verifications',
    { label: 'Stock', icon: Package, children: ['inventory', 'stock_take', 'stock_writeoffs', 'reorder'] },
    { label: 'Sales & Money', icon: BadgeDollarSign, children: ['orders', 'sales', 'transactions', 'cash_up', 'petty_cash', 'invoicing'] },
    'requests',
    'reports',
    'insights',
    'fiscalisation',
    'payments',
    { label: 'Oversight', icon: ShieldAlert, children: ['refund_audit', 'discount_reviews', 'security'] },
    'accounting_erp',
    { label: 'Administration', icon: SlidersHorizontal, children: ['staff', 'tasks', 'branches', 'desktop', 'settings', 'configurations'] },
  ],
  // Wholesale is a different business, not retail with packs: lead with
  // the trade pipeline (accounts -> counter -> orders -> sales), the
  // warehouse is the operational core, stock and the money trail follow.
  // 'requests' (approvals inbox) lives in Oversight here.
  wholesale: [
    'dashboard',
    { key: 'wholesale', label: 'Trade Accounts' },
    { key: 'pos', label: 'Trade Counter' },
    'orders',
    'sales',
    'warehouse',
    { label: 'Stock', icon: Package, children: ['inventory', 'stock_take', 'stock_writeoffs', 'reorder'] },
    { label: 'Money', icon: BadgeDollarSign, children: ['transactions', 'cash_up', 'petty_cash', 'invoicing'] },
    'reports',
    'insights',
    'accounting_erp',
    'fiscalisation',
    'payments',
    { label: 'Oversight', icon: ShieldAlert, children: ['requests', 'refund_audit', 'discount_reviews', 'security'] },
    { label: 'Administration', icon: SlidersHorizontal, children: ['staff', 'tasks', 'branches', 'desktop', 'settings', 'configurations'] },
  ],
}

// The mode a nav key requires, if it's mode-gated at all -- used by
// RequireNav so a direct URL can't open a mode page the sidebar hides.
export function navRequiredMode(navKey) {
  const item = ALL_NAV_ITEMS.flatMap(i => i.children || [i]).find(i => i.key === navKey)
  const gate = item && MODE_GATED_FLAGS.find(f => item[f])
  return gate ? FLAG_TO_MODE[gate] : null
}

// Exactly the filter Sidebar.jsx applies: role/custom permission keys,
// then mode gating; a group survives only if it still has children.
export function visibleNavItems(role, permissions, posMode) {
  const allowedKeys = navKeysForUser(role, permissions)
  const requiredFlag = MODE_FLAG[posMode]
  const visible = ALL_NAV_ITEMS.map((item) => {
    if (!item.children) return item
    // Children get the same role-permission AND mode gating as top-level
    // items -- without the mode check a wholesale-gated child would leak
    // into every mode's sidebar (the wh_* keys sit in role defaults).
    const children = item.children.filter((c) => {
      if (!allowedKeys.includes(c.key)) return false
      const gate = MODE_GATED_FLAGS.find((f) => c[f])
      return !gate || gate === requiredFlag
    })
    return children.length ? { ...item, children } : null
  }).filter((item) => {
    if (!item) return false
    if (item.children) return true
    if (!allowedKeys.includes(item.key)) return false
    const gate = MODE_GATED_FLAGS.find((f) => item[f])
    return !gate || gate === requiredFlag
  })

  const layout = MODE_NAV_LAYOUTS[posMode]
  if (!layout) return visible

  const byKey = new Map()
  for (const item of visible) {
    byKey.set(item.key, item)
    if (item.children) for (const c of item.children) byKey.set(c.key, c)
  }
  const placed = new Set()
  const markPlaced = (item) => {
    placed.add(item.key)
    if (item.children) item.children.forEach((c) => placed.add(c.key))
  }
  const take = (key) => {
    const it = byKey.get(key)
    if (it && !placed.has(key)) { markPlaced(it); return it }
    return null
  }

  const out = []
  for (const entry of layout) {
    if (typeof entry === 'string') {
      const it = take(entry)
      if (it) out.push(it)
    } else if (entry.key) {
      const it = take(entry.key)
      if (it) out.push(entry.label ? { ...it, label: entry.label } : it)
    } else {
      const kids = entry.children.map(take).filter(Boolean)
      if (kids.length) {
        out.push({ key: `grp_${entry.label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, icon: entry.icon, label: entry.label, children: kids })
      }
    }
  }
  // Safety net: anything the layout forgot keeps its slot at the end.
  for (const item of visible) {
    if (!placed.has(item.key)) { out.push(item); markPlaced(item) }
  }
  return out
}

// The same list flattened to the order a user reads the sidebar: a group's
// children slot in where the group sits. `features` is tenants.features --
// locked add-on pages are dropped so the tour never explains a page the
// account can't open.
export function flattenNavItems(items, features = {}) {
  return items.flatMap((item) => {
    if (item.children) {
      if (item.addonFeature && features?.[item.addonFeature] !== true) return []
      return item.children
    }
    if (item.addonFeature && features?.[item.addonFeature] !== true) return []
    return [item]
  })
}
