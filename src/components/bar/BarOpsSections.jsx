// Bar Mode deep features (1798200000_bar_nightclub.sql). Sections mounted
// from BarTabs.jsx's section picker; each is self-contained behind its own
// query so switching sections doesn't reload the world. Style mirrors the
// page: violet accent, rounded-2xl cards, fmt() for money.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Wine, Plus, Trash2, Users, AlertTriangle, Ticket, Droplet, HandCoins, Gauge, ClipboardList, Settings2, Check, LogIn } from 'lucide-react'
import Button from '@/components/common/Button'
import {
  fetchBottleKeeps, addBottleKeep, pourBottleKeep, updateBottleKeepStatus,
  fetchGuestList, addGuest, checkInGuest, removeGuest,
  fetchBarComps, recordBarComp,
  fetchCloakroomTickets, addCloakroomTicket, collectCloakroomTicket,
  fetchBarIncidents, recordBarIncident,
  fetchBarVenueSettings, saveBarVenueSettings, resetKeg,
} from '@/lib/db'
import toast from 'react-hot-toast'

const card = 'rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900'
const inp = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white'
const h2 = 'mb-3 flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white'
const violetBtn = 'rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50'

// ─── Venue settings (capacity, last call, cloakroom fee, pour size) ──────
export function VenueSection({ tenant }) {
  const qc = useQueryClient()
  const settingsQ = useQuery({
    queryKey: ['barVenue', tenant?.id],
    queryFn: () => fetchBarVenueSettings(tenant.id),
    enabled: !!tenant?.id,
  })
  const s = settingsQ.data
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  const f = form || {
    venueCapacity: s?.venue_capacity || '',
    lastCall: s?.last_call?.slice(0, 5) || '',
    cloakroomFee: s?.cloakroom_fee ?? 0,
    pourDefaultMl: s?.pour_default_ml || 25,
  }

  const save = async () => {
    setSaving(true)
    try {
      await saveBarVenueSettings(tenant.id, f)
      qc.invalidateQueries({ queryKey: ['barVenue', tenant.id] })
      setForm(null)
      toast.success('Venue settings saved')
    } catch (e) { toast.error(e.message || 'Failed to save') } finally { setSaving(false) }
  }

  return (
    <div className={card}>
      <h2 className={h2}><Settings2 className="h-4 w-4 text-violet-600" /> Venue Settings</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-500">Venue capacity</label>
          <input type="number" min="0" value={f.venueCapacity} onChange={e => setForm({ ...f, venueCapacity: e.target.value })} className={inp} placeholder="e.g. 120" />
          <p className="mt-1 text-[11px] text-slate-400">Door count shows % full when set.</p>
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-500">Last call (alcohol cutoff)</label>
          <input type="time" value={f.lastCall} onChange={e => setForm({ ...f, lastCall: e.target.value })} className={inp} />
          <p className="mt-1 text-[11px] text-slate-400">POS asks to confirm age-restricted sales after this time.</p>
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-500">Cloakroom fee</label>
          <input type="number" min="0" step="0.01" value={f.cloakroomFee} onChange={e => setForm({ ...f, cloakroomFee: e.target.value })} className={inp} />
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-500">Default pour (ml)</label>
          <input type="number" min="10" step="5" value={f.pourDefaultMl} onChange={e => setForm({ ...f, pourDefaultMl: e.target.value })} className={inp} />
          <p className="mt-1 text-[11px] text-slate-400">Standard tot: 25ml single, 50ml double.</p>
        </div>
      </div>
      <div className="mt-4">
        <Button onClick={save} disabled={saving} className="!bg-violet-600 hover:!bg-violet-700">{saving ? 'Saving…' : 'Save settings'}</Button>
      </div>
    </div>
  )
}

// ─── Bottle keep (VIP bottle service) ────────────────────────────────────
export function BottlesSection({ tenant, branch, user, products }) {
  const qc = useQueryClient()
  const keepsQ = useQuery({
    queryKey: ['bottleKeeps', tenant?.id, branch?.id],
    queryFn: () => fetchBottleKeeps(tenant.id, branch?.id),
    enabled: !!tenant?.id,
  })
  const keeps = keepsQ.data || []
  const [form, setForm] = useState({ customerName: '', customerPhone: '', productId: '', sizeMl: '750', pourMl: '50' })
  const [busy, setBusy] = useState(false)
  const bottleProducts = products.filter((p) => p.is_active !== false)

  const add = async () => {
    const p = bottleProducts.find((x) => x.id === form.productId)
    if (!form.customerName.trim() || !p) { toast.error('Customer name and product are required'); return }
    setBusy(true)
    try {
      await addBottleKeep(tenant.id, {
        branchId: branch?.id, customerName: form.customerName.trim(), customerPhone: form.customerPhone.trim(),
        productId: p.id, productName: p.name, sizeMl: form.sizeMl, pourMl: form.pourMl, userId: user?.id,
      })
      setForm({ customerName: '', customerPhone: '', productId: '', sizeMl: '750', pourMl: '50' })
      qc.invalidateQueries({ queryKey: ['bottleKeeps', tenant.id] })
      toast.success('Bottle kept')
    } catch (e) { toast.error(e.message || 'Failed') } finally { setBusy(false) }
  }

  const pour = async (keep, ml) => {
    try {
      await pourBottleKeep(keep.id, ml)
      qc.invalidateQueries({ queryKey: ['bottleKeeps', tenant.id] })
    } catch (e) { toast.error(e.message || 'Pour failed') }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className={card}>
        <h2 className={h2}><Wine className="h-4 w-4 text-violet-600" /> Keep a Bottle</h2>
        <p className="mb-3 text-xs text-slate-500">Patron buys the bottle, you store it — every pour is metered off what's left.</p>
        <input value={form.customerName} onChange={e => setForm({ ...form, customerName: e.target.value })} className={`${inp} mb-2`} placeholder="Customer name *" />
        <input value={form.customerPhone} onChange={e => setForm({ ...form, customerPhone: e.target.value })} className={`${inp} mb-2`} placeholder="Phone (optional)" />
        <select value={form.productId} onChange={e => setForm({ ...form, productId: e.target.value })} className={`${inp} mb-2`}>
          <option value="">Select bottle *</option>
          {bottleProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <div className="mb-3 grid grid-cols-2 gap-2">
          <input type="number" value={form.sizeMl} onChange={e => setForm({ ...form, sizeMl: e.target.value })} className={inp} placeholder="Size (ml)" />
          <input type="number" value={form.pourMl} onChange={e => setForm({ ...form, pourMl: e.target.value })} className={inp} placeholder="Pour (ml)" />
        </div>
        <Button onClick={add} disabled={busy} className={`${violetBtn} w-full`}>{busy ? 'Saving…' : 'Keep bottle'}</Button>
      </div>
      <div className={`${card} lg:col-span-2`}>
        <h2 className={h2}>Bottles on the shelf ({keeps.filter((k) => k.status === 'held').length} held)</h2>
        {keeps.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-400">No kept bottles yet.</p>
        ) : (
          <div className="space-y-2">
            {keeps.map((k) => {
              const pct = Math.round((k.remaining_ml / k.size_ml) * 100)
              return (
                <div key={k.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">{k.product_name} <span className="font-normal text-slate-400">· {k.size_ml}ml</span></p>
                    <p className="text-xs text-slate-500">{k.customer_name}{k.customer_phone ? ` · ${k.customer_phone}` : ''}</p>
                    <div className="mt-1.5 h-1.5 w-full max-w-xs rounded-full bg-slate-100 dark:bg-slate-800">
                      <div className={`h-1.5 rounded-full ${pct < 20 ? 'bg-red-500' : pct < 50 ? 'bg-amber-500' : 'bg-violet-500'}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <span className={`text-xs font-bold ${k.status === 'held' ? 'text-violet-600' : 'text-slate-400'}`}>
                    {k.remaining_ml}ml left ({pct}%)
                  </span>
                  {k.status === 'held' && (
                    <>
                      <button onClick={() => pour(k, k.pour_ml)} className="rounded-lg border border-violet-200 px-2.5 py-1 text-xs font-semibold text-violet-600 hover:bg-violet-50 dark:border-violet-900/40">
                        Pour {k.pour_ml}ml
                      </button>
                      <button onClick={() => updateBottleKeepStatus(k.id, 'collected').then(() => qc.invalidateQueries({ queryKey: ['bottleKeeps', tenant.id] }))}
                        className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-50 dark:border-slate-700">
                        Collected
                      </button>
                    </>
                  )}
                  {k.status !== 'held' && <span className="text-xs capitalize text-slate-400">{k.status}</span>}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Keg watch ───────────────────────────────────────────────────────────
export function KegsSection({ products, refetchProducts }) {
  const kegs = products.filter((p) => p.is_keg)
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {kegs.length === 0 ? (
        <div className={`${card} sm:col-span-2 lg:col-span-3`}>
          <p className="text-sm text-slate-500">
            No kegs marked. In Inventory, tick <span className="font-semibold">Draught keg</span> on a product
            (e.g. "Castle Lager Keg — 60 pints") and set its capacity. Pint/half-pint sell-products drain it
            through their recipe, and this board shows every keg's level.
          </p>
        </div>
      ) : kegs.map((k) => {
        const cap = Number(k.keg_capacity) || 0
        const pct = cap > 0 ? Math.round((Number(k.stock_qty) / cap) * 100) : 0
        return (
          <div key={k.id} className={card}>
            <h2 className={h2}><Droplet className="h-4 w-4 text-violet-600" /> {k.name}</h2>
            <div className="mb-2 h-3 w-full rounded-full bg-slate-100 dark:bg-slate-800">
              <div className={`h-3 rounded-full ${pct < 15 ? 'bg-red-500' : pct < 40 ? 'bg-amber-500' : 'bg-violet-500'}`} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
            </div>
            <p className="text-sm font-bold text-slate-900 dark:text-white">
              {Number(k.stock_qty).toLocaleString()} / {cap.toLocaleString()} {k.unit || 'units'} <span className="font-normal text-slate-400">({pct}%)</span>
            </p>
            <button onClick={() => resetKeg(k.id, cap).then(refetchProducts).then(() => toast.success('Keg reset to full'))}
              className="mt-3 rounded-lg border border-violet-200 px-3 py-1.5 text-xs font-semibold text-violet-600 hover:bg-violet-50 dark:border-violet-900/40">
              Keg changed — reset to full
            </button>
          </div>
        )
      })}
    </div>
  )
}

// ─── Comp & wastage log ──────────────────────────────────────────────────
const COMP_REASONS = [
  ['staff_drink', 'Staff drink'], ['spillage', 'Spillage'], ['breakage', 'Breakage'],
  ['promo', 'Promo / on the house'], ['manager_comp', 'Manager comp'],
]
export function CompsSection({ tenant, branch, user, products, fmt }) {
  const qc = useQueryClient()
  const compsQ = useQuery({
    queryKey: ['barComps', tenant?.id, branch?.id],
    queryFn: () => fetchBarComps(tenant.id, branch?.id),
    enabled: !!tenant?.id,
  })
  const comps = compsQ.data || []
  const [form, setForm] = useState({ productId: '', qty: '1', reason: 'spillage', notes: '' })
  const [busy, setBusy] = useState(false)
  const sel = products.find((p) => p.id === form.productId)
  const tonightCost = comps.filter((c) => new Date(c.created_at) >= new Date().setHours(12, 0, 0, 0) - 12 * 3600 * 1000)
    .reduce((s, c) => s + Number(c.qty) * Number(c.cost_price), 0)

  const add = async () => {
    if (!sel || !(parseFloat(form.qty) > 0)) { toast.error('Pick a product and quantity'); return }
    setBusy(true)
    try {
      await recordBarComp(tenant.id, {
        branchId: branch?.id, productId: sel.id, productName: sel.name, qty: form.qty,
        costPrice: sel.cost_price, reason: form.reason, notes: form.notes, userId: user?.id,
      })
      setForm({ productId: '', qty: '1', reason: 'spillage', notes: '' })
      qc.invalidateQueries({ queryKey: ['barComps', tenant.id] })
      toast.success('Comp logged — stock adjusted')
    } catch (e) { toast.error(e.message || 'Failed') } finally { setBusy(false) }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className={card}>
        <h2 className={h2}><HandCoins className="h-4 w-4 text-violet-600" /> Log Comp / Wastage</h2>
        <p className="mb-3 text-xs text-slate-500">Free drinks, spillage, breakage — stock is adjusted and it lands in the audit log inspectors ask for.</p>
        <select value={form.productId} onChange={e => setForm({ ...form, productId: e.target.value })} className={`${inp} mb-2`}>
          <option value="">Select product *</option>
          {products.filter((p) => p.is_active !== false && !p.is_service).map((p) => <option key={p.id} value={p.id}>{p.name} ({Number(p.stock_qty)} left)</option>)}
        </select>
        <div className="mb-2 grid grid-cols-2 gap-2">
          <input type="number" min="0.01" step="any" value={form.qty} onChange={e => setForm({ ...form, qty: e.target.value })} className={inp} placeholder="Qty *" />
          <select value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} className={inp}>
            {COMP_REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} className={`${inp} mb-3`} placeholder="Notes (optional)" />
        <Button onClick={add} disabled={busy} className={`${violetBtn} w-full`}>{busy ? 'Logging…' : 'Log comp'}</Button>
        <p className="mt-3 text-center text-xs text-slate-500">Tonight's comp cost: <span className="font-bold text-slate-700 dark:text-slate-300">{fmt(tonightCost)}</span></p>
      </div>
      <div className={`${card} lg:col-span-2`}>
        <h2 className={h2}>Recent comps</h2>
        {comps.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">Nothing logged yet.</p> : (
          <div className="space-y-1.5">
            {comps.slice(0, 25).map((c) => (
              <div key={c.id} className="flex items-center gap-3 rounded-lg border border-slate-100 px-3 py-2 text-sm dark:border-slate-800">
                <span className="flex-1 font-medium text-slate-800 dark:text-slate-200">{c.product_name} <span className="text-slate-400">×{Number(c.qty)}</span></span>
                <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  {COMP_REASONS.find(([v]) => v === c.reason)?.[1] || c.reason}
                </span>
                <span className="text-xs text-slate-400">{new Date(c.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Cloakroom ───────────────────────────────────────────────────────────
export function CloakroomSection({ tenant, branch, user, fmt }) {
  const qc = useQueryClient()
  const ticketsQ = useQuery({
    queryKey: ['cloakroom', tenant?.id, branch?.id],
    queryFn: () => fetchCloakroomTickets(tenant.id, branch?.id),
    enabled: !!tenant?.id,
  })
  const venueQ = useQuery({
    queryKey: ['barVenue', tenant?.id],
    queryFn: () => fetchBarVenueSettings(tenant.id),
    enabled: !!tenant?.id,
  })
  const tickets = ticketsQ.data || []
  const nextNo = (tickets[0]?.ticket_no || 0) + 1
  const [desc, setDesc] = useState('')
  const [busy, setBusy] = useState(false)
  const fee = venueQ.data?.cloakroom_fee || 0

  const add = async () => {
    setBusy(true)
    try {
      await addCloakroomTicket(tenant.id, { branchId: branch?.id, ticketNo: nextNo, description: desc.trim(), fee, userId: user?.id })
      setDesc('')
      qc.invalidateQueries({ queryKey: ['cloakroom', tenant.id] })
      toast.success(`Ticket #${nextNo} issued`)
    } catch (e) { toast.error(e.message || 'Failed') } finally { setBusy(false) }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className={card}>
        <h2 className={h2}><Ticket className="h-4 w-4 text-violet-600" /> Check an Item</h2>
        <p className="mb-3 text-xs text-slate-500">Fee from Venue Settings ({fmt(fee)}) — hand the patron stub #{nextNo}.</p>
        <input value={desc} onChange={e => setDesc(e.target.value)} className={`${inp} mb-3`} placeholder="Item description (e.g. black jacket, handbag)" />
        <Button onClick={add} disabled={busy} className={`${violetBtn} w-full`}>{busy ? 'Issuing…' : `Issue ticket #${nextNo}`}</Button>
      </div>
      <div className={`${card} lg:col-span-2`}>
        <h2 className={h2}>Held items ({tickets.length})</h2>
        {tickets.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">Cloakroom is empty.</p> : (
          <div className="space-y-1.5">
            {tickets.map((t) => (
              <div key={t.id} className="flex items-center gap-3 rounded-lg border border-slate-100 px-3 py-2 dark:border-slate-800">
                <span className="rounded-lg bg-violet-100 px-2 py-0.5 text-xs font-bold text-violet-700 dark:bg-violet-950 dark:text-violet-300">#{t.ticket_no}</span>
                <span className="flex-1 truncate text-sm text-slate-700 dark:text-slate-300">{t.description || '—'}</span>
                {Number(t.fee) > 0 && <span className="text-xs text-slate-400">{fmt(t.fee)}</span>}
                <button onClick={() => collectCloakroomTicket(t.id, user?.id).then(() => qc.invalidateQueries({ queryKey: ['cloakroom', tenant.id] }))}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-50 dark:border-slate-700">
                  Collected
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Incident log (license compliance) ───────────────────────────────────
const INCIDENT_TYPES = [
  ['refused_service', 'Refused service'], ['ejection', 'Ejection'], ['fake_id', 'Fake ID'],
  ['over_intoxication', 'Over-intoxication'], ['damage', 'Damage / fight'], ['other', 'Other'],
]
export function IncidentsSection({ tenant, branch, user }) {
  const qc = useQueryClient()
  const incidentsQ = useQuery({
    queryKey: ['barIncidents', tenant?.id, branch?.id],
    queryFn: () => fetchBarIncidents(tenant.id, branch?.id),
    enabled: !!tenant?.id,
  })
  const incidents = incidentsQ.data || []
  const [form, setForm] = useState({ type: 'refused_service', person: '', details: '' })
  const [busy, setBusy] = useState(false)

  const add = async () => {
    if (!form.details.trim() && !form.person.trim()) { toast.error('Describe the person or incident'); return }
    setBusy(true)
    try {
      await recordBarIncident(tenant.id, { branchId: branch?.id, incidentType: form.type, personDesc: form.person, details: form.details, userId: user?.id })
      setForm({ type: 'refused_service', person: '', details: '' })
      qc.invalidateQueries({ queryKey: ['barIncidents', tenant.id] })
      toast.success('Incident logged')
    } catch (e) { toast.error(e.message || 'Failed') } finally { setBusy(false) }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className={card}>
        <h2 className={h2}><AlertTriangle className="h-4 w-4 text-violet-600" /> Log an Incident</h2>
        <p className="mb-3 text-xs text-slate-500">The register liquor inspectors ask for — refusals, ejections, fake IDs.</p>
        <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })} className={`${inp} mb-2`}>
          {INCIDENT_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <input value={form.person} onChange={e => setForm({ ...form, person: e.target.value })} className={`${inp} mb-2`} placeholder="Person description (e.g. male, blue hoodie)" />
        <textarea value={form.details} onChange={e => setForm({ ...form, details: e.target.value })} className={`${inp} mb-3`} rows={3} placeholder="What happened" />
        <Button onClick={add} disabled={busy} className={`${violetBtn} w-full`}>{busy ? 'Logging…' : 'Log incident'}</Button>
      </div>
      <div className={`${card} lg:col-span-2`}>
        <h2 className={h2}><ClipboardList className="h-4 w-4 text-violet-600" /> Incident register</h2>
        {incidents.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">No incidents logged — may it stay that way.</p> : (
          <div className="space-y-1.5">
            {incidents.slice(0, 30).map((i) => (
              <div key={i.id} className="rounded-lg border border-slate-100 px-3 py-2 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">
                    {INCIDENT_TYPES.find(([v]) => v === i.incident_type)?.[1] || i.incident_type}
                  </span>
                  <span className="text-xs text-slate-400">{new Date(i.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
                </div>
                {i.person_desc && <p className="mt-1 text-xs text-slate-500">{i.person_desc}</p>}
                {i.details && <p className="mt-0.5 text-sm text-slate-700 dark:text-slate-300">{i.details}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Door extras: capacity bar + guest list (embedded in Door section) ───
export function CapacityBar({ tenant, headcount, checkedInCount }) {
  const venueQ = useQuery({
    queryKey: ['barVenue', tenant?.id],
    queryFn: () => fetchBarVenueSettings(tenant.id),
    enabled: !!tenant?.id,
  })
  const cap = venueQ.data?.venue_capacity
  if (!cap) return null
  const total = (headcount || 0) + (checkedInCount || 0)
  const pct = Math.min(100, Math.round((total / cap) * 100))
  return (
    <div className="mt-3">
      <div className="flex items-center justify-between text-xs">
        <span className="flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300"><Gauge className="h-3.5 w-3.5" /> {total} / {cap} capacity</span>
        <span className={`font-bold ${pct >= 100 ? 'text-red-500' : pct >= 80 ? 'text-amber-500' : 'text-violet-600'}`}>{pct}%</span>
      </div>
      <div className="mt-1 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800">
        <div className={`h-2 rounded-full ${pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-violet-500'}`} style={{ width: `${pct}%` }} />
      </div>
      {pct >= 100 && <p className="mt-1 text-xs font-semibold text-red-500">At capacity — door should hold new entries.</p>}
    </div>
  )
}

export function GuestListPanel({ tenant, branch, user }) {
  const qc = useQueryClient()
  const night = new Date().toISOString().slice(0, 10)
  const guestsQ = useQuery({
    queryKey: ['guestList', tenant?.id, branch?.id, night],
    queryFn: () => fetchGuestList(tenant.id, branch?.id, night),
    enabled: !!tenant?.id,
  })
  const guests = guestsQ.data || []
  const [form, setForm] = useState({ name: '', phone: '', listType: 'standard' })
  const [busy, setBusy] = useState(false)

  const add = async () => {
    if (!form.name.trim()) { toast.error('Guest name required'); return }
    setBusy(true)
    try {
      await addGuest(tenant.id, { branchId: branch?.id, night, name: form.name.trim(), phone: form.phone.trim(), listType: form.listType })
      setForm({ name: '', phone: '', listType: 'standard' })
      qc.invalidateQueries({ queryKey: ['guestList', tenant.id] })
    } catch (e) { toast.error(e.message || 'Failed') } finally { setBusy(false) }
  }
  const checkedIn = guests.filter((g) => g.checked_in_at).length

  return (
    <div className={card}>
      <h2 className={h2}><Users className="h-4 w-4 text-violet-600" /> Guest List — tonight ({checkedIn}/{guests.length} in)</h2>
      <div className="mb-3 flex gap-2">
        <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={inp} placeholder="Guest name *" />
        <input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} className={inp} placeholder="Phone" />
        <select value={form.listType} onChange={e => setForm({ ...form, listType: e.target.value })} className={inp}>
          <option value="standard">Standard</option>
          <option value="vip">VIP (skip queue)</option>
          <option value="comp">Comp (free entry)</option>
        </select>
        <button onClick={add} disabled={busy} className={violetBtn}><Plus className="h-4 w-4" /></button>
      </div>
      {guests.length === 0 ? <p className="text-sm text-slate-400">No guests listed tonight.</p> : (
        <div className="space-y-1.5">
          {guests.map((g) => (
            <div key={g.id} className="flex items-center gap-3 rounded-lg border border-slate-100 px-3 py-2 dark:border-slate-800">
              <span className="flex-1 text-sm font-medium text-slate-800 dark:text-slate-200">{g.name} {g.phone && <span className="text-xs text-slate-400">· {g.phone}</span>}</span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${g.list_type === 'vip' ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' : g.list_type === 'comp' ? 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800'}`}>
                {g.list_type.toUpperCase()}
              </span>
              {g.checked_in_at ? (
                <span className="flex items-center gap-1 text-xs text-green-600"><Check className="h-3.5 w-3.5" /> In</span>
              ) : (
                <button onClick={() => checkInGuest(g.id, user?.id).then(() => qc.invalidateQueries({ queryKey: ['guestList', tenant.id] }))}
                  className="flex items-center gap-1 rounded-lg border border-violet-200 px-2.5 py-1 text-xs font-semibold text-violet-600 hover:bg-violet-50 dark:border-violet-900/40">
                  <LogIn className="h-3.5 w-3.5" /> Check in
                </button>
              )}
              <button onClick={() => removeGuest(g.id).then(() => qc.invalidateQueries({ queryKey: ['guestList', tenant.id] }))} className="p-1 text-slate-300 hover:text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
