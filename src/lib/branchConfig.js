// Config-driven branch management, every knob a site can carry lives in
// this catalog: the Branch Configuration Template (tenants.branch_template)
// provides the base values and each branch's settings jsonb overrides only
// what differs. Effective value = template ⊕ overrides.
export const BRANCH_CONFIG_FIELDS = [
  { key: 'tax_rate', label: 'Tax rate %', type: 'number', placeholder: 'inherit tenant rate' },
  { key: 'currency', label: 'Currency', type: 'text', placeholder: 'e.g. USD' },
  { key: 'receipt_footer', label: 'Receipt footer line', type: 'text', placeholder: 'Thank you, shop again' },
  { key: 'low_stock_threshold', label: 'Low-stock alert at', type: 'number', placeholder: 'units' },
  { key: 'opens_at', label: 'Opens', type: 'time' },
  { key: 'closes_at', label: 'Closes', type: 'time' },
  { key: 'manager_phone', label: 'Branch manager phone', type: 'text', placeholder: '+263…' },
  { key: 'accepts_cash', label: 'Accepts cash', type: 'toggle' },
  { key: 'accepts_ecocash', label: 'Accepts EcoCash', type: 'toggle' },
  { key: 'accepts_card', label: 'Accepts card', type: 'toggle' },
]
