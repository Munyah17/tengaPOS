// Wholesale Mode ops page — the distribution layer's two halves:
//   PRICE LISTS: named trade price books ("Retailers", "Distributors") —
//     a customer assigned one pays list prices at the till; per-row unit
//     and pack prices override independently (blank = keep catalogue).
//   TRADE ACCOUNTS: who owes what — unpaid/partial orders per customer
//     plus the payment ledger; payments allocate oldest-first server-side
//     (record_customer_payment) so balances can never disagree with the
//     order flags.
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Boxes, BookCopy, HandCoins, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import Button from '@/components/common/Button'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchProducts } from '@/lib/dataLayer'
import {
  fetchPriceLists, savePriceList, deletePriceList,
  fetchWholesaleAccounts, recordCustomerPayment,
} from '@/lib/db'
import { formatCurrency, formatDateTime } from '@/utils/formatters'
import { PAYMENT_METHODS } from '@/utils/constants'
import toast from 'react-hot-toast'

const MANAGER_ROLES = ['vendor', 'shop_manager', 'supervisor']
const BLANK_LIST = { id: null, name: '', description: '', items: [] }
const BLANK_ITEM = { product_id: '', price: '', pack_price: '' }

export default function Wholesale() {
  const { tenant, branch, role } = useAuthStore()
  const canManage = MANAGER_ROLES.includes(role)
  const [section, setSection] = useState('lists') // 'lists' | 'accounts'
  const [lists, setLists] = useState([])
  const [accounts, setAccounts] = useState(null)
  const [products, setProducts] = useState([])
  const [loading, setLoading] = useState(true)
  const [listForm, setListForm] = useState(null)
  const [savingList, setSavingList] = useState(false)
  const [expandedCustomer, setExpandedCustomer] = useState(null)
  const [payForm, setPayForm] = useState(null) // {customer, amount, method, note}
  const [savingPay, setSavingPay] = useState(false)

  const fmt = (n) => formatCurrency(n, tenant?.currency)

  const load = () => {
    if (!tenant?.id) return
    setLoading(true)
    Promise.all([fetchPriceLists(tenant.id), fetchWholesaleAccounts(tenant.id)])
      .then(([l, a]) => { setLists(l); setAccounts(a) })
      .catch((err) => toast.error(err.message || 'Failed to load wholesale data'))
      .finally(() => setLoading(false))
  }
  useEffect(() => {
    if (!tenant?.id) return
    let cancelled = false
    Promise.all([fetchPriceLists(tenant.id), fetchWholesaleAccounts(tenant.id)])
      .then(([l, a]) => { if (!cancelled) { setLists(l); setAccounts(a) } })
      .catch((err) => { if (!cancelled) toast.error(err.message || 'Failed to load wholesale data') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [tenant?.id])
  useEffect(() => {
    if (tenant?.id) fetchProducts(tenant.id).then(setProducts).catch(() => {})
  }, [tenant?.id])

  const productName = (id) => products.find((p) => p.id === id)?.name || '—'

  const saveList = async (e) => {
    e.preventDefault()
    if (!listForm.name.trim()) { toast.error('Name the price list'); return }
    setSavingList(true)
    try {
      await savePriceList(tenant.id, listForm)
      toast.success('Price list saved')
      setListForm(null)
      load()
    } catch (err) {
      toast.error(err.message || 'Failed to save price list')
    } finally {
      setSavingList(false)
    }
  }

  const removeList = async (l) => {
    if (!window.confirm(`Delete the "${l.name}" price list? Customers on it revert to catalogue prices.`)) return
    try {
      await deletePriceList(l.id)
      toast.success('Price list deleted')
      load()
    } catch (err) {
      toast.error(err.message || 'Failed to delete')
    }
  }

  const recordPayment = async (e) => {
    e.preventDefault()
    const amount = Number(payForm.amount)
    if (!amount || amount <= 0) { toast.error('Enter an amount greater than zero'); return }
    setSavingPay(true)
    try {
      const res = await recordCustomerPayment(tenant.id, payForm.customer.id, {
        amount, method: payForm.method, note: payForm.note, branchId: branch?.id || null,
      })
      toast.success(
        res.unallocated > 0
          ? `Payment recorded — ${fmt(res.unallocated)} is in credit on their account`
          : 'Payment recorded and allocated to their oldest balances',
      )
      setPayForm(null)
      load()
    } catch (err) {
      toast.error(err.message || 'Failed to record payment')
    } finally {
      setSavingPay(false)
    }
  }

  const accountRows = useMemo(() => {
    if (!accounts) return []
    return accounts.customers
      .map((c) => ({
        ...c,
        balance: accounts.balanceOf(c.id),
        orders: accounts.unpaidByCustomer[c.id] || [],
        listName: lists.find((l) => l.id === c.price_list_id)?.name || null,
      }))
      .filter((c) => c.orders.length > 0 || c.price_list_id || c.credit_limit != null)
      .sort((a, b) => b.balance - a.balance)
  }, [accounts, lists])

  const paymentsFor = (customerId) =>
    (accounts?.payments || []).filter((p) => p.customer_id === customerId)

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900 dark:text-white">
            <Boxes className="h-5 w-5 text-sky-600" /> Wholesale
          </h1>
          <p className="text-sm text-slate-500">Trade price lists and customer accounts — sell bulk, collect later.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-xl border border-slate-200 p-0.5 dark:border-slate-700">
            {[['lists', 'Price Lists', BookCopy], ['accounts', 'Trade Accounts', HandCoins]].map(([key, label, Icon]) => (
              <button
                key={key}
                onClick={() => setSection(key)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold ${section === key ? 'bg-sky-600 text-white' : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'}`}
              >
                <Icon className="h-3.5 w-3.5" /> {label}
              </button>
            ))}
          </div>
          <button onClick={load} className="rounded-xl border border-slate-200 bg-white p-2 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {section === 'lists' && canManage && (
            <Button variant="primary" onClick={() => setListForm({ ...BLANK_LIST })}>
              <Plus className="h-4 w-4" /> New list
            </Button>
          )}
        </div>
      </div>

      {/* ─── Price lists ─── */}
      {section === 'lists' && (
        lists.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center dark:border-slate-700">
            <BookCopy className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 font-semibold text-slate-700 dark:text-slate-300">No price lists yet</p>
            <p className="mt-1 text-sm text-slate-500">
              Create a book like "Retailers" or "Distributors", set per-product prices, then assign it to a customer on the Customers page — their sales auto-price from it at the till.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {lists.map((l) => (
              <div key={l.id} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-bold text-slate-900 dark:text-white">{l.name}</p>
                    {l.description && <p className="mt-0.5 text-xs text-slate-500">{l.description}</p>}
                  </div>
                  {canManage && (
                    <div className="flex gap-1">
                      <button
                        onClick={() => setListForm({
                          id: l.id, name: l.name, description: l.description || '',
                          items: (l.price_list_items || []).map((i) => ({
                            product_id: i.product_id,
                            price: i.price ?? '',
                            pack_price: i.pack_price ?? '',
                          })),
                        })}
                        className="rounded-lg bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700 hover:bg-sky-100 dark:bg-sky-950/40 dark:text-sky-300"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => removeList(l)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  {(l.price_list_items || []).length} priced product{(l.price_list_items || []).length === 1 ? '' : 's'}
                  {' · '}
                  {(accounts?.customers || []).filter((c) => c.price_list_id === l.id).length} customer{(accounts?.customers || []).filter((c) => c.price_list_id === l.id).length === 1 ? '' : 's'} on it
                </p>
                <div className="mt-2 space-y-1">
                  {(l.price_list_items || []).slice(0, 4).map((i) => (
                    <div key={i.id} className="flex justify-between text-xs">
                      <span className="text-slate-600 dark:text-slate-300">{productName(i.product_id)}</span>
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {i.price != null && fmt(i.price)}
                        {i.price != null && i.pack_price != null && ' · '}
                        {i.pack_price != null && `${fmt(i.pack_price)}/pack`}
                      </span>
                    </div>
                  ))}
                  {(l.price_list_items || []).length > 4 && (
                    <p className="text-xs text-slate-400">+{(l.price_list_items || []).length - 4} more…</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {/* ─── Trade accounts ─── */}
      {section === 'accounts' && (
        accountRows.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center dark:border-slate-700">
            <HandCoins className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 font-semibold text-slate-700 dark:text-slate-300">No trade accounts yet</p>
            <p className="mt-1 text-sm text-slate-500">
              Give a customer a price list or credit limit on the Customers page, or sell "On Account" at the POS — their balance lands here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Price list</th>
                  <th className="px-4 py-3 text-right">Credit limit</th>
                  <th className="px-4 py-3 text-right">Outstanding</th>
                  <th className="px-4 py-3 text-right">Open orders</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {accountRows.map((c) => (
                  <Fragment key={c.id}>
                    <tr
                      onClick={() => setExpandedCustomer(expandedCustomer === c.id ? null : c.id)}
                      className="cursor-pointer border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                    >
                      <td className="px-4 py-3">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white">{c.name}</p>
                        <p className="text-xs text-slate-400">{c.phone || '—'}</p>
                      </td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-300">{c.listName || '—'}</td>
                      <td className="px-4 py-3 text-right text-sm text-slate-600 dark:text-slate-300">
                        {c.credit_limit != null ? fmt(c.credit_limit) : 'No limit'}
                      </td>
                      <td className={`px-4 py-3 text-right text-sm font-bold ${c.balance > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white'}`}>
                        {fmt(c.balance)}
                      </td>
                      <td className="px-4 py-3 text-right text-sm text-slate-600 dark:text-slate-300">{c.orders.length}</td>
                      <td className="px-4 py-3 text-right">
                        {canManage && c.balance > 0 && (
                          <button
                            onClick={(e) => { e.stopPropagation(); setPayForm({ customer: c, amount: String(c.balance.toFixed(2)), method: 'cash', note: '' }) }}
                            className="rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-700"
                          >
                            Record payment
                          </button>
                        )}
                      </td>
                    </tr>
                    {expandedCustomer === c.id && (
                      <tr className="border-b border-slate-100 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-800/30">
                        <td colSpan={6} className="px-4 py-3">
                          <div className="grid gap-4 sm:grid-cols-2">
                            <div>
                              <p className="mb-1.5 text-xs font-semibold uppercase text-slate-500">Open orders</p>
                              {c.orders.length === 0 ? (
                                <p className="text-xs text-slate-400">Nothing outstanding.</p>
                              ) : c.orders.map((o) => (
                                <div key={o.id} className="flex items-center justify-between rounded-lg bg-white px-3 py-2 text-sm dark:bg-slate-900">
                                  <span className="text-slate-600 dark:text-slate-300">
                                    {o.order_no} · {formatDateTime(o.created_at)}
                                    <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${o.payment_status === 'partial' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' : 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'}`}>
                                      {o.payment_status}
                                    </span>
                                  </span>
                                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                                    {fmt(o.total - o.amount_paid)} <span className="font-normal text-slate-400">of {fmt(o.total)}</span>
                                  </span>
                                </div>
                              ))}
                            </div>
                            <div>
                              <p className="mb-1.5 text-xs font-semibold uppercase text-slate-500">Payments</p>
                              {paymentsFor(c.id).length === 0 ? (
                                <p className="text-xs text-slate-400">No payments yet.</p>
                              ) : paymentsFor(c.id).slice(0, 8).map((p) => (
                                <div key={p.id} className="flex items-center justify-between rounded-lg bg-white px-3 py-2 text-sm dark:bg-slate-900">
                                  <span className="text-slate-600 dark:text-slate-300">
                                    {formatDateTime(p.paid_at)} · {p.method}{p.users?.name ? ` · ${p.users.name}` : ''}
                                  </span>
                                  <span className="text-xs font-semibold text-green-600 dark:text-green-400">+{fmt(p.amount)}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {/* ─── Price list editor ─── */}
      <Modal isOpen={!!listForm} onClose={() => setListForm(null)} title={listForm?.id ? 'Edit price list' : 'New price list'}>
        {listForm && (
          <form onSubmit={saveList} className="space-y-4">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Name</label>
              <input
                value={listForm.name}
                onChange={(e) => setListForm((f) => ({ ...f, name: e.target.value }))}
                placeholder='e.g. "Retailers", "Distributors", "Tuckshops"'
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Description <span className="font-normal text-slate-400">(optional)</span></label>
              <input
                value={listForm.description}
                onChange={(e) => setListForm((f) => ({ ...f, description: e.target.value }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
                  Priced products <span className="text-xs font-normal text-slate-400">— blank keeps the catalogue price</span>
                </span>
                <button
                  type="button"
                  onClick={() => setListForm((f) => ({ ...f, items: [...f.items, { ...BLANK_ITEM }] }))}
                  className="rounded-lg bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700 hover:bg-sky-100 dark:bg-sky-950/40 dark:text-sky-300"
                >
                  + Product
                </button>
              </div>
              <div className="space-y-2">
                {listForm.items.map((row, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <select
                      value={row.product_id}
                      onChange={(e) => setListForm((f) => ({ ...f, items: f.items.map((r, idx) => idx === i ? { ...r, product_id: e.target.value } : r) }))}
                      className="flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      <option value="">Product…</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <input
                      type="number" min="0" step="0.01" value={row.price} placeholder="Unit"
                      title="Price per unit (blank = catalogue)"
                      onChange={(e) => setListForm((f) => ({ ...f, items: f.items.map((r, idx) => idx === i ? { ...r, price: e.target.value } : r) }))}
                      className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-right text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <input
                      type="number" min="0" step="0.01" value={row.pack_price} placeholder="Pack"
                      title="Price per pack/case (blank = product's pack price)"
                      onChange={(e) => setListForm((f) => ({ ...f, items: f.items.map((r, idx) => idx === i ? { ...r, pack_price: e.target.value } : r) }))}
                      className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-right text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setListForm((f) => ({ ...f, items: f.items.filter((_, idx) => idx !== i) }))}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ))}
                {listForm.items.length === 0 && (
                  <p className="text-xs text-slate-400">No overrides yet — a list with no rows prices everything at catalogue.</p>
                )}
              </div>
            </div>
            <Button type="submit" variant="primary" disabled={savingList} className="w-full justify-center">
              {savingList ? 'Saving…' : 'Save price list'}
            </Button>
          </form>
        )}
      </Modal>

      {/* ─── Record payment ─── */}
      <Modal isOpen={!!payForm} onClose={() => setPayForm(null)} title="Record account payment">
        {payForm && (
          <form onSubmit={recordPayment} className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              <span className="font-semibold">{payForm.customer.name}</span> owes{' '}
              <span className="font-bold text-amber-600 dark:text-amber-400">{fmt(payForm.customer.balance)}</span>.
              Payments allocate to their oldest open orders first.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Amount</label>
                <input
                  type="number" min="0.01" step="0.01" value={payForm.amount} required
                  onChange={(e) => setPayForm((f) => ({ ...f, amount: e.target.value }))}
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Method</label>
                <select
                  value={payForm.method}
                  onChange={(e) => setPayForm((f) => ({ ...f, method: e.target.value }))}
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  {PAYMENT_METHODS.slice(0, 6).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Note <span className="font-normal text-slate-400">(optional)</span></label>
              <input
                value={payForm.note}
                onChange={(e) => setPayForm((f) => ({ ...f, note: e.target.value }))}
                placeholder="e.g. EcoCash ref 9XK2…"
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <Button type="submit" variant="primary" disabled={savingPay} className="w-full justify-center">
              {savingPay ? 'Recording…' : 'Record payment'}
            </Button>
          </form>
        )}
      </Modal>
    </div>
  )
}
