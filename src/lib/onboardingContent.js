import { visibleNavItems, flattenNavItems } from '@/lib/navItems'

// Plain-English, one-bite explanations for every sidebar feature. Keys match
// ALL_NAV_ITEMS (incl. group children). The tour only ever shows entries the
// signed-in user can actually see, so a cashier never hears about pages that
// aren't theirs. Keep blurbs short and verb-first: what you DO there.
const FEATURE_INFO = {
  dashboard:           { title: 'Dashboard',            blurb: "Your business at a glance — today's sales, best sellers, low stock and alerts. Start your day here." },
  requests:            { title: 'Requests',             blurb: 'Things waiting on you — approvals, new branches, staff asks. Check it when the dot appears.' },
  pos:                 { title: 'POS (Point of Sale)',  blurb: 'The till. Ring up items, take payment, print or WhatsApp the receipt. This is where sales happen.' },
  inventory:           { title: 'Inventory',            blurb: 'Every product you sell — prices, barcodes, stock counts. Add or edit items here.' },
  stock_take:          { title: 'Stock Take',           blurb: 'Count what\'s physically on the shelf and compare it to what the system thinks. Catches shrinkage.' },
  reorder:             { title: 'Reorder Suggestions',  blurb: 'What\'s running low and how much to buy, worked out from your sales and stock levels.' },
  cash_up:             { title: 'Cash-Up',              blurb: 'End-of-day till count. Enter what\'s in the drawer and it\'s checked against what should be there.' },
  orders:              { title: 'Orders',               blurb: 'Every order — pending, cooking, ready, done. Track status, view details, re-print receipts.' },
  sales:               { title: 'Sales',                blurb: 'A clean list of completed sales. See what sold, when, and for how much — with your own or everyone\'s numbers depending on your access.' },
  kitchen:             { title: 'Kitchen Display',      blurb: 'The kitchen\'s live order board. Orders appear here the moment they\'re rung up — bump them as they\'re cooked.' },
  job_cards:           { title: 'Job Cards',            blurb: 'Open a card for each repair or service job — parts, labour, status — until the customer collects.' },
  vehicle_registry:    { title: 'Vehicle Registry',     blurb: 'Customer vehicles on file — plates, models, service history. Links cars to their job cards.' },
  mechanics:           { title: 'Mechanics',            blurb: 'Your technicians and which jobs they\'re on. Assign work and see who\'s busy.' },
  quotations:          { title: 'Quotations',           blurb: 'Price a job before the customer commits. Send the quote; convert it to a sale when they say yes.' },
  invoicing:           { title: 'Invoicing',            blurb: 'Bill a customer formally — invoice, payment terms, balance tracking — for account and credit sales.' },
  production:          { title: 'Production',           blurb: 'Turn raw materials into finished stock. Record a run and ingredient stock drops while finished goods rise.' },
  equipment_rental:    { title: 'Equipment Rental',     blurb: 'Tools and equipment out on hire — who has what, daily rates, and what\'s overdue back.' },
  prescriptions:       { title: 'Prescriptions',        blurb: 'Prescriptions on file and what was dispensed against each. Required record-keeping for pharmacy work.' },
  doctors:             { title: 'Doctors',              blurb: 'The prescribers your pharmacy deals with — registration details kept for prescription records.' },
  insurers:            { title: 'Insurers',             blurb: 'Medical aid schemes and member claims — track what\'s owed to you by each insurer.' },
  controlled_substances: { title: 'Controlled Substances', blurb: 'The statutory log for scheduled medicines — every dispense recorded, as the law requires.' },
  appointments:        { title: 'Appointments',         blurb: 'Bookings calendar — consultations, fittings, collections. Schedule and track each visit.' },
  eye_prescriptions:   { title: 'Optometry',            blurb: 'Eye-test results on file per customer — sphere, cylinder, axis — so repeat orders are quick.' },
  age_verifications:   { title: 'Age Verifications',    blurb: 'The compliance log for age-restricted sales — who checked ID, when, and for which sale.' },
  bar_tabs:            { title: 'Bar Mode',             blurb: 'Open tabs, door cover charges, happy-hour pricing — the pub and nightclub toolkit.' },
  wholesale:           { title: 'Wholesale',            blurb: 'Bulk trade — pack sizes, trade pricing, and customers who buy on account.' },
  transactions:        { title: 'Transactions',         blurb: 'Every money movement with full audit — voids and refunds need approval chains here.' },
  petty_cash:          { title: 'Petty Cash',           blurb: 'Small cash out of the drawer — milk, airtime, a delivery fee. Log it so the till reconciles.' },
  refund_audit:        { title: 'Refund Auditing',      blurb: 'A closer look at money going back out — who refunded what, and whether it checks out.' },
  security:            { title: 'Security',             blurb: 'Drawer opens, logins, and unusual events — the activity trail for the till.' },
  discount_reviews:    { title: 'Discount Reviews',     blurb: 'Discounts staff gave at the till, queued for a second pair of eyes before they\'re final.' },
  reports:             { title: 'Reports',              blurb: 'The numbers that matter — sales by day, product, staff member. Export them for your books.' },
  insights:            { title: 'AI Insights',          blurb: 'Patterns you\'d miss — what\'s selling together, when you\'re busiest, what to push next. An add-on.' },
  staff:               { title: 'Staff Management',     blurb: 'Your team — add people, set their roles, and decide exactly which features each one can touch.' },
  tasks:               { title: 'Tasks',                blurb: 'To-dos for you or assigned to staff — restock shelf 3, call supplier, clean the freezer.' },
  branches:            { title: 'Branches',             blurb: 'Your locations. Add a shop, move stock between them, see each one\'s numbers.' },
  fiscalisation:       { title: 'Fiscalisation',        blurb: 'Your ZIMRA fiscal device — every sale signed and reported, the QR on each receipt. An add-on.' },
  payments:            { title: 'Payments',             blurb: 'How customers pay you — Paynow, Stripe, EcoCash-linked checkout. Connect your merchant details.' },
  hr:                  { title: 'HR & Payroll',         blurb: 'Staff records, leave, and pay runs — the people admin behind the till staff.' },
  customers:           { title: 'Customers',            blurb: 'Your customer list — balances, account terms, and who owes you what.' },
  statements:          { title: 'Statements',           blurb: 'Customer statements — what each account holder bought, paid, and still owes.' },
  accounting:          { title: 'Accounting',           blurb: 'The books — income, expenses, ledgers. Where every sale lands for your accountant.' },
  desktop:             { title: 'Desktop App',          blurb: 'The installed Windows version — faster printing, works with the shop even offline.' },
  settings:            { title: 'Settings',             blurb: 'Your business setup — receipt details, currency, add-ons, integrations, subscription.' },
  configurations:      { title: 'Configurations',       blurb: 'How the till behaves — pricing rules, taxes, modes, approvals. Changes here can wait for review.' },
}

// One-line role framing for the welcome step — what this account is FOR.
const ROLE_INTRO = {
  vendor:         'You run the whole business from here — every feature is yours.',
  shop_manager:   'You manage day-to-day operations — most of the back office is yours.',
  supervisor:     'You oversee the floor — sales, approvals and day-end checks.',
  cashier:        'Your world is the till — sell fast, count honestly, and you\'re golden.',
  shop_assistant: 'You help on the floor — sell, count stock, keep things moving.',
  tech_support:   'You see the reports and records needed to support this business.',
  admin:          'You have oversight across the tenant app.',
  super_admin:    'You have full oversight across the tenant app.',
}

/**
 * The tour for a specific signed-in user: welcome → one step per sidebar
 * feature they can actually open (same visibility rules as the sidebar) →
 * a closing step. Practice mode and first login both use this — the role
 * scoping is inherent to which steps get generated.
 */
export function buildOnboardingSteps({ role, permissions, posMode, features, userName }) {
  const visible = flattenNavItems(visibleNavItems(role, permissions, posMode), features)
  const featureSteps = visible
    .map((item) => {
      const info = FEATURE_INFO[item.key]
      if (!info) return null
      return { key: item.key, icon: item.icon, title: info.title, blurb: info.blurb, menuLabel: item.label }
    })
    .filter(Boolean)

  return [
    {
      key: '__welcome',
      title: `Welcome${userName ? `, ${userName.split(' ')[0]}` : ''}!`,
      blurb: `${ROLE_INTRO[role] || 'Here\'s what your account can do.'} This is a quick tour — one small step per feature, about a minute total.`,
      note: 'This in-app tour is free and replayable. Prefer a person? Physical, in-person onboarding with our team is a paid service ($30).',
      isIntro: true,
      stepCount: featureSteps.length,
    },
    ...featureSteps,
    {
      key: '__done',
      title: "That's the whole toolkit",
      blurb: 'Re-run this tour any time from Onboarding Practice at the bottom of the menu — it\'s free. If you\'d rather have a person set you up in-store, physical onboarding is a paid service ($30), ask your vendor or our team.',
      isOutro: true,
    },
  ]
}
