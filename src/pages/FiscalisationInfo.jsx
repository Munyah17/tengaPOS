import { motion } from 'framer-motion'
import {
  Cpu, ShieldCheck, FileText, WifiOff, QrCode, CheckCircle,
  ClipboardCheck, ArrowRight, Landmark, ReceiptText, Server,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import Navbar from '@/components/landing/Navbar'
import Footer from '@/components/landing/Footer'

const HOW_IT_WORKS = [
  {
    icon: ClipboardCheck,
    title: 'Register once',
    text: 'ZIMRA issues your business its device credentials — we plug them in for you. One device per branch, minutes not days.',
  },
  {
    icon: Cpu,
    title: 'Every sale is fiscally signed',
    text: 'The moment a sale completes, tengaPOS hands it to your fiscal device. The device signs it and produces the verification code ZIMRA requires — before the receipt even prints.',
  },
  {
    icon: QrCode,
    title: 'Receipts carry the ZIMRA QR',
    text: 'Every receipt and issued invoice prints the FDMS QR code and verification data. Anyone can scan it to confirm the sale was genuinely reported.',
  },
  {
    icon: Server,
    title: 'Reported to ZIMRA\'s FDMS',
    text: 'Signed sales submit to ZIMRA\'s Fiscal Data Management System against your registered device. Day-end fiscal reports close each fiscal day like the law expects.',
  },
]

const FACTS = [
  { icon: WifiOff, title: 'Offline-safe', text: 'Keep selling with no internet. Signed sales queue on the device and report to FDMS the moment you reconnect — nothing is lost, nothing is skipped.' },
  { icon: FileText, title: 'Invoices count too', text: 'No till receipts in your line of work? Issued invoices carry the same QR code and fiscal block — fully audit-recognised.' },
  { icon: ShieldCheck, title: 'Tamper-evident by design', text: 'Fiscal signatures are chained per device. A receipt that wasn\'t reported can\'t fake the code — that\'s what protects you in an audit.' },
]

const WHO = [
  'VAT-registered operators (the statutory requirement under the Finance Act)',
  'Retailers and wholesalers issuing receipts to the public',
  'Service businesses that invoice — installation, repair, consulting',
  'Any business that wants its books audit-proof instead of audit-risky',
]

const FAQS = [
  {
    q: 'Do I need fiscalisation if I\'m not VAT registered?',
    a: 'The legal mandate targets VAT-registered operators, but many businesses fiscalise voluntarily — the signed receipts and audit trail hold up better in any dispute or review.',
  },
  {
    q: 'What happens when the internet goes down?',
    a: 'Nothing changes at the counter. Sales keep signing on the device and queue for FDMS submission. When you reconnect, the backlog reports automatically in order.',
  },
  {
    q: 'Do I need special hardware?',
    a: 'No. tengaPOS fiscalises through a virtual fiscal device registered under your business — the same PC, till, or phone you already run the till on.',
  },
  {
    q: 'How do I get started?',
    a: 'Sign up for tengaPOS and tell us you need fiscalisation — our team walks you through registration and you\'re issuing compliant receipts the same day.',
  },
]

export default function FiscalisationInfo() {
  return (
    <div className="min-h-screen bg-white dark:bg-slate-950">
      <Navbar />

      {/* Hero */}
      <section className="relative overflow-hidden pt-24 pb-12 sm:pt-32 sm:pb-20">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-brand-50/60 via-white to-white dark:from-brand-950/20 dark:via-slate-950 dark:to-slate-950" />
        <div className="relative mx-auto max-w-4xl px-4 text-center sm:px-6">
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-bold uppercase tracking-widest text-brand-700 dark:border-brand-800 dark:bg-brand-900/30 dark:text-brand-400">
              <Landmark className="h-3.5 w-3.5" /> ZIMRA Fiscalisation
            </span>
            <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:mt-6 sm:text-4xl lg:text-5xl">
              Sell like normal.{' '}
              <span className="bg-gradient-to-r from-brand-500 to-cyan-500 bg-clip-text text-transparent">
                Every receipt, quietly proving you did right.
              </span>
            </h1>
            <p className="mx-auto mt-4 max-w-2xl text-base text-slate-500 dark:text-slate-400 sm:mt-5 sm:text-lg">
              Each sale you ring up signs itself, seals itself, and travels quietly to ZIMRA —
              compliance you never have to think about, on the same till you already love.
            </p>
            <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:mt-8 sm:flex-row">
              <Link
                to="/register"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-7 py-3.5 text-sm font-bold text-white transition-colors hover:bg-brand-700 sm:w-auto"
              >
                Get Started <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/login"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-7 py-3.5 text-sm font-bold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 sm:w-auto"
              >
                Sign In
              </Link>
            </div>
          </motion.div>
        </div>
      </section>

      {/* What it is — the plain-English explainer */}
      <section className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          className="rounded-3xl border border-slate-200 bg-slate-50 p-6 dark:border-slate-800 dark:bg-slate-900/50 sm:p-10"
        >
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white sm:text-2xl">What is fiscalisation, exactly?</h2>
          <div className="mt-4 space-y-4 text-[15px] leading-relaxed text-slate-600 dark:text-slate-300">
            <p>
              Under Zimbabwe's Finance Act, VAT-registered businesses must record sales through a
              <b> fiscal device</b> registered with ZIMRA. When you make a sale, the device
              <b> digitally signs</b> it and reports it to ZIMRA's central system — the
              <b> Fiscal Data Management System (FDMS)</b>.
            </p>
            <p>
              Each sale comes back with a <b>verification code</b> and a <b>QR code</b> printed on
              the receipt. That code is the proof: it means this exact sale, with these exact
              amounts, was reported to the revenue authority at the moment it happened. Alter the
              receipt afterwards and the code won't check out.
            </p>
            <p>
              In short: <b>fiscalisation turns your till into a witness</b>. ZIMRA can see your
              reported sales, your customers can verify their receipts, and your books have a
              tamper-evident backbone.
            </p>
          </div>
        </motion.div>
      </section>

      {/* How the system works */}
      <section className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
        <h2 className="text-center text-xl font-extrabold text-slate-900 dark:text-white sm:text-2xl">
          How it works inside tengaPOS
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-center text-sm text-slate-500 dark:text-slate-400 sm:mt-3">
          Four steps, and three of them happen without you doing anything.
        </p>
        <div className="mt-6 grid gap-4 sm:mt-8 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
          {HOW_IT_WORKS.map((s, i) => (
            <motion.div
              key={s.title}
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ delay: i * 0.08 }}
              className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 sm:p-6"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-100 text-brand-600 dark:bg-brand-900/40 dark:text-brand-400">
                  <s.icon className="h-5 w-5" />
                </span>
                <span className="text-xs font-extrabold text-slate-300 dark:text-slate-600">0{i + 1}</span>
              </div>
              <h3 className="mt-4 font-bold text-slate-900 dark:text-white">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-500 dark:text-slate-400">{s.text}</p>
            </motion.div>
          ))}
        </div>
      </section>

      {/* Facts row */}
      <section className="border-y border-slate-100 bg-slate-50/60 py-8 dark:border-slate-800 dark:bg-slate-900/30 sm:py-12">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 sm:grid-cols-3 sm:gap-8 sm:px-6">
          {FACTS.map((f, i) => (
            <motion.div
              key={f.title}
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ delay: i * 0.08 }}
            >
              <f.icon className="h-7 w-7 text-brand-600 dark:text-brand-400" />
              <h3 className="mt-3 font-bold text-slate-900 dark:text-white">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-500 dark:text-slate-400">{f.text}</p>
            </motion.div>
          ))}
        </div>
      </section>

      {/* Who needs it */}
      <section className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
        <div className="grid items-center gap-6 md:grid-cols-2 md:gap-10">
          <div>
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-white sm:text-2xl">Who needs this?</h2>
            <ul className="mt-4 space-y-3 sm:mt-5">
              {WHO.map((w) => (
                <li key={w} className="flex items-start gap-3 text-sm text-slate-600 dark:text-slate-300">
                  <CheckCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-green-500" />
                  {w}
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-2xl border border-brand-200 bg-brand-50 p-5 dark:border-brand-800/60 dark:bg-brand-950/30 sm:p-7">
            <ReceiptText className="h-8 w-8 text-brand-600 dark:text-brand-400" />
            <h3 className="mt-3 font-bold text-slate-900 dark:text-white">Ready when you are</h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Fiscalisation comes built into tengaPOS — sign up, and your first compliant
              receipt can print the same day.
            </p>
            <Link
              to="/register"
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700"
            >
              Get Started <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="mx-auto max-w-4xl px-4 pb-14 sm:px-6 sm:pb-20">
        <h2 className="text-center text-xl font-extrabold text-slate-900 dark:text-white sm:text-2xl">Common questions</h2>
        <div className="mt-6 space-y-3 sm:mt-8 sm:space-y-4">
          {FAQS.map((f) => (
            <div key={f.q} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:p-5">
              <h3 className="font-bold text-slate-900 dark:text-white">{f.q}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-500 dark:text-slate-400">{f.a}</p>
            </div>
          ))}
        </div>
        <div className="mt-8 text-center sm:mt-10">
          <Link
            to="/register"
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-8 py-3.5 text-sm font-bold text-white transition-colors hover:bg-slate-800 dark:bg-brand-600 dark:hover:bg-brand-700 sm:w-auto"
          >
            Get Started with tengaPOS <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </section>

      <Footer />
    </div>
  )
}
