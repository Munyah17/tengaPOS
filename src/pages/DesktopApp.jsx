import { useCallback, useEffect, useState } from 'react'
import {
  Monitor, Download, KeyRound, Copy, Check, CheckCircle2,
  HardDrive, ShoppingCart, Smartphone, LifeBuoy, Apple, Laptop,
} from 'lucide-react'
import { useAuthStore } from '@/stores/authStore'
import Modal from '@/components/common/Modal'
import {
  getDownloadInfo, purchaseLicense, listLicenses,
  linkPurchasePayment, purchaseStripeCheckout,
} from '@/lib/desktopLicense'
import { useAppDownloads } from '@/lib/platformSettings'
import { initiatePaynowCheckout } from '@/lib/paynow'
import toast from 'react-hot-toast'

// Purchases are charged to the business, buying stays owner-level.
const CAN_MANAGE = ['vendor']

const PURCHASE_STYLES = {
  pending: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400',
  paid: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400',
  refunded: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
}

function fmt(d) {
  if (!d) return '-'
  return new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

// Windows without a configured url resolves to the signed-release 302,
// which mints a fresh link per click instead of an expiring signed URL.
const WIN_DL_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/desktop-license/v1/download?os=win32-x64&channel=stable`

const OS_BUTTONS = [
  { key: 'windows', label: 'Windows', icon: Monitor },
  { key: 'android', label: 'Android', icon: Smartphone },
  { key: 'ios',     label: 'iOS',     icon: Apple },
  { key: 'macos',   label: 'macOS',   icon: Laptop },
]

export default function DesktopApp() {
  const { role, tenant } = useAuthStore()
  const canManage = CAN_MANAGE.includes(role)
  const downloads = useAppDownloads()

  const [loading, setLoading] = useState(true)
  const [purchases, setPurchases] = useState([])
  const [download, setDownload] = useState(null)
  const [newCode, setNewCode] = useState(null)      // { code, expires_at, purchase }, shown once
  const [buyOpen, setBuyOpen] = useState(false)
  const [buyLabel, setBuyLabel] = useState('')
  const [buying, setBuying] = useState(false)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [dl, lic] = await Promise.allSettled([getDownloadInfo(), listLicenses()])
      if (lic.status === 'fulfilled') setPurchases(lic.value.purchases || [])
      if (dl.status === 'fulfilled') setDownload(dl.value)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(load, 0)
    return () => clearTimeout(t)
  }, [load])

  const buy = async (e) => {
    e.preventDefault()
    setBuying(true)
    try {
      const res = await purchaseLicense({ deviceLabel: buyLabel.trim() })
      setNewCode(res)
      setBuyOpen(false)
      setBuyLabel('')
      load()
    } catch (err) {
      toast.error(err.message || 'Purchase failed')
    } finally {
      setBuying(false)
    }
  }

  const copyCode = async () => {
    await navigator.clipboard.writeText(newCode.code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  // Pay for a pending purchase, either the one just created in the code
  // modal, or an older pending row in the licenses list.
  const payVia = async (provider, purchaseId) => {
    const id = purchaseId || newCode?.purchase?.id
    if (!id || !tenant?.id) return
    setBuying(true)
    try {
      if (provider === 'stripe') {
        const { url } = await purchaseStripeCheckout(id)
        window.location.assign(url)
        return
      }
      const { reference, browserUrl } = await initiatePaynowCheckout({
        tenantId: tenant.id,
        amount: 150,
        items: [{ name: 'TengaPOS Desktop License (once-off)', qty: 1, price: 150 }],
      })
      await linkPurchasePayment(id, reference)
      window.location.assign(browserUrl)
    } catch (err) {
      toast.error(err.message || 'Payment failed to start')
      setBuying(false)
    }
  }

  return (
    <div className="p-4 sm:p-6">
      {/* Hero */}
      <div className="mb-6 overflow-hidden rounded-2xl bg-gradient-to-br from-slate-950 via-slate-900 to-[#040c1a] p-6 text-white sm:p-10">
        <div className="mb-4 flex items-center gap-2">
          <Monitor className="h-5 w-5 text-brand-400" />
          <span className="text-xs font-bold uppercase tracking-widest text-brand-300">tengaPOS Desktop</span>
        </div>
        <h1 className="max-w-2xl text-3xl font-extrabold leading-tight sm:text-4xl">
          One payment. Self Hosted Simple Offline Solution
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-300 sm:text-base">
          tengaPOS Desktop installs the full POS on your own computer. Your data stays
          on your machine, and the till keeps working with or without internet.
          Pay once no monthly fees.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          {OS_BUTTONS.map(({ key, label, icon: Icon }) => {
            const cfg = downloads[key] || {}
            const url = key === 'windows' ? (cfg.url || (download ? WIN_DL_URL : null)) : cfg.url
            const available = !!cfg.enabled && !!url
            return available ? (
              <a
                key={key}
                href={url}
                target={url.startsWith('http') ? '_blank' : undefined}
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-slate-900 hover:bg-slate-100"
              >
                <Icon className="h-4 w-4" />
                {label}
                {key === 'windows' && download?.version ? ` v${download.version}` : ''}
              </a>
            ) : (
              <span
                key={key}
                className="inline-flex cursor-not-allowed items-center gap-2 rounded-xl bg-white/10 px-4 py-2.5 text-sm font-bold text-slate-400"
                title={`${label} download is not available yet`}
              >
                <Icon className="h-4 w-4" />
                {label}
                <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide">Soon</span>
              </span>
            )
          })}
          {canManage ? (
            <button
              onClick={() => setBuyOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-brand-500"
            >
              <ShoppingCart className="h-4 w-4" /> Buy a License $150
            </button>
          ) : (
            <p className="text-xs text-slate-400">License purchases are made by the business owner.</p>
          )}
        </div>
      </div>

      {/* What's included */}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { icon: CheckCircle2, title: 'The complete POS', text: 'Sales, inventory, customers and receipts the same system your staff already know.' },
          { icon: HardDrive, title: 'Runs fully offline', text: 'Your data is stored on your own computer. No internet needed to sell.' },
          { icon: ShoppingCart, title: 'Once-off price', text: '$150 per computer no subscriptions, no hosting fees.' },
          { icon: Smartphone, title: 'Mobile apps too', text: 'Offline Android and iOS companion apps are also available.' },
        ].map(({ icon: Icon, title, text }) => (
          <div key={title} className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <Icon className="mb-3 h-5 w-5 text-brand-600 dark:text-brand-400" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">{title}</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">{text}</p>
          </div>
        ))}
      </div>

      {/* How it works */}
      <div className="mb-6 grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center gap-3">
            <div className="rounded-xl bg-brand-100 p-2.5 dark:bg-brand-900/40">
              <Download className="h-5 w-5 text-brand-600 dark:text-brand-400" />
            </div>
            <h2 className="font-bold text-slate-900 dark:text-white">1. Install</h2>
          </div>
          <p className="text-sm text-slate-500">
            Download the installer for your device and set up on any till or office PC in minutes.
          </p>
          {!download && !loading && !downloads.windows?.url && (
            <p className="mt-2 text-xs text-slate-400">No installer published yet. Check back soon.</p>
          )}
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center gap-3">
            <div className="rounded-xl bg-purple-100 p-2.5 dark:bg-purple-900/40">
              <ShoppingCart className="h-5 w-5 text-purple-600 dark:text-purple-400" />
            </div>
            <h2 className="font-bold text-slate-900 dark:text-white">2. Buy a license</h2>
          </div>
          <p className="text-sm text-slate-500">
            $150 once-off per computer. You get an activation code as soon as you check out.
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center gap-3">
            <div className="rounded-xl bg-green-100 p-2.5 dark:bg-green-900/40">
              <KeyRound className="h-5 w-5 text-green-600 dark:text-green-400" />
            </div>
            <h2 className="font-bold text-slate-900 dark:text-white">3. Activate</h2>
          </div>
          <p className="text-sm text-slate-500">
            Enter the code in the app once. It licenses that computer permanently.
          </p>
        </div>
      </div>

      {/* Connectivity note */}
      <div className="mb-6 flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <LifeBuoy className="mt-0.5 h-5 w-5 flex-shrink-0 text-brand-600 dark:text-brand-400" />
        <p className="text-sm text-slate-500">
          The app only goes online for first-time activation, software updates and
          remote support never for day-to-day selling.
        </p>
      </div>

      {/* Purchased licenses */}
      {purchases.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
            <h2 className="font-bold text-slate-900 dark:text-white">Your Licenses</h2>
          </div>
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {purchases.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-4 px-5 py-3">
                <ShoppingCart className="h-4 w-4 text-slate-400" />
                <div className="min-w-0 flex-1">
                  <span className="font-bold text-slate-900 dark:text-white">${Number(p.amount).toFixed(2)} {p.currency}</span>
                  <div className="text-xs text-slate-400">
                    {fmt(p.created_at)}{p.paid_at ? ` · Paid ${fmt(p.paid_at)}` : ''}
                  </div>
                </div>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${PURCHASE_STYLES[p.status]}`}>
                  {p.status}
                </span>
                {p.status === 'pending' && canManage && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => payVia('paynow', p.id)} disabled={buying}
                      className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-green-700 disabled:opacity-50"
                    >
                      Paynow
                    </button>
                    <button
                      onClick={() => payVia('stripe', p.id)} disabled={buying}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      Card
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {loading && purchases.length === 0 && (
        <p className="mt-4 text-center text-xs text-slate-400">Loading…</p>
      )}

      {/* Buy license modal */}
      <Modal isOpen={buyOpen} onClose={() => setBuyOpen(false)} title="Buy Desktop License $150 once-off">
        <form onSubmit={buy} className="space-y-4">
          <p className="text-sm text-slate-500">
            One payment licenses one computer permanently. You'll get your
            activation code immediately; it unlocks once payment is confirmed.
          </p>
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Device label</label>
            <input
              value={buyLabel}
              onChange={(e) => setBuyLabel(e.target.value)}
              placeholder="e.g. Front Counter PC"
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={() => setBuyOpen(false)} className="flex-1 rounded-xl border border-slate-200 py-2.5 text-sm font-semibold dark:border-slate-700 dark:text-white">
              Cancel
            </button>
            <button type="submit" disabled={buying} className="flex-1 rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50">
              {buying ? 'Processing…' : 'Buy $150'}
            </button>
          </div>
        </form>
      </Modal>

      {/* One-time code reveal */}
      <Modal isOpen={!!newCode} onClose={() => setNewCode(null)} title="Your Activation Code">
        {newCode && (
          <div className="space-y-4">
            <div className="rounded-xl bg-amber-50 p-3 text-xs font-medium text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
              This code is shown <strong>once</strong>. Keep it safe. It expires at {fmt(newCode.expires_at)}.
            </div>
            <div className="flex items-center justify-center gap-3 rounded-2xl bg-slate-100 py-6 dark:bg-slate-800">
              <span className="font-mono text-2xl font-extrabold tracking-widest text-slate-900 dark:text-white">
                {newCode.code}
              </span>
              <button onClick={copyCode} className="rounded-lg p-2 text-slate-500 hover:bg-white dark:hover:bg-slate-700" title="Copy">
                {copied ? <Check className="h-5 w-5 text-green-500" /> : <Copy className="h-5 w-5" />}
              </button>
            </div>
            {newCode.purchase?.status === 'pending' && (
              <div className="space-y-2 rounded-xl bg-amber-50 p-3 dark:bg-amber-900/30">
                <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                  Payment pending. The code unlocks the moment payment is confirmed.
                </p>
                <div className="flex gap-2">
                  <button onClick={() => payVia('paynow')} disabled={buying}
                    className="flex-1 rounded-lg bg-green-600 py-2 text-xs font-bold text-white hover:bg-green-700 disabled:opacity-50">
                    Pay $150 with Paynow
                  </button>
                  <button onClick={() => payVia('stripe')} disabled={buying}
                    className="flex-1 rounded-lg bg-indigo-600 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
                    Pay $150 with Card
                  </button>
                </div>
              </div>
            )}
            <p className="text-center text-xs text-slate-500">
              Type this code into the desktop app on the computer you want to license.
            </p>
            <button onClick={() => setNewCode(null)} className="w-full rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white hover:bg-brand-700">
              Done, I've saved it
            </button>
          </div>
        )}
      </Modal>
    </div>
  )
}
