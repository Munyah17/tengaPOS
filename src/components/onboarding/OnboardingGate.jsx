import { useEffect, useRef, useState } from 'react'
import { useAuthStore } from '@/stores/authStore'
import { useThemeStore } from '@/stores/themeStore'
import { isDemoRoute } from '@/lib/demoMode'
import { buildOnboardingSteps } from '@/lib/onboardingContent'
import { setOnboardingSeen } from '@/lib/db'
import OnboardingTour from './OnboardingTour'
import toast from 'react-hot-toast'

// Per-user "has seen the tour" flag, checked localStorage-first (offline
// fast path) then the users.onboarding_seen column (survives cache
// clears, new browsers and new devices -- the tour is once per user,
// not once per device).
const seenKey = (tenantId, userId) => `tengapos:onboarded:${tenantId}:${userId}`

function hasSeenOnboarding(tenantId, userId, profile) {
  try {
    if (localStorage.getItem(seenKey(tenantId, userId))) return true
  } catch { /* private mode -- fall through to the profile flag */ }
  return profile?.onboarding_seen === true
}
function markOnboardingSeen(tenantId, userId) {
  try { localStorage.setItem(seenKey(tenantId, userId), '1') } catch { /* private mode */ }
  setOnboardingSeen(userId).catch(() => { /* offline -- localStorage still covers this device */ })
}

// Mounted inside AppLayout (post-auth): waits until the profile lands, then
// runs the tour exactly once per user. Skips /demo -- it has its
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
    if (hasSeenOnboarding(tenant.id, profile.id, profile)) return
    // Deferred a tick: the tour overlays the first paint instead of
    // blocking it, and the react-hooks set-state-in-effect rule stays clean.
    const t = setTimeout(() => {
      setOpen(true)
      // Marked the moment the tour opens, not only on Done/Skip: the only
      // exits used to be those two buttons, so a reload or closed tab
      // mid-tour left the flag unset and re-popped it on every load.
      markOnboardingSeen(tenant.id, profile.id)
    }, 0)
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
