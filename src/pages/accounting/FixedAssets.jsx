import { useState, useEffect } from 'react'
import { Plus, RefreshCw, Trash2, Loader2, Pencil } from 'lucide-react'
import Button from '@/components/common/Button'
import Modal from '@/components/common/Modal'
import { useAuthStore } from '@/stores/authStore'
import { fetchFixedAssets, createFixedAsset, updateFixedAsset, deleteFixedAsset } from '@/lib/db'
import { formatCurrency, formatDate, toLocalDateStr, stripLeadingZero } from '@/utils/formatters'
import toast from 'react-hot-toast'

const ASSET_CLASSES = [
  { key: 'fixed', label: 'Fixed' },
  { key: 'moving', label: 'Moving' },
  { key: 'vehicle', label: 'Fleet & Vehicles' },
  { key: 'immovable', label: 'Immovable / Property' },
  { key: 'productive', label: 'Productive' },
]
const classLabel = (t) => ASSET_CLASSES.find((c) => c.key === t)?.label || t

const BLANK = {
  name: '', category: '', assetType: 'fixed', purchaseDate: toLocalDateStr(), cost: '',
  salvageValue: '0', usefulLifeYears: '5', custodian: '', location: '', notes: '',
  regNumber: '', make: '', model: '', year: '', mileage: '', titleDeedNo: '', standNumber: '',
}

// Straight-line depreciation: accumulated = min(annual * yearsElapsed, cost - salvage)
// Immovable assets commonly carry no depreciation (land appreciates) -- a
// zero/blank useful life just shows the un-depreciated cost as book value.
function bookValue(asset) {
  const cost = Number(asset.cost)
  const salvage = Number(asset.salvage_value) || 0
  const life = Number(asset.useful_life_years)
  if (!life || life <= 0) return { bookValue: cost, accumulated: 0, annual: 0 }
  const yearsElapsed = (Date.now() - new Date(asset.purchase_date).getTime()) / (365.25 * 24 * 60 * 60 * 1000)
  const annual = (cost - salvage) / life
  const accumulated = Math.min(annual * Math.max(yearsElapsed, 0), cost - salvage)
  return { bookValue: cost - accumulated, accumulated, annual }
}

function detailsSummary(a) {
  if (a.asset_type === 'vehicle') {
    return [a.make, a.model, a.year].filter(Boolean).join(' ') + (a.mileage ? ` · ${Number(a.mileage).toLocaleString()} km` : '')
  }
  if (a.asset_type === 'immovable') {
    return [a.title_deed_no && `Deed ${a.title_deed_no}`, a.stand_number && `Stand ${a.stand_number}`].filter(Boolean).join(' · ')
  }
  return ''
}

export default function FixedAssets() {
  const { tenant } = useAuthStore()
  const [assets, setAssets] = useState([])
  const [classFilter, setClassFilter] = useState('all')
  const [loading, setLoading] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(BLANK)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState(null)

  const load = () => {
    if (!tenant?.id) return
    setLoading(true)
    fetchFixedAssets(tenant.id).then(setAssets).catch((err) => toast.error(err.message || 'Failed to load assets')).finally(() => setLoading(false))
  }
  useEffect(() => { Promise.resolve().then(load) }, [tenant?.id])

  const openEdit = (a) => {
    setEditing(a)
    setForm({
      name: a.name || '', category: a.category || '', assetType: a.asset_type || 'fixed',
      purchaseDate: a.purchase_date ? toLocalDateStr(new Date(a.purchase_date)) : toLocalDateStr(),
      cost: a.cost ?? '', salvageValue: a.salvage_value ?? '0', usefulLifeYears: a.useful_life_years ?? '5',
      custodian: a.custodian || '', location: a.location || '', notes: a.notes || '',
      regNumber: a.reg_number || '', make: a.make || '', model: a.model || '',
      year: a.year ?? '', mileage: a.mileage ?? '', titleDeedNo: a.title_deed_no || '', standNumber: a.stand_number || '',
    })
    setShowAdd(true)
  }

  const save = async (e) => {
    e.preventDefault()
    const cost = Number(form.cost)
    if (!form.name.trim()) { toast.error('Name is required'); return }
    if (!cost || cost < 0) { toast.error('Enter a valid cost'); return }
    setSaving(true)
    try {
      const payload = {
        ...form, cost, salvageValue: Number(form.salvageValue) || 0,
        usefulLifeYears: Number(form.usefulLifeYears) || 0,
        year: form.year === '' ? null : Number(form.year),
        mileage: form.mileage === '' ? null : Number(form.mileage),
      }
      if (editing) {
        const updated = await updateFixedAsset(editing.id, payload)
        setAssets((prev) => prev.map((x) => (x.id === editing.id ? updated : x)))
        toast.success('Asset updated')
      } else {
        const created = await createFixedAsset(tenant.id, undefined, payload)
        setAssets((prev) => [created, ...prev])
        toast.success('Asset added')
      }
      setForm(BLANK)
      setEditing(null)
      setShowAdd(false)
    } catch (err) {
      toast.error(err.message || 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (a) => {
    if (!window.confirm(`Remove ${a.name}?`)) return
    setDeletingId(a.id)
    try {
      await deleteFixedAsset(a.id)
      setAssets((prev) => prev.filter((x) => x.id !== a.id))
    } catch (err) {
      toast.error(err.message || 'Failed to delete')
    } finally {
      setDeletingId(null)
    }
  }

  const fmt = (n) => formatCurrency(n, tenant?.currency)
  const shown = classFilter === 'all' ? assets : assets.filter((a) => a.asset_type === classFilter)
  const totals = shown.reduce((s, a) => ({ cost: s.cost + Number(a.cost), bv: s.bv + bookValue(a).bookValue }), { cost: 0, bv: 0 })
  const inputCls = 'w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white'
  const labelCls = 'mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300'

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Asset Management</h2>
          <p className="text-sm text-slate-500">Fixed, immovable, fleet and productive assets — straight-line depreciation computed live</p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
          <Button variant="primary" onClick={() => { setEditing(null); setForm(BLANK); setShowAdd(true) }}><Plus className="h-4 w-4" /> Add Asset</Button>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {[{ key: 'all', label: 'All' }, ...ASSET_CLASSES].map((c) => (
          <button key={c.key} onClick={() => setClassFilter(c.key)} className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${classFilter === c.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'}`}>{c.label}</button>
        ))}
      </div>

      {shown.length > 0 && (
        <div className="mb-4 flex gap-6 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900">
          <span className="text-slate-500">Cost: <b className="text-slate-900 dark:text-white">{fmt(totals.cost)}</b></span>
          <span className="text-slate-500">Book value: <b className="text-slate-900 dark:text-white">{fmt(totals.bv)}</b></span>
          <span className="text-slate-500">{shown.length} asset{shown.length === 1 ? '' : 's'}</span>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-sm text-slate-400"><RefreshCw className="mr-2 h-4 w-4 animate-spin" /> Loading…</div>
        ) : shown.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">No assets recorded{classFilter !== 'all' ? ' in this class' : ' yet'}.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
                  {['Name', 'Class', 'Details', 'Purchased', 'Cost', 'Annual Dep.', 'Book Value', ''].map((h) => <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => {
                  const { bookValue: bv, annual } = bookValue(a)
                  const det = detailsSummary(a)
                  return (
                    <tr key={a.id} className="border-b border-slate-100 dark:border-slate-800">
                      <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">
                        {a.name}
                        {a.category && <span className="ml-1 text-xs text-slate-400">{a.category}</span>}
                        {a.disposed_at && <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase text-slate-500 dark:bg-slate-800">Disposed</span>}
                      </td>
                      <td className="px-4 py-3 text-sm capitalize text-slate-600 dark:text-slate-400">{classLabel(a.asset_type)}</td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">
                        {a.asset_type === 'vehicle' && a.reg_number && <span className="mr-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">{a.reg_number}</span>}
                        {det || '—'}
                      </td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{formatDate(a.purchase_date)}</td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{fmt(a.cost)}</td>
                      <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{annual ? fmt(annual) : '—'}</td>
                      <td className="px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">{fmt(bv)}</td>
                      <td className="px-4 py-3">
                        <div className="flex gap-1">
                          <button onClick={() => openEdit(a)} className="rounded-lg p-1.5 text-slate-400 hover:bg-brand-50 hover:text-brand-600 dark:hover:bg-brand-950">
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button onClick={() => handleDelete(a)} disabled={deletingId === a.id} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 disabled:opacity-50 dark:hover:bg-red-950">
                            {deletingId === a.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal isOpen={showAdd} onClose={() => { setShowAdd(false); setEditing(null); setForm(BLANK) }} title={editing ? 'Edit Asset' : 'Add Asset'}>
        <form onSubmit={save} className="space-y-4">
          <div>
            <label className={labelCls}>Name *</label>
            <input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} required className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Asset Class</label>
              <select value={form.assetType} onChange={(e) => setForm((f) => ({ ...f, assetType: e.target.value }))} className={inputCls}>
                {ASSET_CLASSES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </div>
            <div>
              <label className={labelCls}>Category</label>
              <input value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))} placeholder="e.g. Equipment, Machinery" className={inputCls} />
            </div>
          </div>

          {form.assetType === 'vehicle' && (
            <div className="grid grid-cols-3 gap-3 rounded-xl border border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/50">
              <div>
                <label className={labelCls}>Reg Number</label>
                <input value={form.regNumber} onChange={(e) => setForm((f) => ({ ...f, regNumber: e.target.value }))} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Make</label>
                <input value={form.make} onChange={(e) => setForm((f) => ({ ...f, make: e.target.value }))} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Model</label>
                <input value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Year</label>
                <input type="number" min="1900" step="1" value={form.year} onChange={(e) => setForm((f) => ({ ...f, year: e.target.value }))} className={inputCls} />
              </div>
              <div className="col-span-2">
                <label className={labelCls}>Mileage (km)</label>
                <input type="number" min="0" step="1" value={form.mileage} onChange={(e) => setForm((f) => ({ ...f, mileage: stripLeadingZero(e.target.value) }))} className={inputCls} />
              </div>
            </div>
          )}

          {form.assetType === 'immovable' && (
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-100 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/50">
              <div>
                <label className={labelCls}>Title Deed No.</label>
                <input value={form.titleDeedNo} onChange={(e) => setForm((f) => ({ ...f, titleDeedNo: e.target.value }))} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Stand / Erf Number</label>
                <input value={form.standNumber} onChange={(e) => setForm((f) => ({ ...f, standNumber: e.target.value }))} className={inputCls} />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Purchase Date</label>
              <input type="date" value={form.purchaseDate} onChange={(e) => setForm((f) => ({ ...f, purchaseDate: e.target.value }))} required className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Cost</label>
              <input type="number" min="0" step="0.01" value={form.cost} onChange={(e) => setForm((f) => ({ ...f, cost: stripLeadingZero(e.target.value) }))} required className={inputCls} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Salvage Value</label>
              <input type="number" min="0" step="0.01" value={form.salvageValue} onChange={(e) => setForm((f) => ({ ...f, salvageValue: stripLeadingZero(e.target.value) }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Useful Life (years){form.assetType === 'immovable' ? ' — 0 for none' : ''}</label>
              <input type="number" min={form.assetType === 'immovable' ? '0' : '1'} step="1" value={form.usefulLifeYears} onChange={(e) => setForm((f) => ({ ...f, usefulLifeYears: stripLeadingZero(e.target.value) }))} required className={inputCls} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>{form.assetType === 'immovable' ? 'Address' : 'Custodian'}</label>
              <input value={form.custodian} onChange={(e) => setForm((f) => ({ ...f, custodian: e.target.value }))} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Location</label>
              <input value={form.location} onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))} className={inputCls} />
            </div>
          </div>
          <div>
            <label className={labelCls}>Notes</label>
            <input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} className={inputCls} />
          </div>
          <Button type="submit" variant="primary" disabled={saving} className="w-full justify-center">{saving ? 'Saving…' : editing ? 'Save Changes' : 'Add Asset'}</Button>
        </form>
      </Modal>
    </div>
  )
}
