import { useState, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CupSoda, Plus } from 'lucide-react'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchStaffIssues, issueStaffGoods, fetchStaffPayroll } from '@/lib/db'
import { fetchProducts } from '@/lib/dataLayer'
import { formatCurrency, formatDateTime, stripLeadingZero } from '@/utils/formatters'
import { inp, cardCls, rowCls, theadCls, useWhTable } from './helpers'
import { Th, EmptyRow } from './shared'
import toast from 'react-hot-toast'

// "Drinkage" — goods issued to staff, signed for and valued at cost so
// the issue is budgeted properly and deducts from stock like a sale
// never happened.
export default function StaffIssues() {
  const { tenant } = useAuthStore()
  const queryClient = useQueryClient()
  const { rows, loading, reload } = useWhTable(['whIssues', tenant?.id], fetchStaffIssues)
  const [staff, setStaff] = useState([])
  const [show, setShow]   = useState(false)
  const [saving, setSave] = useState(false)
  const [form, setForm]   = useState({ productId: '', qty: '1', recipientId: '', signature: '', note: '' })

  const { data: products = [] } = useQuery({
    queryKey: ['products', tenant?.id],
    queryFn: () => fetchProducts(tenant.id),
    enabled: !!tenant?.id,
  })

  useEffect(() => {
    if (tenant?.id) fetchStaffPayroll(tenant.id).then(s => setStaff(s.filter(m => m.is_active !== false))).catch(() => {})
  }, [tenant?.id])

  const product = products.find(p => p.id === form.productId)
  const recipient = staff.find(m => m.id === form.recipientId)
  const estValue = product ? (Number(form.qty) || 0) * (Number(product.cost_price) || 0) : 0

  const save = async (e) => {
    e.preventDefault()
    const qty = Number(form.qty)
    if (!form.productId || !form.recipientId) { toast.error('Pick product and recipient'); return }
    if (!qty || qty <= 0) { toast.error('Enter a quantity'); return }
    if (!form.signature.trim()) { toast.error('Recipient must sign (type full name)'); return }
    setSave(true)
    try {
      await issueStaffGoods(tenant.id, {
        productId: form.productId, qty,
        recipientId: form.recipientId, recipientName: recipient?.name || '',
        signature: form.signature.trim(), note: form.note.trim() || null,
      })
      queryClient.invalidateQueries({ queryKey: ['products', tenant.id] })
      toast.success(`Issued to ${recipient?.name} — stock deducted`)
      setShow(false)
      setForm({ productId: '', qty: '1', recipientId: '', signature: '', note: '' })
      reload()
    } catch (err) {
      toast.error(err.message || 'Failed to issue')
    } finally { setSave(false) }
  }

  const totalValue = rows.reduce((s, r) => s + (Number(r.total_value) || 0), 0)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">
          Staff issues — goods given to staff, signed for, valued at cost ({formatCurrency(totalValue)} issued to date). Deducts stock like a write-off.
        </p>
        <button onClick={() => setShow(true)} className="flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
          <Plus className="h-4 w-4" /> Issue goods
        </button>
      </div>
      <div className={cardCls}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className={theadCls}>
              {['Date', 'Product', 'Qty', 'Value (cost)', 'Recipient', 'Signed', 'Issued by'].map(h => <Th key={h} right={['Qty', 'Value (cost)'].includes(h)}>{h}</Th>)}
            </tr></thead>
            <tbody>
              {loading ? <EmptyRow cols={7} title="Loading…" />
                : rows.length === 0 ? <EmptyRow cols={7} icon={CupSoda} title="No staff issues yet" hint="Drinkage / staff allocations show here once issued" />
                : rows.map(r => (
                  <tr key={r.id} className={rowCls}>
                    <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(r.created_at)}</td>
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">{r.product_name}
                      {r.note && <p className="text-xs font-normal text-slate-400">{r.note}</p>}</td>
                    <td className="px-4 py-3 text-right text-sm text-slate-700 dark:text-slate-300">{r.qty}</td>
                    <td className="px-4 py-3 text-right text-sm text-slate-700 dark:text-slate-300">{formatCurrency(r.total_value)}</td>
                    <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-300">{r.recipient_name}</td>
                    <td className="px-4 py-3 text-xs italic text-slate-400">{r.signature}</td>
                    <td className="px-4 py-3 text-xs text-slate-400">{r.users?.name || '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={show} onClose={() => setShow(false)} title="Issue goods to staff">
        <form onSubmit={save} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Product</label>
            <select value={form.productId} onChange={e => setForm(f => ({ ...f, productId: e.target.value }))} className={inp} required>
              <option value="">Choose product…</option>
              {products.filter(p => !p.is_service).map(p => (
                <option key={p.id} value={p.id}>{p.name} ({p.stock_qty ?? p.stock ?? 0} on hand)</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Quantity</label>
              <input type="number" min="0.01" step="any" value={form.qty} required
                onChange={e => setForm(f => ({ ...f, qty: stripLeadingZero(e.target.value) }))} className={inp} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Value at cost</label>
              <p className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {formatCurrency(estValue)}
              </p>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Recipient (staff member)</label>
            <select value={form.recipientId} onChange={e => setForm(f => ({ ...f, recipientId: e.target.value }))} className={inp} required>
              <option value="">Choose staff…</option>
              {staff.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">Recipient signature — type full name *</label>
            <input value={form.signature} onChange={e => setForm(f => ({ ...f, signature: e.target.value }))}
              placeholder={recipient ? `${recipient.name}` : 'Full name'} className={inp} required />
            <p className="mt-1 text-xs text-slate-400">Same proof model as stock-transfer sign-off: typed name + who issued + when.</p>
          </div>
          <input value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="Note (e.g. weekly drinkage)" className={inp} />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShow(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-400">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Issuing…' : 'Issue & deduct'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
