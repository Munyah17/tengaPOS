import { motion } from 'framer-motion'
import {
  KeyRound, Check, Monitor, ShoppingCart, CreditCard, ArrowRight,
  ShieldCheck, WifiOff, Users,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import Navbar from '@/components/landing/Navbar'
import Footer from '@/components/landing/Footer'

const INCLUDED = [
  'Full offline point-of-sale — sales, inventory, receipts, reports',
  'No subscription — pay once, use forever',
  'Free updates on the stable channel',
  'Bound to 1 computer per license',
]

const STEPS = [
  { n: '1', title: 'Create your free account', text: 'Sign up in under a minute — no card needed to register.' },
  { n: '2', title: 'Open Desktop App → Buy License', text: 'Inside your account, the Desktop App page sells the once-off license.' },
  { n: '3', title: 'Pay securely', text: 'Paynow (EcoCash, InnBucks, ZIMSWITCH) or card via Stripe — $150 once-off.' },
  { n: '4', title: 'Activate instantly', text: 'Your TGA-… license key is shown immediately. Type it into the desktop app — done.' },
]

export default function GetLicense() {
  return (
    <div className="min-h-screen bg-white dark:bg-slate-950">
      <Navbar />

      <section className="relative overflow-hidden pb-20 pt-32">
        <div className="absolute left-1/2 top-0 h-80 w-80 -translate-x-1/2 rounded-full bg-brand-600/15 blur-[100px]" />
        <div className="relative mx-auto max-w-3xl px-6 text-center">
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-bold uppercase tracking-widest text-brand-700 dark:border-brand-800 dark:bg-brand-900/30 dark:text-brand-400">
              <KeyRound className="h-3.5 w-3.5" /> Desktop License
            </span>
            <h1 className="mt-5 text-4xl font-extrabold text-slate-900 dark:text-white sm:text-5xl">
              Get Your tengaPOS Desktop License
            </h1>
            <p className="mx-auto mt-4 max-w-xl text-lg text-slate-500 dark:text-slate-400">
              One payment. Lifetime offline till. Activate in seconds.
            </p>
          </motion.div>
        </div>
      </section>

      <section className="mx-auto max-w-4xl px-6 pb-24">
        <div className="grid gap-6 md:grid-cols-2">
          {/* Price card */}
          <motion.div
            initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}
            className="rounded-2xl border-2 border-brand-500 bg-white p-8 shadow-xl dark:bg-slate-900"
          >
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-100 text-brand-600 dark:bg-brand-900/40 dark:text-brand-400">
                <Monitor className="h-5 w-5" />
              </span>
              <div>
                <p className="font-bold text-slate-900 dark:text-white">Desktop License</p>
                <p className="text-xs text-slate-500">Per computer · once-off</p>
              </div>
            </div>
            <div className="mt-6 flex items-baseline gap-2">
              <span className="text-5xl font-extrabold text-slate-900 dark:text-white">$150</span>
              <span className="text-sm font-semibold text-slate-400">USD · forever</span>
            </div>
            <ul className="mt-6 space-y-3">
              {INCLUDED.map((f) => (
                <li key={f} className="flex items-start gap-2.5 text-sm text-slate-600 dark:text-slate-300">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-green-500" /> {f}
                </li>
              ))}
            </ul>
            <Link
              to="/register"
              className="mt-8 flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 py-3.5 text-sm font-bold text-white transition-colors hover:bg-brand-700"
            >
              <ShoppingCart className="h-4 w-4" /> Buy License Now
            </Link>
            <p className="mt-3 text-center text-xs text-slate-400">
              Already have an account?{' '}
              <Link to="/login" className="font-semibold text-brand-600 hover:underline dark:text-brand-400">
                Sign in
              </Link>
              {' '}then open Desktop App → Buy License.
            </p>
          </motion.div>

          {/* How it works */}
          <motion.div
            initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }}
            className="rounded-2xl border border-slate-200 bg-white p-8 dark:border-slate-700 dark:bg-slate-900"
          >
            <h3 className="flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">
              <CreditCard className="h-4 w-4 text-brand-500" /> How to get yours
            </h3>
            <ol className="mt-5 space-y-5">
              {STEPS.map((s) => (
                <li key={s.n} className="flex gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-100 text-[11px] font-extrabold text-brand-700 dark:bg-brand-900/40 dark:text-brand-400">
                    {s.n}
                  </span>
                  <div>
                    <p className="text-sm font-bold text-slate-800 dark:text-slate-200">{s.title}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{s.text}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="mt-6 flex items-start gap-2.5 rounded-xl bg-slate-50 p-3.5 dark:bg-slate-800">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-brand-500" />
              <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                Internet is needed <strong>once</strong> — to activate. After that the
                till works fully offline: sales, receipts and reports all run on your PC.
              </p>
            </div>
          </motion.div>
        </div>

        {/* Volume / multi-terminal */}
        <motion.div
          initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}
          className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-100 text-purple-600 dark:bg-purple-900/40 dark:text-purple-400">
              <Users className="h-5 w-5" />
            </span>
            <div>
              <p className="font-bold text-slate-900 dark:text-white">Running multiple tills?</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Supermarkets & wholesalers — ask about volume licenses with custom seat counts.
              </p>
            </div>
          </div>
          <a
            href="https://wa.me/263773909307" target="_blank" rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Chat on WhatsApp <ArrowRight className="h-4 w-4" />
          </a>
        </motion.div>

        <div className="mt-8 flex items-start gap-2.5 rounded-xl border border-dashed border-slate-200 p-4 dark:border-slate-700">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-green-500" />
          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Licenses are cryptographically bound to the computer they are activated on —
            they cannot be copied, shared or moved. Each license activates on one device;
            extra terminals each need their own seat.
          </p>
        </div>
      </section>

      <Footer />
    </div>
  )
}
