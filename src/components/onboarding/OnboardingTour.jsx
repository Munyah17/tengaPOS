import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { X, ChevronLeft, ChevronRight, Menu, Rocket, Banknote } from 'lucide-react'

// The stepper UI for both first-login onboarding and Onboarding Practice.
// `steps` comes from buildOnboardingSteps() -- already scoped to the
// caller's role, custom permissions and POS mode. `onSkip` fires for
// early exits (X / Skip tour) so first-login can warn that the paid
// alternative exists; defaults to onDone.
export default function OnboardingTour({ steps, onDone, onSkip }) {
  const [index, setIndex] = useState(0)
  const step = steps[index]
  const total = steps.length
  const isLast = index === total - 1
  // Feature counter derived from the steps themselves, so a tour opened on
  // one feature alone (Onboarding Practice "learn one thing") reads
  // 'Feature 1 of 1' instead of assuming intro+outro bookends exist.
  const featureCount = steps.filter((s) => !s.isIntro && !s.isOutro).length
  const featureIndex = steps.slice(0, index + 1).filter((s) => !s.isIntro && !s.isOutro).length

  const skip = onSkip || onDone
  const next = () => (isLast ? onDone() : setIndex((i) => i + 1))
  const back = () => setIndex((i) => Math.max(0, i - 1))
  const Icon = step.icon

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/60 px-4 pb-6 sm:items-center sm:pb-0">
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        {/* Header: step counter + skip */}
        <div className="mb-4 flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wide text-brand-600 dark:text-brand-400">
            {step.isIntro ? 'Welcome' : step.isOutro ? 'All done' : `Feature ${featureIndex} of ${featureCount}`}
          </span>
          <button
            onClick={skip}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Close tour"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Step body */}
        <AnimatePresence mode="wait">
          <motion.div
            key={step.key}
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -24 }}
            transition={{ duration: 0.18 }}
          >
            <div className={`mb-4 flex h-14 w-14 items-center justify-center rounded-2xl ${
              step.isIntro || step.isOutro
                ? 'bg-brand-50 text-brand-600 dark:bg-brand-950/50 dark:text-brand-400'
                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
            }`}>
              {Icon ? <Icon className="h-7 w-7" /> : <Rocket className="h-7 w-7" />}
            </div>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">{step.title}</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{step.blurb}</p>
            {step.note && (
              <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                <Banknote className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                {step.note}
              </p>
            )}
            {step.menuLabel && (
              <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-400">
                <Menu className="h-3.5 w-3.5" />
                Find it in the menu as <span className="font-semibold text-slate-600 dark:text-slate-300">{step.menuLabel}</span>
              </p>
            )}
          </motion.div>
        </AnimatePresence>

        {/* Progress dots */}
        <div className="mt-6 flex items-center justify-center gap-1">
          {steps.map((s, i) => (
            <button
              key={s.key}
              onClick={() => setIndex(i)}
              aria-label={`Go to step ${i + 1}`}
              className={`h-1.5 rounded-full transition-all ${
                i === index ? 'w-6 bg-brand-600 dark:bg-brand-400' : 'w-1.5 bg-slate-200 hover:bg-slate-300 dark:bg-slate-700'
              }`}
            />
          ))}
        </div>

        {/* Footer buttons */}
        <div className="mt-5 flex items-center gap-2">
          <button
            onClick={back}
            disabled={index === 0}
            className="flex items-center gap-1 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="h-4 w-4" />
            Back
          </button>
          <button
            onClick={skip}
            className="px-3 py-2 text-sm font-medium text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
          >
            {step.isIntro ? 'Skip tour' : 'Close'}
          </button>
          <button
            onClick={next}
            className="ml-auto flex items-center gap-1 rounded-xl bg-brand-600 px-4 py-2 text-sm font-bold text-white hover:bg-brand-700"
          >
            {isLast ? 'Done' : 'Next'}
            {!isLast && <ChevronRight className="h-4 w-4" />}
          </button>
        </div>
      </motion.div>
    </div>
  )
}
