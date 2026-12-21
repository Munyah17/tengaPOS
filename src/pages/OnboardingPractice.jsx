import { useMemo, useState } from 'react'
import { GraduationCap, Play, ListChecks, Banknote, ChevronRight } from 'lucide-react'
import { useAuthStore, ROLE_LABELS } from '@/stores/authStore'
import { useThemeStore } from '@/stores/themeStore'
import { buildOnboardingSteps } from '@/lib/onboardingContent'
import OnboardingTour from '@/components/onboarding/OnboardingTour'

// The re-runnable tour for the signed-in role. The step list is built from
// the same sidebar-visibility rules, so a cashier practicing here gets the
// cashier tour, never the vendor one.
export default function OnboardingPractice() {
  const { tenant, role, profile } = useAuthStore()
  const { posMode } = useThemeStore()
  const [touring, setTouring] = useState(false)
  const [singleStep, setSingleStep] = useState(null)

  const steps = useMemo(() => buildOnboardingSteps({
    role,
    permissions: profile?.permissions,
    posMode,
    features: tenant?.features,
    userName: profile?.name,
  }), [role, profile?.permissions, profile?.name, posMode, tenant?.features])

  const featureSteps = steps.filter((s) => !s.isIntro && !s.isOutro)

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 dark:bg-brand-950/50 dark:text-brand-400">
          <GraduationCap className="h-6 w-6" />
        </div>
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Onboarding Practice</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          Replay the guided tour for your account. It covers every feature on your menu as a
          <span className="font-semibold text-slate-800 dark:text-slate-200"> {ROLE_LABELS[role] || role}</span> —
          one small step at a time, nothing else. Nothing you do here changes any real data.
        </p>
        <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          <Banknote className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
          This in-app tour is free and unlimited. If you'd rather have a person set you up in-store,
          physical onboarding is a paid service ($30) — ask your vendor or our team.
        </p>
        <button
          onClick={() => setTouring(true)}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700"
        >
          <Play className="h-4 w-4" />
          Start the {featureSteps.length}-feature tour
        </button>
      </div>

      <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-slate-500">
          <ListChecks className="h-4 w-4" />
          What the tour covers ({featureSteps.length} features)
        </h2>
        <p className="mb-3 text-xs text-slate-400">Only want to learn one thing? Click it to practice just that feature.</p>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {featureSteps.map((s) => (
            <button
              key={s.key}
              onClick={() => setSingleStep(s)}
              className="group flex items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-sm text-slate-600 hover:bg-slate-50 dark:text-slate-400 dark:hover:bg-slate-800/50"
            >
              <s.icon className="h-4 w-4 flex-shrink-0 text-slate-400" />
              <span className="truncate">{s.title}</span>
              <ChevronRight className="ml-auto h-3.5 w-3.5 flex-shrink-0 text-slate-300 opacity-0 transition-opacity group-hover:opacity-100 dark:text-slate-600" />
            </button>
          ))}
        </div>
      </div>

      {touring && <OnboardingTour steps={steps} onDone={() => setTouring(false)} />}
      {singleStep && <OnboardingTour steps={[singleStep]} onDone={() => setSingleStep(null)} />}
    </div>
  )
}
