// Granular staff permissions (supabase/migrations/1788500000).
//
// users.permissions / app_users.permissions hold a JSONB array of these
// keys; NULL means "follow the role defaults" (NAV_PERMISSIONS /
// NAV_BY_ROLE), so existing accounts are untouched until an owner picks
// custom permissions for a specific staff member.
//
// Each entry: { key, label, group, nav? } — `nav` maps the permission to
// the sidebar page it unlocks; permissions without `nav` are action-level
// (they gate a button/feature inside a page, not page access itself).
import { NAV_PERMISSIONS, NAV_KEY_TO_PATH } from '@/stores/authStore'

export const PERMISSION_GROUPS = [
  {
    group: 'Point of Sale',
    perms: [
      { key: 'pos.view',            label: 'Open POS',                    nav: 'pos' },
      { key: 'pos.sell',            label: 'Ring up sales' },
      { key: 'pos.discount',        label: 'Apply discounts' },
      { key: 'pos.void',            label: 'Void sales' },
      { key: 'pos.refund',          label: 'Process refunds' },
      { key: 'pos.park',            label: 'Park / resume sales' },
      { key: 'pos.drawer',          label: 'Open cash drawer' },
      { key: 'pos.receipt_print',   label: 'Print receipts' },
      { key: 'pos.receipt_whatsapp',label: 'Send WhatsApp receipts' },
    ],
  },
  {
    group: 'Inventory & Stock',
    perms: [
      { key: 'inventory.view',      label: 'View inventory',              nav: 'inventory' },
      { key: 'inventory.create',    label: 'Add products' },
      { key: 'inventory.edit',      label: 'Edit products' },
      { key: 'inventory.delete',    label: 'Delete products' },
      { key: 'inventory.adjust',    label: 'Adjust stock quantities' },
      { key: 'inventory.import',    label: 'Bulk import' },
      { key: 'inventory.export',    label: 'Export stock data' },
      { key: 'stock_take.view',     label: 'Open Stock Take',             nav: 'stock_take' },
      { key: 'stock_take.perform',  label: 'Run stock counts' },
      { key: 'stock_writeoffs.view',   label: 'Open Stock Write-Offs',    nav: 'stock_writeoffs' },
      { key: 'stock_writeoffs.manage', label: 'Record write-offs & manage claims' },
      { key: 'reorder.view',        label: 'Open Reorder / purchasing',   nav: 'reorder' },
      { key: 'reorder.manage',      label: 'Create & receive orders' },
    ],
  },
  {
    group: 'Orders & Service',
    perms: [
      { key: 'orders.view',         label: 'View orders',                 nav: 'orders' },
      { key: 'orders.manage',       label: 'Update order status' },
      // Staff with just sales.view see only their own sales; view_all is
      // the explicit "let this person see everyone's" grant, manage adds
      // the vendor-level row actions (re-print, delete).
      { key: 'sales.view',          label: 'View sales',                  nav: 'sales' },
      { key: 'sales.view_all',      label: 'See every staff member\'s sales' },
      { key: 'sales.manage',        label: 'Re-print & delete sales' },
      { key: 'bar_tabs.view',       label: 'Bar Mode (tabs, door, happy hour)', nav: 'bar_tabs' },
      { key: 'kitchen.view',        label: 'Kitchen display',             nav: 'kitchen' },
      { key: 'job_cards.view',      label: 'Job cards',                   nav: 'job_cards' },
      { key: 'job_cards.manage',    label: 'Create & close job cards' },
      { key: 'vehicle_registry.view', label: 'Vehicle registry',          nav: 'vehicle_registry' },
      { key: 'mechanics.view',      label: 'Mechanics',                   nav: 'mechanics' },
      { key: 'production.view',     label: 'Production runs',             nav: 'production' },
      { key: 'production.manage',   label: 'Manage production' },
      { key: 'equipment_rental.view', label: 'Equipment rental',          nav: 'equipment_rental' },
      { key: 'equipment_rental.manage', label: 'Manage rentals' },
      { key: 'tasks.view',          label: 'View tasks',                  nav: 'tasks' },
      { key: 'tasks.assign',        label: 'Assign tasks' },
    ],
  },
  {
    group: 'Clinical & Pharmacy',
    perms: [
      { key: 'prescriptions.view',        label: 'View prescriptions',        nav: 'prescriptions' },
      { key: 'prescriptions.dispense',    label: 'Dispense medication' },
      { key: 'doctors.view',              label: 'Doctors',                   nav: 'doctors' },
      { key: 'doctors.manage',            label: 'Manage doctors' },
      { key: 'insurers.view',             label: 'Insurers',                  nav: 'insurers' },
      { key: 'insurers.manage',           label: 'Manage insurers' },
      { key: 'controlled_substances.view', label: 'Controlled substances log', nav: 'controlled_substances' },
      { key: 'controlled_substances.dispense', label: 'Dispense controlled substances' },
      { key: 'appointments.view',         label: 'Appointments',              nav: 'appointments' },
      { key: 'appointments.manage',       label: 'Manage appointments' },
      { key: 'eye_prescriptions.view',    label: 'Optometry / eye prescriptions', nav: 'eye_prescriptions' },
      { key: 'age_verifications.view',    label: 'Age verification log',      nav: 'age_verifications' },
    ],
  },
  {
    group: 'Money & Records',
    perms: [
      { key: 'transactions.view',   label: 'View transactions',           nav: 'transactions' },
      { key: 'transactions.export', label: 'Export transactions' },
      { key: 'petty_cash.view',     label: 'Petty cash',                  nav: 'petty_cash' },
      { key: 'refund_audit.view',   label: 'Refund audit',                nav: 'refund_audit' },
      { key: 'cash_up.view',        label: 'Open Cash-Up',                nav: 'cash_up' },
      { key: 'cash_up.perform',     label: 'Run cash-ups' },
      { key: 'discount_reviews.view', label: 'Discount reviews',          nav: 'discount_reviews' },
      { key: 'discount_reviews.approve', label: 'Approve discounts' },
      { key: 'security.view',       label: 'Security / drawer events',    nav: 'security' },
      { key: 'payments.view',       label: 'View payments config',        nav: 'payments' },
      { key: 'payments.configure',  label: 'Configure payment gateways' },
    ],
  },
  {
    group: 'Customers & Billing',
    perms: [
      { key: 'customers.view',      label: 'View customers',              nav: 'customers' },
      { key: 'customers.manage',    label: 'Edit customers' },
      { key: 'wholesale.view',      label: 'Wholesale (price lists & trade accounts)', nav: 'wholesale' },
      { key: 'wholesale.manage',    label: 'Manage price lists & record payments' },
      { key: 'warehouse.view',      label: 'Open Warehouse module',       nav: ['warehouse', 'wh_locations', 'wh_fleet', 'wh_drivers', 'wh_gate', 'wh_sheq', 'wh_timesheets', 'wh_issues', 'wh_units'] },
      { key: 'warehouse.manage',    label: 'Manage warehouse operations' },
      { key: 'statements.view',     label: 'Customer statements',         nav: 'statements' },
      { key: 'quotations.view',     label: 'Quotations',                  nav: 'quotations' },
      { key: 'invoicing.view',      label: 'Invoices',                    nav: 'invoicing' },
      { key: 'invoicing.create',    label: 'Create & edit documents' },
      { key: 'invoicing.delete',    label: 'Delete documents' },
      { key: 'invoicing.record_payment', label: 'Record invoice payments' },
      { key: 'invoicing.fiscalise', label: 'Fiscalise invoices' },
    ],
  },
  {
    group: 'Reports & Insights',
    perms: [
      { key: 'reports.view',        label: 'View reports',                nav: 'reports' },
      { key: 'reports.export',      label: 'Export reports' },
      { key: 'insights.view',       label: 'AI Insights',                 nav: 'insights' },
    ],
  },
  {
    group: 'People & Branches',
    perms: [
      { key: 'staff.view',          label: 'View staff list',             nav: 'staff' },
      { key: 'staff.manage',        label: 'Add / edit / remove staff' },
      { key: 'staff.shifts',        label: 'Manage shift roster' },
      { key: 'staff.permissions',   label: 'Assign staff permissions' },
      { key: 'hr.view',             label: 'View HR',                     nav: 'hr' },
      { key: 'hr.manage',           label: 'Manage HR records' },
      { key: 'hr.payroll',          label: 'Run payroll' },
      { key: 'branches.view',       label: 'View branches',               nav: 'branches' },
      { key: 'branches.manage',     label: 'Create & configure branches' },
    ],
  },
  {
    group: 'Compliance & Admin',
    perms: [
      { key: 'dashboard.view',      label: 'Dashboard',                   nav: 'dashboard' },
      { key: 'fiscalisation.view',  label: 'View ZIMRA fiscal',           nav: 'fiscalisation' },
      { key: 'fiscalisation.manage', label: 'Manage fiscal device & days' },
      { key: 'accounting.view',     label: 'View accounting',             nav: 'accounting' },
      { key: 'accounting.manage',   label: 'Manage accounting entries' },
      { key: 'desktop.view',        label: 'Desktop app page',            nav: 'desktop' },
      { key: 'requests.view',       label: 'View pending changes',        nav: 'requests' },
      { key: 'requests.approve',    label: 'Approve / reject changes' },
      { key: 'settings.view',       label: 'Open Settings',               nav: 'settings' },
      { key: 'settings.general',    label: 'Edit general settings' },
      { key: 'settings.receipts',   label: 'Receipts & printer config' },
      { key: 'settings.integrations', label: 'Integrations & add-ons' },
      { key: 'settings.billing',    label: 'Billing & subscription' },
      { key: 'settings.security',   label: 'Security settings' },
      { key: 'settings.whitelabel', label: 'White-label branding' },
      { key: 'configurations.view', label: 'Open Configurations',        nav: 'configurations' },
    ],
  },
]

// Platform staff permissions (app_users) — same model, admin-portal keys.
// super_admin ignores this list entirely (unrestricted).
export const ADMIN_PERMISSION_GROUPS = [
  {
    group: 'Operations',
    perms: [
      { key: 'admin.dashboard',    label: 'Admin dashboard',         path: '/admin/dashboard' },
      { key: 'admin.marketing',    label: 'Marketing database',      path: '/admin/marketing' },
      { key: 'admin.users',        label: 'User management',         path: '/admin/users' },
      { key: 'admin.support',      label: 'Support tickets',         path: '/admin/support' },
      { key: 'admin.notifications', label: 'Notifications',          path: '/admin/notifications' },
    ],
  },
  {
    group: 'Tenant Requests',
    perms: [
      { key: 'admin.fiscal_requests',   label: 'Fiscal requests',        path: '/admin/fiscal-requests' },
      { key: 'admin.branch_requests',   label: 'Branch requests',        path: '/admin/branch-requests' },
      { key: 'admin.erp_requests',      label: 'Accounting & ERP',       path: '/admin/accounting-erp-requests' },
      { key: 'admin.vat_requests',      label: 'VAT requests',           path: '/admin/vat-requests' },
      { key: 'admin.ai_requests',       label: 'AI Insights requests',   path: '/admin/ai-insights-requests' },
    ],
  },
  {
    group: 'Communications & Reports',
    perms: [
      { key: 'admin.announcements', label: 'Send announcements',     path: '/admin/announcements' },
      { key: 'admin.versions',      label: 'Version tracker',        path: '/admin/versions' },
      { key: 'admin.pricing',       label: 'Announcement popup',     path: '/admin/pricing' },
      { key: 'admin.reports',       label: 'Reports (view only)',    path: '/admin/reports' },
      { key: 'admin.profile',       label: 'Profile settings',       path: '/admin/profile' },
    ],
  },
]

export const ALL_PERMISSION_KEYS = new Set(
  PERMISSION_GROUPS.flatMap((g) => g.perms.map((p) => p.key))
)

/**
 * Effective nav keys for a tenant user. `permissions` null/undefined =
 * role defaults; an array (even empty) replaces them entirely — the
 * owner picked the exact access set. Guaranteed non-empty so the app
 * always has somewhere to land.
 */
export function navKeysForUser(role, permissions) {
  if (!Array.isArray(permissions)) {
    return NAV_PERMISSIONS[role] || NAV_PERMISSIONS.vendor
  }
  const granted = new Set(permissions)
  const navOrder = Object.keys(NAV_KEY_TO_PATH)
  const keys = navOrder.filter((navKey) =>
    PERMISSION_GROUPS.some((g) => g.perms.some((p) => {
      // p.nav can be a single key or an array -- one permission like
      // warehouse.view grants the whole module's sidebar sections.
      const targets = Array.isArray(p.nav) ? p.nav : [p.nav]
      return targets.includes(navKey) && granted.has(p.key)
    }))
  )
  return keys.length > 0 ? keys : ['dashboard']
}

/** Admin portal paths an app_user may see (null = role defaults). */
export function adminPathsForUser(role, permissions) {
  if (role === 'super_admin' || !Array.isArray(permissions)) return null
  const granted = new Set(permissions)
  return new Set(
    ADMIN_PERMISSION_GROUPS.flatMap((g) =>
      g.perms.filter((p) => granted.has(p.key)).map((p) => p.path)
    )
  )
}

/**
 * The permission keys a role's nav defaults imply — used to pre-check the
 * editor when a member has no custom set. A page-level perm is implied if
 * its nav key is in the role's list; an action-level perm is implied when
 * any page in its group is (role access today is page-granular).
 */
export function roleDefaultPermissions(role) {
  const navs = new Set(NAV_PERMISSIONS[role] || NAV_PERMISSIONS.vendor)
  return PERMISSION_GROUPS.flatMap((g) => {
    const groupOpen = g.perms.some((p) => p.nav && navs.has(p.nav))
    return g.perms.filter((p) => (p.nav ? navs.has(p.nav) : groupOpen)).map((p) => p.key)
  })
}

/** Same for platform staff: implied by the role's sidebar paths. */
export function adminRoleDefaultPermissions(role, rolePaths) {
  const paths = new Set(rolePaths)
  return ADMIN_PERMISSION_GROUPS.flatMap((g) =>
    g.perms.filter((p) => paths.has(p.path)).map((p) => p.key)
  )
}
