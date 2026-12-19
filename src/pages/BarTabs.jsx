// Bar Mode: Tabs / Door Charge / Happy Hour.
//
// - Tabs are server-side (bar_tabs + bar_tab_items) so every till sees the
//   same open tabs; table_no groups tabs into tables for table service.
// - Close-to-pay runs the tab through the normal process_checkout path with
//   client_ref = tab.id — the sale is idempotent (retries never double-bill),
//   stock/fiscal/receipts behave exactly like a POS checkout.
// - Door charge rings the tenant's is_entry_fee service product; headcount
//   counts entry-fee line quantities on today's completed orders.
// - Happy hour rules reprice server-side inside process_checkout; the
//   display math here mirrors it via priceTabItems.
import { useState, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Wine, Plus, Minus, X, DoorOpen, Clock, ReceiptText, Trash2, Users, Repeat, Crown, Recycle, GitMerge, ArrowRightLeft } from 'lucide-react'
import Button from '@/components/common/Button'
import ZimraReceipt from '@/components/common/ZimraReceipt'
import SplitTender from '@/components/common/SplitTender'
import { splitError } from '@/lib/splitTender'
import { useAuthStore } from '@/stores/authStore'
import { PAYMENT_METHODS } from '@/utils/constants'
import { formatCurrency, formatDateTime, generateReceiptNumber } from '@/utils/formatters'
import { fetchProducts, saveCheckout } from '@/lib/dataLayer'
import {
  fetchBarTabs, createBarTab, updateBarTab, addBarTabItem, updateBarTabItemQty, removeBarTabItem,
  voidBarTab, closeBarTab, fetchHappyHourRules, saveHappyHourRule, deleteHappyHourRule,
  fetchEntryFeeProducts, fetchDoorHeadcount, findOrCreateCustomer,
  fetchEmptiesReturns, recordEmptiesReturn, fetchDepositsHeld,
  mergeBarTabs,
} from '@/lib/db'
import { BottlesSection, KegsSection, CompsSection, CloakroomSection, IncidentsSection, VenueSection, CapacityBar, GuestListPanel } from '@/components/bar/BarOpsSections'
import { submitFiscalReceipt } from '@/lib/fiscalSubmit'
import { setHappyHourRules, priceTabItems, ruleActiveNow } from '@/lib/happyHour'
import { generateUUID } from '@/lib/uuid'
import toast from 'react-hot-toast'

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MANAGER_ROLES = ['vendor', 'shop_manager', 'supervisor']

// Tonight's door count starts at the last noon — a bar "night" crosses
// midnight, so a calendar-day boundary would reset the count mid-shift.
function tonightStart() {
  const d = new Date()
  if (d.getHours() < 12) d.setDate(d.getDate() - 1)
  d.setHours(12, 0, 0, 0)
  return d.toISOString()
}

export default function BarTabs() {
  const { tenant, user, branch, role } = useAuthStore()
  const queryClient = useQueryClient()
  const canManageRules = MANAGER_ROLES.includes(role)

  const [section, setSection] = useState('tabs') // 'tabs' | 'door' | 'bottles' | 'kegs' | 'comps' | 'cloakroom' | 'incidents' | 'happy_hour' | 'empties' | 'venue'
  const [newTabName, setNewTabName] = useState('')
  const [newTabTable, setNewTabTable] = useState('')
  const [newTabPhone, setNewTabPhone] = useState('')
  const [newTabVip, setNewTabVip] = useState(false)
  const [newTabLimit, setNewTabLimit] = useState('')
  const [mergePicker, setMergePicker] = useState(null) // tab to merge FROM
  const [merging, setMerging] = useState(false)
  const [addPicker, setAddPicker] = useState(null) // tab object
  const [pickerSearch, setPickerSearch] = useState('')
  const [closePicker, setClosePicker] = useState(null) // tab object
  const [payMethod, setPayMethod] = useState('cash')
  const [splitLegs, setSplitLegs] = useState(null) // null | [{method, amount}]
  const [closing, setClosing] = useState(false)
  const [receiptData, setReceiptData] = useState(null)
  const [doorQty, setDoorQty] = useState(1)
  const [doorProduct, setDoorProduct] = useState('')
  const [doorBusy, setDoorBusy] = useState(false)
  const [ruleForm, setRuleForm] = useState(null) // null | rule object (editing or new)
  const [retForm, setRetForm] = useState({ productId: '', qty: 1, notes: '' })
  const [retBusy, setRetBusy] = useState(false)

  const vatActive = tenant?.features?.vat === true && tenant?.vat_enabled !== false
  const vatRate = tenant?.vat_rate ?? 15.5
  const fmt = (n) => formatCurrency(n, tenant?.currency)

  const tabsQuery = useQuery({
    queryKey: ['barTabs', tenant?.id, branch?.id],
    queryFn: () => fetchBarTabs(tenant.id, branch?.id),
    enabled: !!tenant?.id,
    refetchInterval: 30000, // multi-till: another station may top up a tab
  })
  const tabs = useMemo(() => tabsQuery.data || [], [tabsQuery.data])

  const productsQuery = useQuery({
    queryKey: ['products', tenant?.id],
    queryFn: () => fetchProducts(tenant.id),
    enabled: !!tenant?.id,
    staleTime: 30000,
  })
  const products = useMemo(() => productsQuery.data || [], [productsQuery.data])
  const productsById = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products])

  const rulesQuery = useQuery({
    queryKey: ['happyHourRules', tenant?.id],
    queryFn: async () => {
      const rules = await fetchHappyHourRules(tenant.id)
      setHappyHourRules(rules) // keeps POS client repricing in sync too
      return rules
    },
    enabled: !!tenant?.id,
    staleTime: 30000,
  })
  const rules = rulesQuery.data || []

  const doorProductsQuery = useQuery({
    queryKey: ['entryFeeProducts', tenant?.id, branch?.id],
    queryFn: () => fetchEntryFeeProducts(tenant.id, branch?.id),
    enabled: !!tenant?.id && section === 'door',
  })
  const doorProducts = doorProductsQuery.data || []
  const selectedDoorProduct = doorProducts.find((p) => p.id === doorProduct) || doorProducts[0] || null

  const headcountQuery = useQuery({
    queryKey: ['doorHeadcount', tenant?.id, branch?.id],
    queryFn: () => fetchDoorHeadcount(tenant.id, branch?.id, tonightStart()),
    enabled: !!tenant?.id && section === 'door',
    refetchInterval: 60000,
  })

  const emptiesQuery = useQuery({
    queryKey: ['emptiesReturns', tenant?.id, branch?.id],
    queryFn: () => fetchEmptiesReturns(tenant.id, branch?.id),
    enabled: !!tenant?.id && section === 'empties',
  })
  const depositsHeldQuery = useQuery({
    queryKey: ['depositsHeld', tenant?.id, branch?.id],
    queryFn: () => fetchDepositsHeld(tenant.id, branch?.id),
    enabled: !!tenant?.id && section === 'empties',
    refetchInterval: 60000,
  })
  const depositProducts = useMemo(
    () => products.filter((p) => p.is_active !== false && Number(p.deposit_amount) > 0),
    [products],
  )

  const categories = useMemo(() => {
    const seen = new Map()
    for (const p of products) if (p.category_id) seen.set(p.category_id, p.category || 'Uncategorised')
    return [...seen.entries()].map(([id, name]) => ({ id, name }))
  }, [products])

  // Tabs grouped by table for table service: named tables first, then the
  // unassigned "Bar / Counter" group.
  const tabGroups = useMemo(() => {
    const groups = new Map()
    for (const t of tabs) {
      const key = t.table_no?.trim() || ''
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(t)
    }
    return [...groups.entries()].sort(([a], [b]) => {
      if (!a) return 1
      if (!b) return -1
      return a.localeCompare(b, undefined, { numeric: true })
    })
  }, [tabs])

  const tabTotals = (tab) =>
    priceTabItems(tab.bar_tab_items || [], productsById, {
      vatEnabled: vatActive, vatRate, branchId: branch?.id, vip: tab.is_vip === true,
    })

  const openTab = async () => {
    const name = newTabName.trim()
    if (!name) return toast.error('Give the tab a name — patron or party')
    try {
      // A phone makes it a named credit tab: find-or-create the customer so
      // repeat regulars accumulate on one record instead of name-strings.
      const phone = newTabPhone.trim() || null
      const customerId = (phone || name) ? await findOrCreateCustomer(tenant.id, { name, phone }) : null
      await createBarTab(tenant.id, {
        branchId: branch?.id, name, tableNo: newTabTable.trim() || null, userId: user?.id,
        customerId, customerPhone: phone, isVip: newTabVip, spendLimit: newTabLimit,
      })
      setNewTabName(''); setNewTabTable(''); setNewTabPhone(''); setNewTabVip(false); setNewTabLimit('')
      queryClient.invalidateQueries({ queryKey: ['barTabs'] })
    } catch (e) {
      toast.error(e.message || 'Could not open tab')
    }
  }

  // Speed round: one tap re-rings the whole tab — the bartender's
  // "same again" button.
  const repeatRound = async (tab) => {
    const items = tab.bar_tab_items || []
    if (items.length === 0) return
    try {
      for (const item of items) {
        await updateBarTabItemQty(item.id, Number(item.qty) + 1)
      }
      queryClient.invalidateQueries({ queryKey: ['barTabs'] })
    } catch (e) {
      toast.error(e.message || 'Could not repeat the round')
    }
  }

  const addToTab = async (tab, product) => {
    try {
      const existing = (tab.bar_tab_items || []).find((i) => i.product_id === product.id)
      if (existing) {
        await updateBarTabItemQty(existing.id, Number(existing.qty) + 1)
      } else {
        await addBarTabItem(tenant.id, { tabId: tab.id, productId: product.id, name: product.name, qty: 1, userId: user?.id })
      }
      queryClient.invalidateQueries({ queryKey: ['barTabs'] })
    } catch (e) {
      toast.error(e.message || 'Could not add item')
    }
  }

  const bumpItem = async (item, delta) => {
    const qty = Number(item.qty) + delta
    try {
      if (qty <= 0) await removeBarTabItem(item.id)
      else await updateBarTabItemQty(item.id, qty)
      queryClient.invalidateQueries({ queryKey: ['barTabs'] })
    } catch (e) {
      toast.error(e.message || 'Could not update item')
    }
  }

  // The whole point of client_ref = tab.id: a retried close (network blip
  // mid-submit) resolves to the same order server-side instead of charging
  // the patron twice.
  const closeTab = async (tab) => {
    if (closing) return
    const priced = tabTotals(tab)
    if (priced.lines.length === 0) {
      toast.error('Tab is empty — void it instead')
      return
    }
    if (splitLegs) {
      const err = splitError(splitLegs, priced.total)
      if (err) return toast.error(err)
    }
    setClosing(true)
    try {
      const cartItems = priced.lines.map((l) => ({
        id: l.product_id, name: l.name, sku: l.product?.sku || null,
        price: l.unitPrice, quantity: Number(l.qty),
        deposit_amount: l.deposit,
      }))
      const payments = splitLegs
        ? splitLegs.filter((l) => Number(l.amount) > 0).map((l) => ({ method: l.method, amount: Number(l.amount) }))
        : null
      const receiptNumber = generateReceiptNumber(tenant?.name, cartItems[0]?.name)
      const result = await saveCheckout({
        tenantId: tenant.id,
        branchId: branch?.id || null,
        userId: user?.id || null,
        cartItems,
        paymentMethod: payments ? 'split' : payMethod,
        payments,
        subtotal: priced.subtotal,
        tax: priced.tax,
        total: priced.total,
        posMode: 'bar',
        orderType: 'sale',
        receiptNo: receiptNumber,
        clientRef: tab.id,
        // is_vip is what tells process_checkout to resolve vip_price.
        customerDetails: { name: tab.name, phone: tab.customer_phone || null, is_vip: tab.is_vip === true },
      })
      const orderId = result.order?.id || null
      await closeBarTab(tab.id, orderId, user?.id)

      let fdmsQrUrl = null
      let fdmsGlobalNo = null
      try {
        const fdms = await submitFiscalReceipt({
          tenant, receiptNumber: result.receiptNo || receiptNumber,
          items: cartItems, subtotal: priced.subtotal, tax: priced.tax,
          total: priced.total, paymentMethod: payments ? 'split' : payMethod,
          payments, deposits: priced.deposits,
          vatEnabled: vatActive, vatRate, orderId,
        })
        if (fdms) {
          fdmsQrUrl = fdms.fdmsQrUrl
          fdmsGlobalNo = fdms.fdmsGlobalNo
          if (fdms.warning) toast(`Fiscalised locally, ZIMRA unreachable: ${fdms.warning}`, { duration: 5000 })
        }
      } catch (fiscalErr) {
        console.error('Fiscal submission failed after tab close:', fiscalErr)
        toast.error('Tab closed, but fiscal submission failed — flag this receipt for review', { duration: 6000 })
      }

      toast.success(`Tab "${tab.name}" closed — ${fmt(priced.total)}`)
      setClosePicker(null)
      queryClient.invalidateQueries({ queryKey: ['barTabs'] })
      setReceiptData({
        receiptNumber: result.receiptNo || receiptNumber,
        items: cartItems,
        subtotal: priced.subtotal, tax: priced.tax, total: priced.total,
        discountAmount: 0,
        deposits: priced.deposits,
        paymentMethod: payments ? 'split' : payMethod,
        date: new Date().toISOString(),
        cashier: user?.name || 'Cashier',
        fdmsQrUrl, fdmsGlobalNo,
        vatEnabled: vatActive, vatRate,
        currency: tenant?.currency,
        customerDetails: { name: tab.name },
      })
    } catch (e) {
      toast.error(e.message || 'Checkout failed — tab is still open')
    } finally {
      setClosing(false)
    }
  }

  const chargeDoor = async () => {
    if (!selectedDoorProduct) return toast.error('No entry-fee product — flag one in Inventory first')
    if (doorBusy) return
    setDoorBusy(true)
    try {
      const qty = Math.max(1, Math.floor(doorQty))
      const price = Number(selectedDoorProduct.price)
      const total = price * qty
      const tax = vatActive ? total * (vatRate / (100 + vatRate)) : 0
      const receiptNumber = generateReceiptNumber(tenant?.name, selectedDoorProduct.name)
      const result = await saveCheckout({
        tenantId: tenant.id,
        branchId: branch?.id || null,
        userId: user?.id || null,
        cartItems: [{ id: selectedDoorProduct.id, name: selectedDoorProduct.name, sku: selectedDoorProduct.sku, price, quantity: qty }],
        paymentMethod: payMethod,
        subtotal: total - tax,
        tax,
        total,
        posMode: 'bar',
        orderType: 'sale',
        receiptNo: receiptNumber,
        clientRef: generateUUID(),
      })
      try {
        const fdms = await submitFiscalReceipt({
          tenant, receiptNumber: result.receiptNo || receiptNumber,
          items: [{ name: selectedDoorProduct.name, price, quantity: qty }],
          subtotal: total - tax, tax, total, paymentMethod: payMethod,
          vatEnabled: vatActive, vatRate, orderId: result.order?.id || null,
        })
        if (fdms?.warning) toast(`Fiscalised locally, ZIMRA unreachable: ${fdms.warning}`, { duration: 5000 })
      } catch (fiscalErr) {
        console.error('Fiscal submission failed after door charge:', fiscalErr)
        toast.error('Charge saved, but fiscal submission failed — flag it for review', { duration: 6000 })
      }
      toast.success(`${qty} × ${selectedDoorProduct.name} — ${fmt(total)}`)
      setDoorQty(1)
      queryClient.invalidateQueries({ queryKey: ['doorHeadcount'] })
    } catch (e) {
      toast.error(e.message || 'Door charge failed')
    } finally {
      setDoorBusy(false)
    }
  }

  const saveRule = async () => {
    const f = ruleForm
    if (!f.start_time || !f.end_time) return toast.error('Set the window start and end times')
    if (f.price == null && f.discount_pct == null) return toast.error('Set a fixed price or a discount %')
    try {
      await saveHappyHourRule(tenant.id, f)
      setRuleForm(null)
      queryClient.invalidateQueries({ queryKey: ['happyHourRules'] })
      toast.success('Happy-hour rule saved')
    } catch (e) {
      toast.error(e.message || 'Could not save rule')
    }
  }

  const pickerProducts = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase()
    const active = products.filter((p) => p.is_active !== false && !p.is_entry_fee)
    if (!q) return active.slice(0, 40)
    return active.filter((p) =>
      p.name?.toLowerCase().includes(q) || p.sku?.toLowerCase().includes(q)
    ).slice(0, 40)
  }, [products, pickerSearch])

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900 dark:text-white">
            <Wine className="h-5 w-5 text-violet-600" /> Bar Mode
          </h1>
          <p className="text-sm text-slate-500">Tabs, door charge and happy-hour pricing.</p>
        </div>
        <div className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
          {[['tabs', 'Tabs'], ['door', 'Door'], ['bottles', 'Bottle Keep'], ['kegs', 'Kegs'], ['comps', 'Comps'], ['cloakroom', 'Cloakroom'], ['incidents', 'Incidents'], ['happy_hour', 'Happy Hour'], ['empties', 'Empties'], ['venue', 'Venue']].map(([key, label]) => (
            <button
              key={key}
              onClick={() => setSection(key)}
              className={`rounded-lg px-4 py-1.5 text-sm font-semibold ${
                section === key ? 'bg-violet-600 text-white' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* ─── Tabs ─── */}
      {section === 'tabs' && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <input
              value={newTabName}
              onChange={(e) => setNewTabName(e.target.value)}
              placeholder="Tab name (patron / party)"
              className="w-56 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <input
              value={newTabTable}
              onChange={(e) => setNewTabTable(e.target.value)}
              placeholder="Table (optional)"
              className="w-32 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <input
              value={newTabPhone}
              onChange={(e) => setNewTabPhone(e.target.value)}
              placeholder="Phone (credit tab)"
              className="w-40 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <input
              value={newTabLimit}
              onChange={(e) => setNewTabLimit(e.target.value)}
              type="number" min="0" step="0.01"
              placeholder="Spend cap $"
              title="Spend cap — card turns amber past 80%, red past the cap"
              className="w-28 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <label className="flex items-center gap-1.5 text-sm font-semibold text-slate-600 dark:text-slate-300" title="Member price list applies at close">
              <input type="checkbox" checked={newTabVip} onChange={(e) => setNewTabVip(e.target.checked)} className="h-4 w-4 rounded border-slate-300" />
              <Crown className="h-4 w-4 text-amber-500" /> VIP
            </label>
            <Button onClick={openTab} className="!bg-violet-600 hover:!bg-violet-700">
              <Plus className="h-4 w-4" /> Open Tab
            </Button>
          </div>
          <p className="-mt-2 mb-4 text-xs text-slate-400">A phone number turns a tab into a named credit tab — it stays open across days and shows on the patron's customer record.</p>

          {tabs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 py-16 text-center text-sm text-slate-400 dark:border-slate-700">
              No open tabs. Tabs are shared across tills — open one here or at any station.
            </div>
          ) : (
            tabGroups.map(([table, groupTabs]) => (
              <div key={table || '_counter'} className="mb-5">
                <h2 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                  {table ? `Table ${table}` : 'Bar / Counter'}
                </h2>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {groupTabs.map((tab) => {
                    const priced = tabTotals(tab)
                    const ageDays = Math.floor((Date.now() - new Date(tab.created_at).getTime()) / 86400000)
                    return (
                      <div key={tab.id} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                        <div className="mb-2 flex items-center justify-between">
                          <div className="min-w-0">
                            <p className="flex items-center gap-1.5 truncate text-sm font-bold text-slate-900 dark:text-white">
                              {tab.is_vip && <Crown className="h-3.5 w-3.5 flex-shrink-0 text-amber-500" />}
                              {tab.name}
                              <button
                                onClick={async () => {
                                  try { await updateBarTab(tab.id, { isVip: !tab.is_vip }); queryClient.invalidateQueries({ queryKey: ['barTabs'] }) }
                                  catch (e) { toast.error(e.message || 'Could not update tab') }
                                }}
                                title={tab.is_vip ? 'Remove member pricing' : 'Apply member pricing'}
                                className="flex-shrink-0 rounded p-0.5 text-slate-300 hover:text-amber-500"
                              >
                                <Crown className="h-3 w-3" />
                              </button>
                            </p>
                            <p className="text-xs text-slate-400">
                              opened {new Date(tab.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              {ageDays > 0 && (
                                <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 font-bold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                                  {ageDays}d open
                                </span>
                              )}
                              {tab.customer_phone && <span className="ml-1">· {tab.customer_phone}</span>}
                            </p>
                          </div>
                          <div className="text-right">
                            <span className="text-base font-extrabold text-violet-600 dark:text-violet-400">{fmt(priced.total)}</span>
                            {priced.deposits > 0 && (
                              <p className="text-[10px] font-semibold text-slate-400">incl. {fmt(priced.deposits)} deposits</p>
                            )}
                          </div>
                        </div>
                        {/* Spend cap: amber past 80%, red past the cap --
                            a prompt to check in with the table before the
                            next round, not a hard block. */}
                        {Number(tab.spend_limit) > 0 && (
                          <div className="mb-2">
                            <div className="flex items-center justify-between text-[10px] font-semibold">
                              <span className="text-slate-500">Cap {fmt(tab.spend_limit)}</span>
                              <span className={priced.total >= tab.spend_limit ? 'text-red-500' : priced.total >= tab.spend_limit * 0.8 ? 'text-amber-500' : 'text-violet-600'}>
                                {Math.round((priced.total / tab.spend_limit) * 100)}%
                              </span>
                            </div>
                            <div className="mt-0.5 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800">
                              <div className={`h-1.5 rounded-full ${priced.total >= tab.spend_limit ? 'bg-red-500' : priced.total >= tab.spend_limit * 0.8 ? 'bg-amber-500' : 'bg-violet-500'}`}
                                style={{ width: `${Math.min(100, (priced.total / tab.spend_limit) * 100)}%` }} />
                            </div>
                          </div>
                        )}
                        <div className="mb-3 max-h-36 space-y-1 overflow-y-auto">
                          {(tab.bar_tab_items || []).map((item) => {
                            const line = priced.lines.find((l) => l.id === item.id)
                            return (
                              <div key={item.id} className="flex items-center gap-2 text-sm">
                                <button onClick={() => bumpItem(item, -1)} className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><Minus className="h-3.5 w-3.5" /></button>
                                <span className="w-6 text-center font-semibold text-slate-700 dark:text-slate-300">{item.qty}</span>
                                <button onClick={() => bumpItem(item, 1)} className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><Plus className="h-3.5 w-3.5" /></button>
                                <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-300">{item.name}</span>
                                <span className="text-slate-500">{line ? fmt(line.lineTotal) : '—'}</span>
                              </div>
                            )
                          })}
                          {(tab.bar_tab_items || []).length === 0 && (
                            <p className="text-xs italic text-slate-400">No rounds yet</p>
                          )}
                        </div>
                        <div className="flex gap-2">
                          <Button size="sm" variant="secondary" onClick={() => { setAddPicker(tab); setPickerSearch('') }}>
                            <Plus className="h-3.5 w-3.5" /> Round
                          </Button>
                          <button
                            onClick={() => repeatRound(tab)}
                            disabled={(tab.bar_tab_items || []).length === 0}
                            title="Same again — doubles every line on the tab"
                            className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <Repeat className="h-3.5 w-3.5" />
                          </button>
                          <Button size="sm" onClick={() => { setClosePicker(tab); setPayMethod('cash'); setSplitLegs(null) }} className="!bg-violet-600 hover:!bg-violet-700">
                            <ReceiptText className="h-3.5 w-3.5" /> Close & Pay
                          </Button>
                          <button
                            onClick={() => setMergePicker(tab)}
                            title="Merge this tab into another"
                            className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <GitMerge className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={async () => {
                              const t = window.prompt('Move tab to table:', tab.table_no || '')
                              if (t === null) return
                              try { await updateBarTab(tab.id, { tableNo: t.trim() || null }); queryClient.invalidateQueries({ queryKey: ['barTabs'] }) }
                              catch (e) { toast.error(e.message || 'Could not move tab') }
                            }}
                            title="Move to another table"
                            className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <ArrowRightLeft className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={async () => {
                              if (!window.confirm(`Void tab "${tab.name}"? Items are discarded, nothing is charged.`)) return
                              try { await voidBarTab(tab.id); queryClient.invalidateQueries({ queryKey: ['barTabs'] }) }
                              catch (e) { toast.error(e.message || 'Could not void tab') }
                            }}
                            className="ml-auto rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
                            title="Void tab"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </>
      )}

      {/* ─── Door / Cover Charge ─── */}
      {section === 'door' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <DoorOpen className="h-4 w-4 text-violet-600" /> Cover / Door Charge
            </h2>
            {doorProducts.length === 0 ? (
              <p className="text-sm text-slate-500">
                No entry-fee product yet. In Inventory, create a service product
                (e.g. "Cover Charge") and tick <span className="font-semibold">Entry / door fee</span> —
                it skips stock and shows up here.
              </p>
            ) : (
              <>
                <label className="mb-1 block text-xs font-semibold text-slate-500">Fee product</label>
                <select
                  value={selectedDoorProduct?.id || ''}
                  onChange={(e) => setDoorProduct(e.target.value)}
                  className="mb-3 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  {doorProducts.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} — {fmt(p.price)}</option>
                  ))}
                </select>
                <label className="mb-1 block text-xs font-semibold text-slate-500">Heads</label>
                <div className="mb-3 flex items-center gap-3">
                  <button onClick={() => setDoorQty((q) => Math.max(1, q - 1))} className="rounded-lg border border-slate-200 p-2 dark:border-slate-700"><Minus className="h-4 w-4" /></button>
                  <span className="w-10 text-center text-lg font-extrabold text-slate-900 dark:text-white">{doorQty}</span>
                  <button onClick={() => setDoorQty((q) => q + 1)} className="rounded-lg border border-slate-200 p-2 dark:border-slate-700"><Plus className="h-4 w-4" /></button>
                  <span className="ml-auto text-sm font-bold text-slate-700 dark:text-slate-300">
                    {selectedDoorProduct ? fmt(selectedDoorProduct.price * doorQty) : ''}
                  </span>
                </div>
                <label className="mb-1 block text-xs font-semibold text-slate-500">Paid via</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                  className="mb-4 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  {PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
                <Button onClick={chargeDoor} disabled={doorBusy} className="w-full !bg-violet-600 hover:!bg-violet-700">
                  {doorBusy ? 'Charging…' : `Charge ${doorQty} head${doorQty !== 1 ? 's' : ''}`}
                </Button>
              </>
            )}
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <Users className="h-4 w-4 text-violet-600" /> Tonight's Door Count
            </h2>
            <p className="text-4xl font-extrabold text-violet-600 dark:text-violet-400">
              {headcountQuery.isLoading ? '…' : (headcountQuery.data ?? 0)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Entry-fee covers sold since {new Date(tonightStart()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} —
              the count rolls over at noon, not midnight, so a night that crosses 12 stays one count.
            </p>
            <CapacityBar tenant={tenant} headcount={headcountQuery.data} checkedInCount={0} />
          </div>
        </div>
      )}
      {section === 'door' && (
        <div className="mt-4">
          <GuestListPanel tenant={tenant} branch={branch} user={user} />
        </div>
      )}

      {/* ─── Nightclub ops: bottle keep, kegs, comps, cloakroom,
            incidents, venue settings (BarOpsSections.jsx) ─── */}
      {section === 'bottles' && <BottlesSection tenant={tenant} branch={branch} user={user} products={products} />}
      {section === 'kegs' && <KegsSection products={products} refetchProducts={() => productsQuery.refetch()} />}
      {section === 'comps' && <CompsSection tenant={tenant} branch={branch} user={user} products={products} fmt={fmt} />}
      {section === 'cloakroom' && <CloakroomSection tenant={tenant} branch={branch} user={user} fmt={fmt} />}
      {section === 'incidents' && <IncidentsSection tenant={tenant} branch={branch} user={user} />}
      {section === 'venue' && <VenueSection tenant={tenant} />}

      {/* ─── Empties / Deposits ─── */}
      {section === 'empties' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              {[
                ['Charged', depositsHeldQuery.data?.charged],
                ['Returned', depositsHeldQuery.data?.returned],
                ['Held', depositsHeldQuery.data?.held],
              ].map(([label, v]) => (
                <div key={label} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
                  <p className="mt-1 text-xl font-extrabold text-slate-900 dark:text-white">
                    {depositsHeldQuery.isLoading ? '…' : fmt(v ?? 0)}
                  </p>
                </div>
              ))}
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <Recycle className="h-4 w-4 text-violet-600" /> Record an empties return
              </h2>
              {depositProducts.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No products carry a deposit yet. In Inventory, set a
                  <span className="font-semibold"> bottle/crate deposit</span> on a product — it's charged
                  automatically at sale and refunded here on return.
                </p>
              ) : (
                <>
                  <label className="mb-1 block text-xs font-semibold text-slate-500">Product returned</label>
                  <select
                    value={retForm.productId}
                    onChange={(e) => setRetForm((f) => ({ ...f, productId: e.target.value }))}
                    className="mb-3 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  >
                    <option value="">Choose…</option>
                    {depositProducts.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} — {fmt(p.deposit_amount)}/unit</option>
                    ))}
                  </select>
                  <label className="mb-1 block text-xs font-semibold text-slate-500">Units back</label>
                  <div className="mb-3 flex items-center gap-3">
                    <button onClick={() => setRetForm((f) => ({ ...f, qty: Math.max(1, f.qty - 1) }))} className="rounded-lg border border-slate-200 p-2 dark:border-slate-700"><Minus className="h-4 w-4" /></button>
                    <span className="w-10 text-center text-lg font-extrabold text-slate-900 dark:text-white">{retForm.qty}</span>
                    <button onClick={() => setRetForm((f) => ({ ...f, qty: f.qty + 1 }))} className="rounded-lg border border-slate-200 p-2 dark:border-slate-700"><Plus className="h-4 w-4" /></button>
                    <span className="ml-auto text-sm font-bold text-slate-700 dark:text-slate-300">
                      {(() => {
                        const p = depositProducts.find((x) => x.id === retForm.productId)
                        return p ? fmt(Number(p.deposit_amount) * retForm.qty) : ''
                      })()}
                    </span>
                  </div>
                  <input
                    value={retForm.notes}
                    onChange={(e) => setRetForm((f) => ({ ...f, notes: e.target.value }))}
                    placeholder="Notes (optional — crate count, condition…)"
                    className="mb-3 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                  <Button
                    onClick={async () => {
                      const p = depositProducts.find((x) => x.id === retForm.productId)
                      if (!p) return toast.error('Pick the product being returned')
                      if (retBusy) return
                      setRetBusy(true)
                      try {
                        await recordEmptiesReturn(tenant.id, {
                          branchId: branch?.id, productId: p.id, productName: p.name,
                          qty: retForm.qty, unitDeposit: Number(p.deposit_amount),
                          notes: retForm.notes.trim() || null, userId: user?.id,
                        })
                        toast.success(`${retForm.qty} × ${p.name} returned — hand back ${fmt(Number(p.deposit_amount) * retForm.qty)}`)
                        setRetForm({ productId: '', qty: 1, notes: '' })
                        queryClient.invalidateQueries({ queryKey: ['emptiesReturns'] })
                        queryClient.invalidateQueries({ queryKey: ['depositsHeld'] })
                      } catch (e) {
                        toast.error(e.message || 'Could not record the return')
                      } finally {
                        setRetBusy(false)
                      }
                    }}
                    disabled={retBusy}
                    className="w-full !bg-violet-600 hover:!bg-violet-700"
                  >
                    {retBusy ? 'Saving…' : 'Refund deposit'}
                  </Button>
                </>
              )}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <h2 className="border-b border-slate-200 px-5 py-3 text-sm font-bold text-slate-900 dark:border-slate-800 dark:text-white">Recent returns</h2>
            <div className="max-h-96 overflow-y-auto">
              {(emptiesQuery.data || []).map((r) => (
                <div key={r.id} className="flex items-center justify-between border-b border-slate-100 px-5 py-2.5 text-sm last:border-0 dark:border-slate-800">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-800 dark:text-slate-200">{r.qty} × {r.product_name}</p>
                    <p className="text-xs text-slate-400">{formatDateTime(r.created_at)}{r.users?.name ? ` · ${r.users.name}` : ''}{r.notes ? ` · ${r.notes}` : ''}</p>
                  </div>
                  <span className="ml-3 flex-shrink-0 font-bold text-red-600 dark:text-red-400">-{fmt(r.amount)}</span>
                </div>
              ))}
              {(emptiesQuery.data || []).length === 0 && (
                <p className="py-10 text-center text-sm text-slate-400">No returns recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ─── Happy Hour ─── */}
      {section === 'happy_hour' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3">
            {rules.length === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-300 py-12 text-center text-sm text-slate-400 dark:border-slate-700">
                No happy-hour rules. While a rule's window is active, matching items reprice everywhere — POS and tab close — automatically.
              </div>
            )}
            {rules.map((r) => (
              <div key={r.id} className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    {r.name || 'Happy hour'}
                    {ruleActiveNow(r) && <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-violet-700 dark:bg-violet-950 dark:text-violet-300">Live now</span>}
                    {!r.is_active && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-500 dark:bg-slate-800">Off</span>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {r.product_id ? productsById[r.product_id]?.name || 'A product' : r.category_id ? `Category: ${categories.find((c) => c.id === r.category_id)?.name || r.category_id}` : 'Every item'}
                    {' · '}{r.start_time?.slice(0, 5)}–{r.end_time?.slice(0, 5)}
                    {' · '}{(r.days_of_week || []).map((d) => DAY_LABELS[d - 1]).join(' ')}
                    {' · '}{r.price != null ? `fixed ${fmt(r.price)}` : `${r.discount_pct}% off`}
                  </p>
                </div>
                {canManageRules && (
                  <>
                    <button onClick={() => setRuleForm({ ...r })} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/40">Edit</button>
                    <button
                      onClick={async () => {
                        if (!window.confirm('Delete this happy-hour rule?')) return
                        try { await deleteHappyHourRule(r.id); queryClient.invalidateQueries({ queryKey: ['happyHourRules'] }) }
                        catch (e) { toast.error(e.message || 'Could not delete') }
                      }}
                      className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <Clock className="h-4 w-4 text-violet-600" /> {ruleForm ? 'Edit rule' : 'New rule'}
            </h2>
            {!canManageRules ? (
              <p className="text-sm text-slate-500">Happy-hour rules are managed by a vendor or manager — they reprice sales server-side, so a staff-level rule write would be an unaudited discount grant.</p>
            ) : (
              <div className="space-y-3">
                <input
                  value={ruleForm?.name || ''}
                  onChange={(e) => setRuleForm({ ...(ruleForm || { days_of_week: [1,2,3,4,5,6,7], is_active: true }), name: e.target.value })}
                  placeholder="Name (e.g. Friday 5–7)"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={ruleForm?.product_id || ''}
                    onChange={(e) => setRuleForm({ ...(ruleForm || {}), product_id: e.target.value || null, category_id: null })}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  >
                    <option value="">Specific product…</option>
                    {products.filter((p) => p.is_active !== false).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <select
                    value={ruleForm?.category_id || ''}
                    onChange={(e) => setRuleForm({ ...(ruleForm || {}), category_id: e.target.value || null, product_id: null })}
                    disabled={!!ruleForm?.product_id}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  >
                    <option value="">{ruleForm?.product_id ? '—' : 'Category / all items'}</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                {!ruleForm?.product_id && !ruleForm?.category_id && (
                  <p className="text-xs text-slate-400">No product or category picked — the rule applies to every item.</p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-500">From</label>
                    <input type="time" value={ruleForm?.start_time?.slice(0, 5) || ''} onChange={(e) => setRuleForm({ ...(ruleForm || {}), start_time: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-500">To</label>
                    <input type="time" value={ruleForm?.end_time?.slice(0, 5) || ''} onChange={(e) => setRuleForm({ ...(ruleForm || {}), end_time: e.target.value })}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {DAY_LABELS.map((label, i) => {
                    const d = i + 1
                    const on = (ruleForm?.days_of_week || [1,2,3,4,5,6,7]).includes(d)
                    return (
                      <button
                        key={d}
                        onClick={() => {
                          const cur = ruleForm?.days_of_week || [1,2,3,4,5,6,7]
                          const next = on ? cur.filter((x) => x !== d) : [...cur, d].sort()
                          setRuleForm({ ...(ruleForm || {}), days_of_week: next.length ? next : cur })
                        }}
                        className={`rounded-lg px-2.5 py-1 text-xs font-bold ${on ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}`}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-500">Fixed price (optional)</label>
                    <input type="number" min="0" step="0.01" value={ruleForm?.price ?? ''} onChange={(e) => setRuleForm({ ...(ruleForm || {}), price: e.target.value === '' ? null : Number(e.target.value) })}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-500">…or % off</label>
                    <input type="number" min="1" max="99" step="1" value={ruleForm?.discount_pct ?? ''} onChange={(e) => setRuleForm({ ...(ruleForm || {}), discount_pct: e.target.value === '' ? null : Number(e.target.value) })}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                  <input type="checkbox" checked={ruleForm?.is_active !== false} onChange={(e) => setRuleForm({ ...(ruleForm || {}), is_active: e.target.checked })} />
                  Active
                </label>
                <div className="flex gap-2">
                  <Button onClick={saveRule} className="!bg-violet-600 hover:!bg-violet-700">
                    {ruleForm?.id ? 'Save changes' : 'Create rule'}
                  </Button>
                  {ruleForm && <Button variant="secondary" onClick={() => setRuleForm(null)}>Cancel</Button>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add-round product picker */}
      {/* Merge: fold this tab's items into another open tab, then void it */}
      {mergePicker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !merging && setMergePicker(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-4 dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Merge "{mergePicker.name}" into…</h3>
              <button onClick={() => setMergePicker(null)} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
            </div>
            <div className="max-h-72 overflow-y-auto">
              {tabs.filter((t) => t.id !== mergePicker.id).length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-400">No other open tabs.</p>
              ) : tabs.filter((t) => t.id !== mergePicker.id).map((t) => (
                <button
                  key={t.id}
                  disabled={merging}
                  onClick={async () => {
                    setMerging(true)
                    try {
                      await mergeBarTabs(mergePicker.id, t.id)
                      queryClient.invalidateQueries({ queryKey: ['barTabs'] })
                      setMergePicker(null)
                      toast.success(`Merged into ${t.name}`)
                    } catch (e) { toast.error(e.message || 'Merge failed') }
                    finally { setMerging(false) }
                  }}
                  className="flex w-full items-center justify-between border-b border-slate-100 px-2 py-2.5 text-left text-sm last:border-0 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-800 dark:hover:bg-slate-800"
                >
                  <span className="font-medium text-slate-800 dark:text-slate-200">{t.name}</span>
                  <span className="text-xs text-slate-400">{t.table_no ? `Table ${t.table_no}` : 'Counter'}</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-400">Every round on "{mergePicker.name}" moves across; the emptied tab is voided.</p>
          </div>
        </div>
      )}

      {addPicker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setAddPicker(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-4 dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Add a round — {addPicker.name}</h3>
              <button onClick={() => setAddPicker(null)} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
            </div>
            <input
              autoFocus
              value={pickerSearch}
              onChange={(e) => setPickerSearch(e.target.value)}
              placeholder="Search drinks…"
              className="mb-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <div className="max-h-80 overflow-y-auto">
              {pickerProducts.map((p) => (
                <button
                  key={p.id}
                  onClick={() => { addToTab(addPicker, p); toast.success(`${p.name} → ${addPicker.name}`) }}
                  className="flex w-full items-center justify-between border-b border-slate-100 px-2 py-2.5 text-left text-sm last:border-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800"
                >
                  <span className="min-w-0 truncate font-medium text-slate-800 dark:text-slate-200">{p.name}</span>
                  <span className="ml-3 flex-shrink-0 font-bold text-slate-900 dark:text-white">{fmt(p.price)}</span>
                </button>
              ))}
              {pickerProducts.length === 0 && <p className="py-8 text-center text-sm text-slate-400">No products match.</p>}
            </div>
          </div>
        </div>
      )}

      {/* Close & pay */}
      {closePicker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !closing && setClosePicker(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-1 flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
              {closePicker.is_vip && <Crown className="h-4 w-4 text-amber-500" />}
              Close tab — {closePicker.name}
            </h3>
            <p className="mb-1 text-2xl font-extrabold text-violet-600 dark:text-violet-400">{fmt(tabTotals(closePicker).total)}</p>
            {closePicker.is_vip && (
              <p className="mb-1 text-xs font-semibold text-amber-600 dark:text-amber-400">Member (VIP) prices applied</p>
            )}
            {tabTotals(closePicker).deposits > 0 && (
              <p className="mb-1 text-xs text-slate-500">includes {fmt(tabTotals(closePicker).deposits)} in returnable deposits</p>
            )}
            <div className="mb-4" />
            <div className="mb-2 flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-500">Payment method</label>
              <button
                onClick={() => setSplitLegs(splitLegs ? null : [{ method: 'cash', amount: '' }, { method: 'ecocash', amount: '' }])}
                className={`text-xs font-semibold ${splitLegs ? 'text-violet-600 dark:text-violet-400' : 'text-slate-500 hover:text-violet-600'}`}
              >
                {splitLegs ? 'Single payment' : 'Split the bill'}
              </button>
            </div>
            {splitLegs ? (
              <div className="mb-4">
                <SplitTender legs={splitLegs} onChange={setSplitLegs} total={tabTotals(closePicker).total} fmt={fmt} />
              </div>
            ) : (
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value)}
                className="mb-4 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            )}
            <div className="flex gap-2">
              <Button onClick={() => closeTab(closePicker)} disabled={closing} className="flex-1 !bg-violet-600 hover:!bg-violet-700">
                {closing ? 'Processing…' : 'Charge & close'}
              </Button>
              <Button variant="secondary" onClick={() => setClosePicker(null)} disabled={closing}>Back</Button>
            </div>
          </div>
        </div>
      )}

      {receiptData && (
        <ZimraReceipt receipt={receiptData} onClose={() => setReceiptData(null)} />
      )}
    </div>
  )
}
