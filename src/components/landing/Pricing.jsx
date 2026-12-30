import { motion } from 'framer-motion'
import { Check, Smartphone, Tablet, Monitor, Laptop, Building2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { usePlanCatalog, usePlanFeatures, bulletsForMatrix } from '@/lib/planCatalog'
import { useFiscalPricing, useOnboardingPricing } from '@/lib/platformSettings'

// Visual identity is code-level skin (iconography, gradients) -- everything
// operational or customer-facing (names, prices, descriptions, bullets,
// hosting rates, badges, visibility) comes from the plan catalog the Super
// Admin edits on Pricing Tiers. NOTHING about plan marketing is hardcoded
// here.
const PLAN_SKIN = {
  byod_monthly: { icon: Smartphone, iconBg: 'bg-slate-700' },
  byod_yearly: { icon: Smartphone, iconBg: 'bg-slate-700' },
  standard_plan: { icon: Tablet, iconBg: 'bg-gradient-to-br from-brand-500 to-brand-700' },
  pro_package: { icon: Monitor, iconBg: 'bg-gradient-to-br from-purple-500 to-purple-700' },
  business: { icon: Laptop, iconBg: 'bg-gradient-to-br from-orange-500 to-orange-700' },
  enterprise: { icon: Building2, iconBg: 'bg-gradient-to-br from-brand-500 to-brand-700' },
}

// Structural ordering of the grids -- which plans exist is a code-level fact
// (they are enforcement keys); how they present is configuration.
const SELF_SERVE_ORDER = ['byod_monthly', 'standard_plan', 'pro_package']
const QUOTED_ORDER = ['business', 'enterprise']

const CTA_STYLE_NORMAL = 'border border-slate-300 text-slate-900 hover:bg-slate-50 dark:border-slate-600 dark:text-white dark:hover:bg-slate-800'
const CTA_STYLE_FEATURED = 'bg-brand-600 text-white hover:bg-brand-700'

export default function Pricing() {
  const catalog = usePlanCatalog()
  const planFeatures = usePlanFeatures()
  const fiscalPricing = useFiscalPricing()
  const onboardingPricing = useOnboardingPricing()

  const selfServe = SELF_SERVE_ORDER.filter((k) => catalog[k]?.visible && catalog[k]?.price != null)
  const quoted = QUOTED_ORDER.filter((k) => catalog[k]?.visible)

  return (
    <>
      {/* Pricing cards */}
      <section id="pricing" className="bg-white py-24 dark:bg-slate-950">
        <div className="mx-auto max-w-7xl px-6">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            className="text-center"
          >
            <span className="text-sm font-semibold uppercase tracking-widest text-brand-600 dark:text-brand-400">
              Pricing
            </span>
            <h2 className="mt-3 text-4xl font-extrabold text-slate-900 dark:text-white">
              Simple, transparent pricing
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-lg text-slate-600 dark:text-slate-400">
              Choose the package that fits your business. All plans include core POS features.
            </p>

            {/* Pill badges */}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-green-200 bg-green-50 px-4 py-1.5 text-sm font-medium text-green-700 dark:border-green-800 dark:bg-green-950/40 dark:text-green-400">
                <Check className="h-3.5 w-3.5" />
                Optional ZIMRA Fiscalisation add-on ${fiscalPricing.monthly?.price ?? 20}/month
              </span>
            </div>
          </motion.div>

          <div className="mt-14 grid gap-8 lg:grid-cols-3">
            {selfServe.map((planKey, i) => {
              const plan = catalog[planKey]
              const skin = PLAN_SKIN[planKey] || PLAN_SKIN.byod_monthly
              const Icon = skin.icon
              const matrixKey = planKey === 'byod_yearly' ? 'byod_monthly' : planKey
              const rows = bulletsForMatrix(planFeatures[matrixKey])
              return (
                <motion.div
                  key={planKey}
                  initial={{ opacity: 0, y: 30 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true }}
                  transition={{ delay: i * 0.1 }}
                  className={`relative rounded-2xl p-8 ${
                    plan.featured
                      ? 'border-2 border-brand-500 bg-white shadow-2xl shadow-brand-600/10 dark:bg-slate-900'
                      : 'border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                  }`}
                >
                  {plan.badge && (
                    <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 rounded-full bg-brand-600 px-4 py-1 text-xs font-bold text-white shadow">
                      {plan.badge}
                    </div>
                  )}

                  <div className={`mb-4 inline-flex rounded-xl ${skin.iconBg} p-3 text-white shadow-lg`}>
                    <Icon className="h-5 w-5" />
                  </div>

                  <h3 className="text-xl font-bold text-slate-900 dark:text-white">{plan.name}</h3>
                  <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{plan.description}</p>

                  <div className="mt-6 flex items-baseline gap-1">
                    <span className="text-5xl font-extrabold text-slate-900 dark:text-white">${plan.price}</span>
                    <span className="text-slate-500">{plan.period}</span>
                  </div>

                  <div className="mt-3 space-y-1">
                    {plan.hostingMonthly > 0 && (
                      <div className="flex items-center gap-1.5 text-xs font-medium text-green-600 dark:text-green-400">
                        <Check className="h-3 w-3" />
                        + ${plan.hostingMonthly}/month or ${plan.hostingYearly}/year hosting
                      </div>
                    )}
                    {plan.onboardingEligible && (
                      <div className="flex items-center gap-1.5 text-xs font-medium text-green-600 dark:text-green-400">
                        <Check className="h-3 w-3" />
                        Optional +${onboardingPricing.price} physical onboarding (in-app setup is free)
                      </div>
                    )}
                  </div>

                  <Link
                    to="/register"
                    className={`mt-6 block w-full rounded-xl px-4 py-2.5 text-center text-sm font-semibold transition-colors ${plan.featured ? CTA_STYLE_FEATURED : CTA_STYLE_NORMAL}`}
                  >
                    {plan.cta || 'Get Started'}
                  </Link>

                  <ul className="mt-8 space-y-3">
                    {rows.map((feature) => (
                      <li
                        key={feature}
                        className="flex items-start gap-3 text-sm text-slate-700 dark:text-slate-300"
                      >
                        <Check className="mt-0.5 h-4 w-4 flex-shrink-0 text-brand-600 dark:text-brand-400" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                </motion.div>
              )
            })}
          </div>
        </div>
      </section>

      {/* Complete Turnkey Solutions */}
      {quoted.length > 0 && (
        <section className="bg-slate-50 py-24 dark:bg-slate-900">
          <div className="mx-auto max-w-7xl px-6">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              className="mb-12 text-center"
            >
              <span className="text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                Complete Turnkey Solutions
              </span>
            </motion.div>

            <div className="grid gap-8 lg:grid-cols-2">
              {quoted.map((planKey, i) => {
                const plan = catalog[planKey]
                const skin = PLAN_SKIN[planKey] || PLAN_SKIN.business
                const Icon = skin.icon
                const rows = bulletsForMatrix(planFeatures[planKey])
                return (
                  <motion.div
                    key={planKey}
                    initial={{ opacity: 0, y: 30 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true }}
                    transition={{ delay: i * 0.1 }}
                    className="rounded-2xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-slate-950"
                  >
                    <div className="mb-4 flex items-start gap-4">
                      <div className={`flex-shrink-0 rounded-xl ${skin.iconBg} p-3 text-white shadow-lg`}>
                        <Icon className="h-6 w-6" />
                      </div>
                      <div>
                        <h3 className="text-xl font-bold text-slate-900 dark:text-white">{plan.name}</h3>
                        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{plan.description}</p>
                      </div>
                    </div>

                    <ul className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2">
                      {rows.map((feature) => (
                        <li
                          key={feature}
                          className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300"
                        >
                          <Check className="h-4 w-4 flex-shrink-0 text-brand-600 dark:text-brand-400" />
                          {feature}
                        </li>
                      ))}
                    </ul>

                    <button
                      className={`mt-6 inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition-colors ${plan.featured ? CTA_STYLE_FEATURED : CTA_STYLE_NORMAL}`}
                    >
                      {plan.cta || 'Contact Us'} &rarr;
                    </button>
                  </motion.div>
                )
              })}
            </div>

            <motion.p
              initial={{ opacity: 0 }}
              whileInView={{ opacity: 1 }}
              viewport={{ once: true }}
              className="mt-10 text-center text-sm text-slate-500 dark:text-slate-500"
            >
              Business/Enterprise hosting and support terms are quoted individually.{' '}
              <a
                href="https://wa.me/263773909307"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-brand-600 hover:underline dark:text-brand-400"
              >
                Contact us to learn more.
              </a>
            </motion.p>
          </div>
        </section>
      )}
    </>
  )
}
