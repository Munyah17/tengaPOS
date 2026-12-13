import { useCallback, useEffect, useState } from 'react'
import {
  KeyRound, Plus, Copy, Check, Ban, Wallet, BookOpen, Loader,
  FlaskConical, Globe, Building2, ArrowUpRight,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import Modal from '@/components/common/Modal'
import Button from '@/components/common/Button'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { generateApiKey, API_SCOPES } from '@/lib/apiKeys'
import { getSetting } from '@/lib/platformSettings'

const fmtCents = (c) => `$${(Number(c || 0) / 100).toFixed(2)}`
const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : '—')

// Live keys can only serve the developer's OWN business — a developer
// integrates their own tenant's data; cross-tenant access never exists.
const DEFAULT_BILLING = { cost_per_call_cents: 0.2, min_balance_cents: 500, min_topup_cents: 500 }

export default function DeveloperPortal() {
  const { user } = useAuthStore()
  const [state, setState] = useState('loading') // loading | enroll | ready
  const [account, setAccount] = useState(null)
  const [tenantId, setTenantId] = useState(null)
  const [keys, setKeys] = useState([])
  const [txns, setTxns] = useState([])
  const [topups, setTopups] = useState([])
  const [billing, setBilling] = useState(DEFAULT_BILLING)

  const [org, setOrg] = useState('')
  const [contact, setContact] = useState('')
  const [enrolling, setEnrolling] = useState(false)

  const [showCreate, setShowCreate] = useState(false)
  const [form, setForm] = useState({ label: '', environment: 'sandbox', scopes: [] })
  const [creating, setCreating] = useState(false)
  const [newKey, setNewKey] = useState(null)
  const [copied, setCopied] = useState(false)

  const [topupAmount, setTopupAmount] = useState('10')
  const [topupProvider, setTopupProvider] = useState('paynow')
  const [topping, setTopping] = useState(false)

  const load = useCallback(async () => {
    const [{ data: acct }, { data: userRow }, { data: billCfg }] = await Promise.all([
      supabase.from('developer_accounts').select('*').eq('id', user?.id).maybeSingle(),
      supabase.from('users').select('tenant_id').eq('id', user?.id).maybeSingle(),
      getSetting('developer_billing', DEFAULT_BILLING),
    ])
    setBilling({ ...DEFAULT_BILLING, ...(billCfg || {}) })
    setTenantId(userRow?.tenant_id || null)
    if (!acct) {
      setState('enroll')
      return
    }
    setAccount(acct)
    setState('ready')
    const [{ data: k }, { data: t }, { data: tu }] = await Promise.all([
      supabase.from('developer_api_keys').select('*').eq('developer_id', user?.id).order('created_at', { ascending: false }),
      supabase.from('developer_wallet_txns').select('*').eq('developer_id', user?.id).order('created_at', { ascending: false }).limit(50),
      supabase.from('developer_wallet_topups').select('*').eq('developer_id', user?.id).order('created_at', { ascending: false }).limit(10),
    ])
    setKeys(k || [])
    setTxns(t || [])
    setTopups(tu || [])
  }, [user?.id])

  useEffect(() => {
    const t = setTimeout(load, 0)
    return () => clearTimeout(t)
  }, [load])

  const enroll = async () => {
    if (!org.trim()) return toast.error('Organisation is required')
    setEnrolling(true)
    const { error } = await supabase.from('developer_accounts').insert({
      id: user.id,
      organisation: org.trim(),
      contact_name: contact.trim() || user?.name || null,
    })
    setEnrolling(false)
    if (error) return toast.error(error.message)
    toast.success('Developer account created — your sandbox key is one click away')
    load()
  }

  const createKey = async () => {
    if (!form.label.trim()) return toast.error('Give the key a label')
    if (form.environment === 'live' && !tenantId) {
      return toast.error('Live keys need a business account — only sandbox is available here')
    }
    setCreating(true)
    try {
      const { rawKey, publicId, keyHash, last4 } = await generateApiKey('developer')
      const { data, error } = await supabase.from('developer_api_keys').insert({
        developer_id: user.id,
        label: form.label.trim(),
        environment: form.environment,
        tenant_id: form.environment === 'live' ? tenantId : null,
        public_id: publicId,
        key_hash: keyHash,
        last4,
        scopes: form.environment === 'sandbox' ? ['*'] : form.scopes,
      }).select().single()
      if (error) throw error
      setNewKey({ rawKey, row: data })
      setShowCreate(false)
      setForm({ label: '', environment: 'sandbox', scopes: [] })
      load()
    } catch (e) {
      toast.error(e.message)
    } finally {
      setCreating(false)
    }
  }

  const revokeKey = async (k) => {
    const { error } = await supabase.from('developer_api_keys').update({ status: 'revoked' }).eq('id', k.id)
    if (error) return toast.error(error.message)
    toast.success('Key revoked')
    load()
  }

  const topUp = async () => {
    const cents = Math.round(Number(topupAmount) * 100)
    if (!Number.isFinite(cents) || cents < billing.min_topup_cents) {
      return toast.error(`Minimum top-up is ${fmtCents(billing.min_topup_cents)}`)
    }
    setTopping(true)
    try {
      const { data: wt, error } = await supabase.from('developer_wallet_topups').insert({
        developer_id: user.id,
        amount_cents: cents,
      }).select('id').single()
      if (error) throw error
      const { data, error: ckErr } = await supabase.functions.invoke('signup-checkout', {
        body: {
          type: 'api_wallet_topup',
          provider: topupProvider,
          wallet_topup_id: wt.id,
          return_url: window.location.href,
        },
      })
      if (ckErr || !data?.url) throw new Error(data?.error || ckErr?.message || 'Checkout failed')
      window.location.href = data.url
    } catch (e) {
      toast.error(e.message)
      setTopping(false)
    }
  }

  const copyKey = async () => {
    await navigator.clipboard.writeText(newKey.rawKey)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  if (state === 'loading') {
    return <div className="flex min-h-[60vh] items-center justify-center"><Loader className="animate-spin text-brand-500" /></div>
  }

  if (state === 'enroll') {
    return (
      <div className="mx-auto max-w-md px-6 py-20">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
          <KeyRound className="mx-auto h-10 w-10 text-brand-500" />
          <h1 className="mt-4 text-xl font-extrabold text-slate-900 dark:text-white">Create your Developer Account</h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Build on the tengaPOS API. Sandbox is free forever — top up your wallet when you're ready to go live.
          </p>
          <div className="mt-6 space-y-3 text-left">
            <input className="input w-full" placeholder="Organisation / company name" value={org} onChange={(e) => setOrg(e.target.value)} />
            <input className="input w-full" placeholder="Contact name (optional)" value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
          <Button className="mt-5 w-full" onClick={enroll} disabled={enrolling}>
            {enrolling ? <Loader size={15} className="animate-spin" /> : <Plus size={15} />} Create developer account
          </Button>
        </div>
      </div>
    )
  }

  const balanceCents = account?.wallet_balance_cents ?? 0
  const belowMin = balanceCents < billing.min_balance_cents

  return (
    <div className="mx-auto max-w-5xl px-6 py-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Developer Account</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {account.organisation} · API keys, sandbox and live usage billing
          </p>
        </div>
        <Link to="/developers" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600 hover:underline dark:text-brand-400">
          <BookOpen className="h-4 w-4" /> API docs <ArrowUpRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Wallet */}
        <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
            <Wallet className="h-4 w-4 text-brand-500" /> API wallet
          </div>
          <p className="mt-3 text-3xl font-extrabold text-slate-900 dark:text-white">{fmtCents(balanceCents)}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {fmtCents(billing.cost_per_call_cents)} per live call · live access needs ≥ {fmtCents(billing.min_balance_cents)}
          </p>
          {belowMin && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
              Below the {fmtCents(billing.min_balance_cents)} minimum — live keys return 402 until you top up.
            </p>
          )}
          <div className="mt-4 space-y-2">
            <input className="input w-full" type="number" min="5" step="1" value={topupAmount} onChange={(e) => setTopupAmount(e.target.value)} placeholder="Amount (USD)" />
            <div className="flex gap-2">
              <select className="input flex-1" value={topupProvider} onChange={(e) => setTopupProvider(e.target.value)}>
                <option value="paynow">Paynow</option>
                <option value="stripe">Card (Stripe)</option>
              </select>
              <Button onClick={topUp} disabled={topping}>
                {topping ? <Loader size={14} className="animate-spin" /> : 'Top up'}
              </Button>
            </div>
          </div>
          {txns.length > 0 && (
            <div className="mt-5 max-h-56 space-y-1.5 overflow-y-auto border-t border-slate-100 pt-4 dark:border-slate-800">
              {txns.map((t) => (
                <div key={t.id} className="flex items-center justify-between text-xs">
                  <span className="text-slate-500 dark:text-slate-400">
                    {t.kind === 'topup' ? 'Top-up' : t.kind === 'api_call' ? (t.reference || 'API call') : 'Adjustment'} · {fmt(t.created_at)}
                  </span>
                  <span className={`font-bold ${Number(t.amount_cents) >= 0 ? 'text-emerald-600' : 'text-slate-600 dark:text-slate-300'}`}>
                    {Number(t.amount_cents) >= 0 ? '+' : ''}{fmtCents(t.amount_cents)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Keys */}
        <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900 lg:col-span-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <KeyRound className="h-4 w-4 text-brand-500" /> API keys
            </div>
            <Button size="sm" onClick={() => setShowCreate(true)}><Plus size={14} /> New key</Button>
          </div>

          <div className="mt-3 flex gap-4 rounded-xl bg-slate-50 p-3 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            <span className="flex items-center gap-1.5"><FlaskConical className="h-3.5 w-3.5 text-teal-500" /> <b>Sandbox</b>&nbsp;free — fixture data, no wallet needed</span>
            <span className="flex items-center gap-1.5"><Globe className="h-3.5 w-3.5 text-violet-500" /> <b>Live</b>&nbsp;real data from your business — billed per call</span>
          </div>

          {keys.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-400">No keys yet — create a sandbox key and start building.</p>
          ) : (
            <table className="mt-4 w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-400 dark:border-slate-700">
                  <th className="pb-2">Key</th>
                  <th className="pb-2">Label</th>
                  <th className="pb-2">Env</th>
                  <th className="pb-2">Status</th>
                  <th className="pb-2">Last used</th>
                  <th className="pb-2" />
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id} className="border-b border-slate-100 dark:border-slate-800">
                    <td className="py-3 font-mono text-xs text-slate-600 dark:text-slate-300">{k.public_id}…{k.last4}</td>
                    <td className="py-3 font-medium text-slate-800 dark:text-slate-200">{k.label}</td>
                    <td className="py-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${k.environment === 'live' ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300' : 'bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300'}`}>
                        {k.environment}
                      </span>
                    </td>
                    <td className="py-3">
                      <span className={`text-xs font-bold ${k.status === 'active' ? 'text-emerald-600' : 'text-red-500'}`}>{k.status}</span>
                    </td>
                    <td className="py-3 text-xs text-slate-400">{fmt(k.last_used_at)}</td>
                    <td className="py-3">
                      {k.status === 'active' && (
                        <button onClick={() => revokeKey(k)} className="rounded-lg p-1.5 text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20" title="Revoke">
                          <Ban size={14} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {topups.filter((t) => t.status === 'pending').length > 0 && (
            <p className="mt-4 text-xs text-amber-600 dark:text-amber-400">
              {topups.filter((t) => t.status === 'pending').length} pending top-up(s) — they'll credit automatically once payment confirms.
            </p>
          )}
        </div>
      </div>

      {/* Create key */}
      {showCreate && (
        <Modal onClose={() => setShowCreate(false)} size="md">
          <h3 className="mb-4 font-bold text-slate-900 dark:text-white">New API key</h3>
          <div className="space-y-3">
            <input className="input w-full" placeholder="Label (e.g. Mobile app, Zapier)" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
            <div className="flex gap-2">
              {[
                { v: 'sandbox', icon: FlaskConical, label: 'Sandbox (free)' },
                { v: 'live', icon: Globe, label: 'Live (billed)' },
              ].map((o) => (
                <button
                  key={o.v}
                  onClick={() => setForm({ ...form, environment: o.v })}
                  className={`flex flex-1 items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold ${
                    form.environment === o.v
                      ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300'
                      : 'border-slate-200 text-slate-500 dark:border-slate-700'
                  }`}
                >
                  <o.icon size={15} /> {o.label}
                </button>
              ))}
            </div>
            {form.environment === 'live' && (
              <>
                <p className="flex items-start gap-2 rounded-xl bg-violet-50 p-3 text-xs text-violet-700 dark:bg-violet-900/20 dark:text-violet-300">
                  <Building2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  Bound to your business — this key reads/writes only your tenant's data. Every call deducts {fmtCents(billing.cost_per_call_cents)} from your wallet.
                </p>
                <div className="grid max-h-44 grid-cols-2 gap-2 overflow-y-auto">
                  {API_SCOPES.map((s) => (
                    <label key={s.id} className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={form.scopes.includes(s.id)}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            scopes: e.target.checked ? [...form.scopes, s.id] : form.scopes.filter((x) => x !== s.id),
                          })
                        }
                      />
                      {s.label}
                    </label>
                  ))}
                </div>
              </>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={createKey} disabled={creating}>{creating ? <Loader size={14} className="animate-spin" /> : 'Create key'}</Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Show-once key */}
      {newKey && (
        <Modal onClose={() => setNewKey(null)} size="md">
          <h3 className="mb-1 font-bold text-slate-900 dark:text-white">Key created — copy it now</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            This is the only time the full key is shown. We store its hash only.
          </p>
          <div className="mt-4 flex items-center gap-2 rounded-xl bg-slate-950 p-4">
            <code className="flex-1 break-all text-xs text-emerald-300">{newKey.rawKey}</code>
            <button onClick={copyKey} className="shrink-0 rounded-md bg-white/10 p-2 text-slate-300 hover:bg-white/20">
              {copied ? <Check className="h-4 w-4 text-green-400" /> : <Copy className="h-4 w-4" />}
            </button>
          </div>
          <p className="mt-3 text-xs text-slate-400">
            Use it as <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">Authorization: Bearer {newKey.row.public_id}…</code> — see the{' '}
            <Link to="/developers" className="font-semibold text-brand-600 dark:text-brand-400">API docs</Link>.
          </p>
          <div className="mt-4 flex justify-end">
            <Button onClick={() => setNewKey(null)}>Done</Button>
          </div>
        </Modal>
      )}
    </div>
  )
}
