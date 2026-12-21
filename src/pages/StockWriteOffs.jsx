import { useState, useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { PackageX, Plus, Search } from 'lucide-react'
import Modal from '@/components/common/Modal'
import ExportMenu from '@/components/common/ExportMenu'
import { useAuthStore } from '@/stores/authStore'
import { loadWithOfflineCache } from '@/lib/offlineCache'
import { fetchProducts } from '@/lib/dataLayer'
import {
  fetchStockWriteOffs, recordStockWriteOff, updateWriteOffStatus,
  fetchSuppliers, fetchUserBranches, WRITE_OFF_REASONS,
} from '@/lib/db'
import { formatCurrency, formatDateTime, stripLeadingZero } from '@/utils/formatters'
import toast from 'react-hot-toast'

const STATUS_CFG = {
  recorded: { label: 'Recorded', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' },
  claimed:  { label: 'Claimed',  cls: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' },
  credited: { label: 'Credited', cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  resolved: { label: 'Resolved', cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
}

const isSupplierReason = (r) => r === 'supplier_shortage' || r === 'supplier_damaged'

export default function StockWriteOffs() {
  const { tenant, user } = useAuthStore()
  const queryClient = useQueryClient()

  const [rows, setRows]         = useState([])
  const [loading, setLoading]   = useState(false)
  const [reasonFilter, setRF]   = useState('')
  const [search, setSearch]     = useState('')
  const [suppliers, setSuppliers] = useState([])
  const [branches, setBranches] = useState([])

  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving]     = useState(false)
  const [form, setForm] = useState({ productId: '', qty: '', reason: 'damaged', supplierId: '', note: '' })

  const { data: products = [] } = useQuery({
    queryKey: ['products', tenant?.id],
    queryFn: () => fetchProducts(tenant.id),
    enabled: !!tenant?.id,
  })

  const load = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(['writeOffs', tenant.id, reasonFilter], () => fetchStockWriteOffs(tenant.id, { reason: reasonFilter || undefined }), {
      onData: setRows,
      onError: () => toast.error('Failed to load write-offs'),
      onLoadingChange: setLoading,
    })
  }

  useEffect(() => {
    load()
    if (tenant?.id) {
      fetchSuppliers(tenant.id).then(setSuppliers).catch(() => {})
      fetchUserBranches(user?.id).then(setBranches).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant?.id, reasonFilter])

  const formProduct = products.find(p => p.id === form.productId)
  const stockOnHand = formProduct ? (formProduct.stock_qty ?? formProduct.stock ?? 0) : null

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(w =>
      w.product_name?.toLowerCase().includes(q) ||
      w.note?.toLowerCase().includes(q) ||
      w.supplier_name?.toLowerCase().includes(q))
  }, [rows, search])

  const totalValue   = filtered.reduce((s, w) => s + (Number(w.total_value) || 0), 0)
  const openClaims   = filtered.filter(w => isSupplierReason(w.reason) && (w.status === 'recorded' || w.status === 'claimed'))
  const openClaimVal = openClaims.reduce((s, w) => s + (Number(w.total_value) || 0), 0)

  const handleSave = async (e) => {
    e.preventDefault()
    const qty = Number(form.qty)
    if (!form.productId) { toast.error('Choose a product'); return }
    if (!qty || qty <= 0) { toast.error('Enter a quantity greater than zero'); return }
    setSaving(true)
    try {
      const res = await recordStockWriteOff(tenant.id, form.productId, qty, form.reason, form.note.trim() || null, {
        branchId: branches[0] || null,
        supplierId: form.supplierId || null,
      })
      queryClient.invalidateQueries({ queryKey: ['products', tenant.id] })
      if (res?.qty_deducted != null && res.qty_deducted < qty) {
        toast.success(`Write-off recorded — only ${res.qty_deducted} unit(s) were on hand to deduct`)
      } else {
        toast.success('Write-off recorded')
      }
      setShowForm(false)
      setForm({ productId: '', qty: '', reason: 'damaged', supplierId: '', note: '' })
      load()
    } catch (err) {
      toast.error(err.message || 'Failed to record write-off')
    } finally {
      setSaving(false)
    }
  }

  const setStatus = async (w, status) => {
    try {
      await updateWriteOffStatus(w.id, status)
      setRows(prev => prev.map(x => x.id === w.id ? { ...x, status } : x))
      toast.success(`Marked ${STATUS_CFG[status].label.toLowerCase()}`)
    } catch {
      toast.error('Failed to update')
    }
  }

  const inp = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white'

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Stock Write-Offs</h1>
          <p className="text-sm text-slate-500">
            Damaged, expired, missing and returned stock — every unit that leaves without a sale, valued at cost.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ExportMenu
            data={filtered.map(w => ({
              date: w.created_at, product: w.product_name, qty: w.qty,
              reason: WRITE_OFF_REASONS[w.reason] || w.reason,
              unit_cost: w.unit_cost, total_value: w.total_value,
              supplier: w.supplier_name || '', status: w.status, note: w.note || '',
            }))}
            columns={[
              { header: 'Date', key: 'date' }, { header: 'Product', key: 'product' },
              { header: 'Qty', key: 'qty' }, { header: 'Reason', key: 'reason' },
              { header: 'Unit Cost', key: 'unit_cost' }, { header: 'Total Value', key: 'total_value' },
              { header: 'Supplier', key: 'supplier' }, { header: 'Status', key: 'status' },
              { header: 'Note', key: 'note' },
            ]}
            title="Stock Write-Offs"
            fileName="stock_write_offs"
          />
          <button onClick={() => setShowForm(true)}
            className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700">
            <Plus className="h-4 w-4" /> Record write-off
          </button>
        </div>
      </div>

      {/* Summary cards */}
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Events</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">{filtered.length}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Value lost (at cost)</p>
          <p className="mt-1 text-2xl font-extrabold text-red-600 dark:text-red-400">{formatCurrency(totalValue)}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Open supplier claims</p>
          <p className="mt-1 text-2xl font-extrabold text-amber-600 dark:text-amber-400">{formatCurrency(openClaimVal)}</p>
          <p className="text-xs text-slate-400">{openClaims.length} claim{openClaims.length === 1 ? '' : 's'}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search product, supplier, note…"
            className="w-64 rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white" />
        </div>
        <select value={reasonFilter} onChange={e => setRF(e.target.value)}
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white">
          <option value="">All reasons</option>
          {Object.entries(WRITE_OFF_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-900/50">
                {['Date', 'Product', 'Qty', 'Reason', 'Unit Cost', 'Value', 'Supplier', 'Status', ''].map(h => (
                  <th key={h} className={`px-4 py-3 ${['Qty', 'Unit Cost', 'Value'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={9} className="py-16 text-center text-sm text-slate-400">Loading…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={9} className="py-16 text-center">
                  <PackageX className="mx-auto mb-3 h-10 w-10 text-slate-300 dark:text-slate-700" />
                  <p className="text-sm font-medium text-slate-500">No write-offs recorded</p>
                  <p className="mt-1 text-xs text-slate-400">Damaged, expired and short-shipped stock will appear here</p>
                </td></tr>
              ) : filtered.map(w => (
                <tr key={w.id} className="border-b border-slate-100 dark:border-slate-800">
                  <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(w.created_at)}</td>
                  <td className="px-4 py-3">
                    <p className="text-sm font-medium text-slate-900 dark:text-white">{w.product_name}</p>
                    {w.note && <p className="text-xs text-slate-400">{w.note}</p>}
                    {w.recorded_by && <p className="text-[10px] text-slate-400">by {w.recorded_by}</p>}
                  </td>
                  <td className="px-4 py-3 text-right text-sm font-semibold text-slate-900 dark:text-white">
                    {w.qty}
                    {!w.affects_stock && <span className="ml-1 text-[10px] font-normal text-slate-400" title="Recorded for tracking — stock was never on the shelf">(claim)</span>}
                  </td>
                  <td className="px-4 py-3">
                    <span className="rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900/20 dark:text-red-400">
                      {WRITE_OFF_REASONS[w.reason] || w.reason}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right text-sm text-slate-600 dark:text-slate-400">
                    {w.unit_cost != null ? formatCurrency(w.unit_cost) : '—'}
                  </td>
                  <td className="px-4 py-3 text-right text-sm font-semibold text-red-600 dark:text-red-400">{formatCurrency(w.total_value)}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{w.supplier_name || '—'}</td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_CFG[w.status]?.cls || ''}`}>
                      {STATUS_CFG[w.status]?.label || w.status}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {(w.status === 'recorded' || w.status === 'claimed') && (
                      <div className="flex justify-end gap-1.5">
                        {w.status === 'recorded' && isSupplierReason(w.reason) && (
                          <button onClick={() => setStatus(w, 'claimed')}
                            className="rounded-lg border border-blue-200 px-2.5 py-1 text-xs font-semibold text-blue-600 hover:bg-blue-50 dark:border-blue-900/40">
                            Claim
                          </button>
                        )}
                        <button onClick={() => setStatus(w, w.status === 'claimed' ? 'credited' : 'resolved')}
                          className="rounded-lg border border-green-200 px-2.5 py-1 text-xs font-semibold text-green-600 hover:bg-green-50 dark:border-green-900/40">
                          {w.status === 'claimed' ? 'Credited' : 'Resolve'}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={showForm} onClose={() => setShowForm(false)} title="Record stock write-off">
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Product</label>
            <select value={form.productId} onChange={e => setForm(f => ({ ...f, productId: e.target.value }))} className={inp} required>
              <option value="">Choose product…</option>
              {products.filter(p => !p.is_service).map(p => (
                <option key={p.id} value={p.id}>{p.name} ({p.stock_qty ?? p.stock ?? 0} on hand)</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Quantity lost</label>
              <input type="number" value={form.qty} min="0.01" step="any" required
                onChange={e => setForm(f => ({ ...f, qty: stripLeadingZero(e.target.value) }))} className={inp} />
              {stockOnHand != null && Number(form.qty) > stockOnHand && (
                <p className="mt-1 text-xs text-amber-600">Only {stockOnHand} on hand — stock will drop to 0</p>
              )}
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Reason</label>
              <select value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} className={inp}>
                {Object.entries(WRITE_OFF_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
          </div>
          {isSupplierReason(form.reason) && (
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Supplier (for the claim)</label>
              <select value={form.supplierId} onChange={e => setForm(f => ({ ...f, supplierId: e.target.value }))} className={inp}>
                <option value="">Select supplier…</option>
                {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-400">Note (optional)</label>
            <input type="text" value={form.note} placeholder="e.g. Case of 12 arrived with 1 missing"
              onChange={e => setForm(f => ({ ...f, note: e.target.value }))} className={inp} />
          </div>
          <p className="text-xs text-slate-400">
            Stock is reduced by this quantity and the loss is valued at the product's current cost price.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowForm(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">
              Cancel
            </button>
            <button type="submit" disabled={saving}
              className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
              {saving ? 'Saving…' : 'Record write-off'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
