import { useState, useEffect, useMemo } from 'react'
import { motion } from 'framer-motion'
import { Eye, X, Trash2, Loader2, Printer, ArrowUpDown } from 'lucide-react'
import ExportMenu from '@/components/common/ExportMenu'
import DateInput, { TimeField } from '@/components/common/DateInput'
import Modal from '@/components/common/Modal'
import ZimraReceipt from '@/components/common/ZimraReceipt'
import { formatCurrency, formatDateTime } from '@/utils/formatters'
import { combineDateAndTime } from '@/utils/dateRanges'
import { useAuthStore } from '@/stores/authStore'
import { fetchOrders, deleteOrder } from '@/lib/dataLayer'
import { supabase } from '@/lib/supabase'
import { loadWithOfflineCache } from '@/lib/offlineCache'
import { useDayFilter } from '@/hooks/useDayFilter'
import toast from 'react-hot-toast'

const PAYMENT_BADGE = {
  unpaid:  { label: 'On Account', bg: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400' },
  partial: { label: 'Part Paid',  bg: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-400' },
}

const exportColumns = [
  { header: 'Receipt #', key: 'id' },
  { header: 'Date', key: 'date' },
  { header: 'Served By', key: 'cashier' },
  { header: 'Customer', key: 'customer' },
  { header: 'Products', key: 'itemNames' },
  { header: 'Items', key: 'items' },
  { header: 'Payment', key: 'method' },
  { header: 'Total', key: 'total' },
]

const SALE_SORTS = {
  date:     { label: 'Date',      get: (s) => new Date(s.date).getTime() },
  receipt:  { label: 'Receipt #', get: (s) => String(s.id).toLowerCase() },
  cashier:  { label: 'Served by', get: (s) => String(s.cashier).toLowerCase() },
  customer: { label: 'Customer',  get: (s) => String(s.customer).toLowerCase() },
  items:    { label: 'Items',     get: (s) => s.items },
  total:    { label: 'Total',     get: (s) => s.total },
}

function sortRows(rows, key, dir) {
  const get = SALE_SORTS[key]?.get || SALE_SORTS.date.get
  return [...rows].sort((a, b) => {
    const va = get(a)
    const vb = get(b)
    const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))
    return dir === 'asc' ? cmp : -cmp
  })
}

// Payment method lives on transactions, not orders (process_checkout writes
// it there -- orders has no payment_method column). The sale-type row is the
// authoritative one; void/refund reversals share the order and carry their
// own placeholder methods ('void'/'refund') which must not win the lookup.
function saleMethod(order) {
  const txns = order.transactions || []
  return txns.find((t) => t.type === 'sale')?.method || txns[0]?.method || '-'
}

export default function Sales() {
  const { tenant, role, profile } = useAuthStore()
  const [rawOrders, setRawOrders] = useState([])
  const { dateFrom, dateTo, timeFrom, timeTo, setDateFrom, setDateTo, setTimeFrom, setTimeTo, resetToToday, isToday } = useDayFilter()
  const [viewSale, setViewSale] = useState(null)
  const [deletingId, setDeletingId] = useState(null)
  const [reprintReceipt, setReprintReceipt] = useState(null)
  const [sortKey, setSortKey] = useState('date')
  const [sortDir, setSortDir] = useState('desc')

  // Per-staff permission shape: NULL permissions array = role defaults, so
  // staff land here with "my sales only, view only". A vendor-granted
  // permissions set can add sales.view_all (see everyone) and/or
  // sales.manage (re-print/delete). Vendor always has the full picture.
  const granted = Array.isArray(profile?.permissions) ? new Set(profile.permissions) : null
  const canViewAll = role === 'vendor' || !!granted?.has('sales.view_all') || !!granted?.has('sales.manage')
  const canManage = role === 'vendor' || !!granted?.has('sales.manage')
  const scopedUserId = canViewAll ? null : profile?.id

  const fromISO = dateFrom ? combineDateAndTime(dateFrom, timeFrom, '00:00', 0).toISOString() : null
  const toISO = dateTo ? combineDateAndTime(dateTo, timeTo, '23:59', 59.999).toISOString() : null

  // The fetch is range-bounded server-side: the day filter decides what
  // comes back, not just what's displayed. Without this, selecting an old
  // date only filtered the latest-N cached rows and made data look missing.
  useEffect(() => {
    if (!tenant?.id) return
    const filters = { status: 'completed', ...(fromISO ? { fromDate: fromISO } : {}), ...(toISO ? { toDate: toISO } : {}) }
    const loadOrders = () => loadWithOfflineCache(['orders', tenant.id], () => fetchOrders(tenant.id, filters), { onData: setRawOrders })
    loadOrders()
    window.addEventListener('tengapos:force-refresh', loadOrders)

    const channel = supabase
      .channel(`sales-ledger-${tenant.id}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'orders',
        filter: `tenant_id=eq.${tenant.id}`,
      }, (payload) => {
        if (payload.eventType === 'INSERT') {
          // Only pull in rows this view would show anyway: in the selected
          // range and, for scoped staff, their own sale.
          const created = payload.new.created_at
          if (payload.new.status !== 'completed') return
          if (scopedUserId && payload.new.served_by !== scopedUserId) return
          if (fromISO && created < fromISO) return
          if (toISO && created > toISO) return
          supabase.from('orders')
            .select('*, order_items(*, products(category_id, attributes, categories(name))), users(name), transactions(type, method, created_at)')
            .eq('id', payload.new.id).single()
            .then(({ data }) => { if (data) setRawOrders(prev => [data, ...prev]) })
        } else if (payload.eventType === 'UPDATE') {
          setRawOrders(prev => prev.map(o => o.id === payload.new.id ? { ...o, ...payload.new } : o))
        } else if (payload.eventType === 'DELETE') {
          setRawOrders(prev => prev.filter(o => o.id !== payload.old.id))
        }
      })
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
      window.removeEventListener('tengapos:force-refresh', loadOrders)
    }
  }, [tenant?.id, fromISO, toISO, scopedUserId])

  const handleReprint = (sale) => {
    const raw = sale._raw
    const items = raw.order_items || []
    setReprintReceipt({
      receiptNumber: sale.id,
      items: items.map((item) => ({ name: item.name, quantity: item.qty, price: parseFloat(item.unit_price) })),
      subtotal: parseFloat(raw.subtotal ?? sale.total),
      tax: parseFloat(raw.tax_amount ?? 0),
      total: parseFloat(raw.total ?? sale.total),
      discountAmount: parseFloat(raw.discount_amount ?? 0),
      paymentMethod: sale.method,
      date: raw.created_at,
      cashier: raw.users?.name || 'Cashier',
      vatEnabled: Number(raw.tax_amount) > 0,
      vatRate: tenant?.vat_rate ?? 15.5,
      currency: tenant?.currency,
      salespersonName: raw.salesperson_name || null,
      salespersonEmployeeNo: raw.salesperson_employee_no || null,
      customerDetails: raw.customer_details || null,
      deposits: items.reduce((s, i) => s + (Number(i.deposit_amount) || 0) * Number(i.qty), 0),
      fdmsQrUrl: null,
      fdmsGlobalNo: raw.fdms_receipt_global_no ?? null,
      fdmsDayNo: raw.fdms_fiscal_day_no ?? null,
      isReprint: true,
    })
  }

  const handleDeleteSale = async (sale) => {
    if (!window.confirm(`Cancel sale ${sale.id}? Stock is restored and the sale is reversed — it stays on record for the audit trail.`)) return
    setDeletingId(sale._raw.id)
    try {
      await deleteOrder(sale._raw.id)
      setRawOrders((prev) => prev.map((o) => o.id === sale._raw.id ? { ...o, status: 'cancelled' } : o))
      toast.success('Sale cancelled and reversed')
    } catch (err) {
      toast.error(err.message || 'Failed to cancel sale')
    } finally {
      setDeletingId(null)
    }
  }

  const sales = useMemo(() => {
    const rows = [...rawOrders]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .map(o => {
        const items = o.order_items || []
        return {
          id: o.order_no || o.id,
          date: o.created_at,
          cashier: o.users?.name || o.salesperson_name || '-',
          customer: o.customer_details?.name || o.customer_details?.companyName || 'Walk-in',
          items: items.reduce((s, i) => s + i.qty, 0),
          itemNames: items.map(i => `${i.name}${i.qty > 1 ? ` x${i.qty}` : ''}`).join(', '),
          total: parseFloat(o.total),
          method: saleMethod(o),
          paymentStatus: o.payment_status || 'paid',
          _raw: o,
        }
      })
    return sortRows(rows, sortKey, sortDir)
  }, [rawOrders, sortKey, sortDir])

  const salesTotal = useMemo(() => sales.reduce((s, x) => s + x.total, 0), [sales])

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Sales</h1>
          <p className="text-sm text-slate-500">
            {canViewAll ? 'Every completed sale across the business' : 'Your completed sales'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <DateInput value={dateFrom} onChange={e => setDateFrom(e.target.value)} placeholder="From" className="w-36" />
            <TimeField value={timeFrom} onChange={e => setTimeFrom(e.target.value)} />
            <span className="text-xs text-slate-400">-</span>
            <DateInput value={dateTo} onChange={e => setDateTo(e.target.value)} placeholder="To" className="w-36" />
            <TimeField value={timeTo} onChange={e => setTimeTo(e.target.value)} />
            {!isToday && (
              <button onClick={resetToToday} title="Back to today" className="text-slate-400 hover:text-red-500">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              title="Sort sales by"
            >
              {Object.entries(SALE_SORTS).map(([key, s]) => (
                <option key={key} value={key}>Sort: {s.label}</option>
              ))}
            </select>
            <button
              onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
              className="rounded-xl border border-slate-200 bg-white p-2 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              title={sortDir === 'desc' ? 'Descending, click for ascending' : 'Ascending, click for descending'}
            >
              <ArrowUpDown className="h-4 w-4" />
            </button>
          </div>
          <ExportMenu data={sales} columns={exportColumns} title={`Sales${dateFrom || dateTo ? ` (${dateFrom || '…'} to ${dateTo || '…'})` : ''}`} filename="tengapos_sales" />
        </div>
      </div>
      <p className="mb-4 text-xs text-slate-500">
        {isToday ? "Today's sales" : 'Showing sales for selected date range'}
        {', '}{sales.length} sale{sales.length !== 1 ? 's' : ''} · Total {formatCurrency(salesTotal)}
      </p>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <table className="w-full min-w-[640px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
              {['Receipt #', 'Date', 'Served By', 'Customer', 'Products', 'Items', 'Payment', 'Total', ''].map((h) => (
                <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sales.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-16 text-center text-sm text-slate-400">
                  {isToday
                    ? (canViewAll ? 'No sales yet today, complete a sale on the POS to see it here.' : 'No sales by you yet today, complete a sale on the POS to see it here.')
                    : 'No sales in this date range.'}
                </td>
              </tr>
            ) : sales.map((sale) => {
              const payBadge = PAYMENT_BADGE[sale.paymentStatus]
              return (
                <motion.tr
                  key={sale.id}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                >
                  <td className="px-4 py-3 text-sm font-mono font-medium text-slate-900 dark:text-white">{sale.id}</td>
                  <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{formatDateTime(sale.date)}</td>
                  <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{sale.cashier}</td>
                  <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{sale.customer}</td>
                  <td className="px-4 py-3 max-w-[260px] truncate text-sm font-medium text-slate-800 dark:text-slate-200" title={sale.itemNames}>{sale.itemNames || '-'}</td>
                  <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{sale.items}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {sale.method}
                      </span>
                      {payBadge && (
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${payBadge.bg}`}>
                          {payBadge.label}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">{formatCurrency(sale.total)}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setViewSale(sale)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="View sale details"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      {canManage && (
                        <>
                          <button
                            onClick={() => handleReprint(sale)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                            title="Re-print receipt"
                          >
                            <Printer className="h-4 w-4" />
                          </button>
                          <button
                            onClick={() => handleDeleteSale(sale)}
                            disabled={deletingId === sale._raw.id}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 disabled:opacity-50 dark:hover:bg-red-950/40"
                            title="Cancel sale (kept for audit)"
                          >
                            {deletingId === sale._raw.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </motion.tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <Modal isOpen={!!viewSale} onClose={() => setViewSale(null)} title={`Sale ${viewSale?.id || ''}`}>
        {viewSale && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <p className="text-slate-400">Date</p>
                <p className="font-medium text-slate-900 dark:text-white">{formatDateTime(viewSale.date)}</p>
              </div>
              <div>
                <p className="text-slate-400">Payment</p>
                <p className="font-medium capitalize text-slate-900 dark:text-white">{viewSale.method}</p>
              </div>
              <div>
                <p className="text-slate-400">Served by</p>
                <p className="font-medium text-slate-900 dark:text-white">{viewSale.cashier}</p>
              </div>
              <div>
                <p className="text-slate-400">Customer</p>
                <p className="font-medium text-slate-900 dark:text-white">{viewSale.customer}</p>
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs font-semibold uppercase text-slate-400">Items</p>
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {(viewSale._raw.order_items || []).map((item) => {
                  const specs = Object.entries(item.products?.attributes || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(' · ')
                  const category = item.products?.categories?.name
                  return (
                    <div key={item.id} className="flex items-center justify-between px-3 py-2 text-sm">
                      <div>
                        <p className="text-slate-700 dark:text-slate-300">{item.name} <span className="text-slate-400">x{item.qty}</span></p>
                        {(category || specs || item.sku) && (
                          <p className="mt-0.5 text-xs text-slate-400">
                            {[category, specs, item.sku && `SKU: ${item.sku}`].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </div>
                      <span className="font-medium text-slate-900 dark:text-white">{formatCurrency(item.total ?? item.unit_price * item.qty)}</span>
                    </div>
                  )
                })}
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-slate-200 pt-3 text-sm font-bold text-slate-900 dark:border-slate-800 dark:text-white">
              <span>Total</span>
              <span>{formatCurrency(viewSale.total)}</span>
            </div>
            {canManage && (
              <button
                onClick={() => handleReprint(viewSale)}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Printer className="h-4 w-4" />
                Re-print Receipt
              </button>
            )}
          </div>
        )}
      </Modal>

      {reprintReceipt && (
        <ZimraReceipt receipt={reprintReceipt} onClose={() => setReprintReceipt(null)} />
      )}
    </div>
  )
}
