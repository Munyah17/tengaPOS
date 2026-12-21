import { useEffect, useRef, useState } from 'react'
import { useAuthStore } from '@/stores/authStore'
import { useThemeStore } from '@/stores/themeStore'
import { isDemoRoute } from '@/lib/demoMode'
import { buildOnboardingSteps } from '@/lib/onboardingContent'
import OnboardingTour from './OnboardingTour'
import toast from 'react-hot-toast'

// Per-user "has seen the tour" flag. localStorage (not the DB) on purpose:
// the flag must work fully offline on first login, and re-showing the tour
// on a brand-new till device is helpful, not annoying.
const seenKey = (tenantId, userId) => `tengapos:onboarded:${tenantId}:${userId}`

function hasSeenOnboarding(tenantId, userId) {
  try { return !!localStorage.getItem(seenKey(tenantId, userId)) } catch { return true }
}
function markOnboardingSeen(tenantId, userId) {
  try { localStorage.setItem(seenKey(tenantId, userId), '1') } catch { /* private mode */ }
}

// Mounted inside AppLayout (post-auth): waits until the profile lands, then
// runs the tour exactly once per user per device. Skips /demo -- it has its
// own role-picker intro and no real account behind it.
export default function OnboardingGate() {
  const { tenant, role, profile } = useAuthStore()
  const { posMode } = useThemeStore()
  const [open, setOpen] = useState(false)
  const checkedFor = useRef(null)

  useEffect(() => {
    if (isDemoRoute() || !tenant?.id || !profile?.id || !role) return
    if (checkedFor.current === profile.id) return
    checkedFor.current = profile.id
    if (hasSeenOnboarding(tenant.id, profile.id)) return
    // Deferred a tick: the tour overlays the first paint instead of
    // blocking it, and the react-hooks set-state-in-effect rule stays clean.
    const t = setTimeout(() => setOpen(true), 0)
    return () => clearTimeout(t)
  }, [tenant?.id, profile?.id, role])

  if (!open) return null
  const steps = buildOnboardingSteps({
    role,
    permissions: profile?.permissions,
    posMode,
    features: tenant?.features,
    userName: profile?.name,
  })

  return (
    <OnboardingTour
      steps={steps}
      onDone={() => {
        markOnboardingSeen(tenant.id, profile.id)
        setOpen(false)
      }}
      onSkip={() => {
        markOnboardingSeen(tenant.id, profile.id)
        setOpen(false)
        toast('Tour skipped — replay it free any time from Onboarding Practice. Physical, in-person onboarding is a paid service ($30).', { duration: 6000 })
      }}
    />
  )
}
