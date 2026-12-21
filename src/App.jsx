import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'react-hot-toast'
import { useEffect, lazy, Suspense } from 'react'
import { useThemeStore } from '@/stores/themeStore'
import { useAuthStore, firstAllowedPath } from '@/stores/authStore'
import { navKeysForUser } from '@/lib/permissions'
import { navRequiredMode } from '@/lib/navItems'
import AppLayout from '@/components/layout/AppLayout'
import AdminLayout from '@/components/admin/AdminLayout'

// Route-level code splitting, each page ships as its own chunk instead of
// one ~2.5MB bundle everyone downloads before anything renders, regardless
// of which single page they actually landed on.
const Landing = lazy(() => import('@/pages/Landing'))
const Download = lazy(() => import('@/pages/Download'))
const FiscalisationInfo = lazy(() => import('@/pages/FiscalisationInfo'))
const GetLicense = lazy(() => import('@/pages/GetLicense'))
const Demo = lazy(() => import('@/pages/Demo'))
const Login = lazy(() => import('@/pages/Login'))
const StaffLogin = lazy(() => import('@/pages/StaffLogin'))
const Register = lazy(() => import('@/pages/Register'))
const Dashboard = lazy(() => import('@/pages/Dashboard'))
const MyDashboard = lazy(() => import('@/pages/MyDashboard'))
const POS = lazy(() => import('@/pages/POS'))
const Inventory = lazy(() => import('@/pages/Inventory'))
const StockTake = lazy(() => import('@/pages/StockTake'))
const StockWriteOffs = lazy(() => import('@/pages/StockWriteOffs'))
const Warehouse = lazy(() => import('@/pages/Warehouse'))
const Reorder = lazy(() => import('@/pages/Reorder'))
const CashUp = lazy(() => import('@/pages/CashUp'))
const RefundAudit = lazy(() => import('@/pages/RefundAudit'))
const Security = lazy(() => import('@/pages/Security'))
const DiscountReviews = lazy(() => import('@/pages/DiscountReviews'))
const Orders = lazy(() => import('@/pages/Orders'))
const Sales = lazy(() => import('@/pages/Sales'))
const OnboardingPractice = lazy(() => import('@/pages/OnboardingPractice'))
const Prescriptions = lazy(() => import('@/pages/Prescriptions'))
const Doctors = lazy(() => import('@/pages/Doctors'))
const Insurers = lazy(() => import('@/pages/Insurers'))
const ControlledSubstances = lazy(() => import('@/pages/ControlledSubstances'))
const Appointments = lazy(() => import('@/pages/Appointments'))
const EyePrescriptions = lazy(() => import('@/pages/EyePrescriptions'))
const AgeVerifications = lazy(() => import('@/pages/AgeVerifications'))
const BarTabs = lazy(() => import('@/pages/BarTabs'))
const Wholesale = lazy(() => import('@/pages/Wholesale'))
const PettyCashPage = lazy(() => import('@/pages/PettyCashPage'))
const Kitchen = lazy(() => import('@/pages/Kitchen'))
const JobCards = lazy(() => import('@/pages/JobCards'))
const VehicleRegistry = lazy(() => import('@/pages/VehicleRegistry'))
const Mechanics = lazy(() => import('@/pages/Mechanics'))
const Quotations = lazy(() => import('@/pages/Quotations'))
const Production = lazy(() => import('@/pages/Production'))
const EquipmentRental = lazy(() => import('@/pages/EquipmentRental'))
const Transactions = lazy(() => import('@/pages/Transactions'))
const Reports = lazy(() => import('@/pages/Reports'))
const Staff = lazy(() => import('@/pages/Staff'))
const Tasks = lazy(() => import('@/pages/Tasks'))
const Branches = lazy(() => import('@/pages/Branches'))
const Fiscalisation = lazy(() => import('@/pages/Fiscalisation'))
const Settings = lazy(() => import('@/pages/Settings'))
const Configurations = lazy(() => import('@/pages/Configurations'))
const Insights = lazy(() => import('@/pages/Insights'))
const PaymentReturn = lazy(() => import('@/pages/PaymentReturn'))
const Payments = lazy(() => import('@/pages/Payments'))
const HR = lazy(() => import('@/pages/HR'))
const Invoicing = lazy(() => import('@/pages/Invoicing'))
const Customers = lazy(() => import('@/pages/Customers'))
const Statements = lazy(() => import('@/pages/Statements'))
const Accounting = lazy(() => import('@/pages/Accounting'))
const Notifications = lazy(() => import('@/pages/Notifications'))
const Requests = lazy(() => import('@/pages/Requests'))
const Dining = lazy(() => import('@/pages/Dining'))
const PendingApproval = lazy(() => import('@/pages/PendingApproval'))
const AdminDashboard = lazy(() => import('@/pages/admin/AdminDashboard'))
const SuperAdminDashboard = lazy(() => import('@/pages/admin/SuperAdminDashboard'))
const AdminTenants = lazy(() => import('@/pages/admin/AdminTenants'))
const AdminMarketing = lazy(() => import('@/pages/admin/AdminMarketing'))
const AdminStaff = lazy(() => import('@/pages/admin/AdminStaff'))
const AdminSupport = lazy(() => import('@/pages/admin/AdminSupport'))
const AdminReports = lazy(() => import('@/pages/admin/AdminReports'))
const AdminSettings = lazy(() => import('@/pages/admin/AdminSettings'))
const AdminNotifications = lazy(() => import('@/pages/admin/AdminNotifications'))
const SuperAdminSubscriptions = lazy(() => import('@/pages/admin/SuperAdminSubscriptions'))
const SuperAdminBilling = lazy(() => import('@/pages/admin/SuperAdminBilling'))
const SuperAdminPricing = lazy(() => import('@/pages/admin/SuperAdminPricing'))
const SuperAdminHealth = lazy(() => import('@/pages/admin/SuperAdminHealth'))
const SuperAdminAudit = lazy(() => import('@/pages/admin/SuperAdminAudit'))
const SuperAdminCompliance = lazy(() => import('@/pages/admin/SuperAdminCompliance'))
const SuperAdminBackups = lazy(() => import('@/pages/admin/SuperAdminBackups'))
const SuperAdminRoles = lazy(() => import('@/pages/admin/SuperAdminRoles'))
const SuperAdminAnnouncements = lazy(() => import('@/pages/admin/SuperAdminAnnouncements'))
const SuperAdminBroadcasts = lazy(() => import('@/pages/admin/SuperAdminBroadcasts'))
const AdminCommunications = lazy(() => import('@/pages/admin/AdminCommunications'))
const SuperAdminVersions = lazy(() => import('@/pages/admin/SuperAdminVersions'))
const AdminUsers = lazy(() => import('@/pages/admin/AdminUsers'))
const AdminFiscalRequests = lazy(() => import('@/pages/admin/AdminFiscalRequests'))
const AdminBranchRequests = lazy(() => import('@/pages/admin/AdminBranchRequests'))
const AdminAccountingErpRequests = lazy(() => import('@/pages/admin/AdminAccountingErpRequests'))
const AdminVatRequests = lazy(() => import('@/pages/admin/AdminVatRequests'))
const AdminAiInsightsRequests = lazy(() => import('@/pages/admin/AdminAiInsightsRequests'))
const SuperAdminApiKeys = lazy(() => import('@/pages/admin/SuperAdminApiKeys'))
const SuperAdminDesktopReleases = lazy(() => import('@/pages/admin/SuperAdminDesktopReleases'))
const SuperAdminDesktopFleet = lazy(() => import('@/pages/admin/SuperAdminDesktopFleet'))
const ApiDocs = lazy(() => import('@/pages/ApiDocs'))
const DeveloperPortal = lazy(() => import('@/pages/DeveloperPortal'))
const Privacy = lazy(() => import('@/pages/Privacy'))
const Terms = lazy(() => import('@/pages/Terms'))
const DesktopApp = lazy(() => import('@/pages/DesktopApp'))
const Checkout = lazy(() => import('@/pages/Checkout'))

function RouteLoading() {
  return (
    <div className="flex h-screen w-full items-center justify-center bg-white dark:bg-slate-950">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-brand-600 dark:border-slate-700" />
    </div>
  )
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      retry: 1,
    },
  },
})

function ProtectedRoute({ children }) {
  const { isAuthenticated, userType, tenantStatus, tenant } = useAuthStore()
  const { pathname } = useLocation()
  if (!isAuthenticated) return <Navigate to="/login" replace />
  if (userType === 'app_owner') return <Navigate to="/admin/dashboard" replace />
  // The developer portal is deliberately reachable without an active
  // plan — external devs sign up for API access only, and even tenant
  // users with a lapsed plan must still reach their wallet to top up.
  if (pathname.startsWith('/developer-portal')) return children
  // 7-day trial is opt-in: fresh signups (no trial, no plan) choose on /checkout;
  // an expired trial also routes to checkout to pick a paid plan
  const onTrial = tenant?.trial_ends_at && !tenant?.plan_start_date
  const trialExpired = onTrial && new Date(tenant.trial_ends_at) <= new Date()
  const neverActivated = !tenant?.trial_ends_at && !tenant?.plan_start_date
  if (trialExpired) return <Navigate to="/checkout" replace />
  // Every plan (BYOD included, not just Standard/Pro hardware) activated
  // under the current pricing carries a hosting_expires_at (set to
  // "already due" the moment the plan is approved, then extended each
  // time they pay hosting) -- a tenant from before this pricing existed
  // has this column null forever and is correctly never redirected here.
  // Doesn't touch tenant.status at all -- deliberately kept separate from
  // a real Super-Admin-imposed suspension below, which must never look payable.
  const isHostingSubjectPlan = ['standard_plan', 'pro_package', 'byod_monthly', 'byod_yearly'].includes(tenant?.plan_type)
  const hostingLapsed = isHostingSubjectPlan && !!tenant?.hosting_expires_at && new Date(tenant.hosting_expires_at) < new Date()
  if (hostingLapsed) return <Navigate to="/checkout" replace />
  if (tenantStatus === 'pending') {
    return <Navigate to={neverActivated ? '/checkout' : '/pending'} replace />
  }
  if (tenantStatus === 'suspended') {
    // Suspended because the trial ran out → pay; suspended by Super Admin → pending screen
    return <Navigate to={onTrial ? '/checkout' : '/pending'} replace />
  }
  if (tenantStatus === 'rejected' || tenantStatus === 'stalled') {
    return <Navigate to="/pending" replace />
  }
  return children
}

function AppIndexRedirect() {
  const { role, profile } = useAuthStore()
  return <Navigate to={firstAllowedPath(role, profile?.permissions)} replace />
}

// Cashiers/shop assistants get the account-scoped MyDashboard instead of
// Dashboard's tenant-wide numbers (revenue across every till, everyone
// else's low-stock alerts, staff counts) -- none of that is theirs to see.
// Branching here (as a plain conditional render, not an early-return
// inside Dashboard.jsx itself) keeps each page's own hooks unconditional --
// only the one that's actually shown ever mounts.
const PERSONAL_DASHBOARD_ROLES = ['cashier', 'shop_assistant']
function DashboardGate() {
  const { role } = useAuthStore()
  return PERSONAL_DASHBOARD_ROLES.includes(role) ? <MyDashboard /> : <Dashboard />
}

// Sidebar links already hide pages a role can't use, but that's cosmetic -
// this is the actual access control: a cashier typing /app/settings in the
// URL bar must not reach it just because ProtectedRoute passed.
function RequireNav({ navKey, children }) {
  const { role, profile } = useAuthStore()
  const { posMode } = useThemeStore()
  const allowed = navKeysForUser(role, profile?.permissions)
  // Mode-gated pages enforce the same rule the sidebar applies: a
  // retail cashier pasting /app/wholesale gets bounced, not a page
  // full of features their tenant never enabled.
  if (!allowed.includes(navKey) || navRequiredMode(navKey) && navRequiredMode(navKey) !== posMode) {
    return <Navigate to={firstAllowedPath(role, profile?.permissions)} replace />
  }
  return children
}

// Staff portals have their own sign-in pages, separate from the client
// /login: unauthenticated visitors to /admin/* land on the staff login,
// and /admin/super/* on the Super Admin one.
function AdminRoute({ children }) {
  const { isAuthenticated, userType, role } = useAuthStore()
  if (!isAuthenticated) return <Navigate to="/admin/login" replace />
  if (userType !== 'app_owner') return <Navigate to="/app/dashboard" replace />
  // Super Admin redirects to super admin portal
  if (role === 'super_admin') return <Navigate to="/admin/super/dashboard" replace />
  // Regular admin and others stay in regular admin
  return children
}

function SuperAdminRoute({ children }) {
  const { isAuthenticated, userType, role } = useAuthStore()
  if (!isAuthenticated) return <Navigate to="/super-admin" replace />
  if (userType !== 'app_owner') return <Navigate to="/app/dashboard" replace />
  if (role !== 'super_admin') return <Navigate to="/admin/dashboard" replace />
  return children
}

export default function App() {
  const { initTheme } = useThemeStore()
  const { initAuth } = useAuthStore()

  useEffect(() => {
    initTheme()
    initAuth()
  }, [initTheme, initAuth])

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Suspense fallback={<RouteLoading />}>
        <Routes>
          <Route path="/" element={<Landing />} />
<Route path="/download" element={<Download />} />
          <Route path="/fiscalisation" element={<FiscalisationInfo />} />
          <Route path="/get-license" element={<GetLicense />} />
          <Route path="/demo" element={<Demo />} />
          <Route path="/login" element={<Login />} />
          {/* Staff sign-in, separate from client /login. /super-admin is
              Super Admin only; /admin (unauthenticated) lands here too. */}
          <Route path="/super-admin" element={<StaffLogin variant="super" />} />
          <Route path="/admin/login" element={<StaffLogin variant="staff" />} />
          <Route path="/register" element={<Register />} />
          <Route path="/dining" element={<Dining />} />
          <Route path="/pending" element={<PendingApproval />} />
          <Route path="/checkout" element={<Checkout />} />
          {/* Public developer docs for the Public API, no auth required */}
          <Route path="/developers" element={<ApiDocs />} />
          {/* Self-serve developer account: keys, sandbox, prepaid API wallet */}
          <Route
            path="/developer-portal"
            element={
              <ProtectedRoute>
                <DeveloperPortal />
              </ProtectedRoute>
            }
          />
          {/* Public legal pages linked from the landing footer */}
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/terms" element={<Terms />} />

          {/* Tenant app routes */}
          <Route
            path="/app"
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          >
            <Route index element={<AppIndexRedirect />} />
            <Route path="dashboard" element={<RequireNav navKey="dashboard"><DashboardGate /></RequireNav>} />
            <Route path="pos" element={<RequireNav navKey="pos"><POS /></RequireNav>} />
            <Route path="inventory" element={<RequireNav navKey="inventory"><Inventory /></RequireNav>} />
            <Route path="stock-take" element={<RequireNav navKey="stock_take"><StockTake /></RequireNav>} />
            <Route path="write-offs" element={<RequireNav navKey="stock_writeoffs"><StockWriteOffs /></RequireNav>} />
            <Route path="reorder" element={<RequireNav navKey="reorder"><Reorder /></RequireNav>} />
            <Route path="cash-up" element={<RequireNav navKey="cash_up"><CashUp /></RequireNav>} />
            <Route path="orders" element={<RequireNav navKey="orders"><Orders /></RequireNav>} />
            <Route path="sales" element={<RequireNav navKey="sales"><Sales /></RequireNav>} />
            <Route path="prescriptions" element={<RequireNav navKey="prescriptions"><Prescriptions /></RequireNav>} />
            <Route path="doctors" element={<RequireNav navKey="doctors"><Doctors /></RequireNav>} />
            <Route path="insurers" element={<RequireNav navKey="insurers"><Insurers /></RequireNav>} />
            <Route path="controlled-substances" element={<RequireNav navKey="controlled_substances"><ControlledSubstances /></RequireNav>} />
            <Route path="appointments" element={<RequireNav navKey="appointments"><Appointments /></RequireNav>} />
            <Route path="optometry" element={<RequireNav navKey="eye_prescriptions"><EyePrescriptions /></RequireNav>} />
            <Route path="age-verifications" element={<RequireNav navKey="age_verifications"><AgeVerifications /></RequireNav>} />
            <Route path="bar-tabs" element={<RequireNav navKey="bar_tabs"><BarTabs /></RequireNav>} />
            <Route path="wholesale" element={<RequireNav navKey="wholesale"><Wholesale /></RequireNav>} />
            <Route path="warehouse" element={<RequireNav navKey="warehouse"><Navigate to="/app/warehouse/locations" replace /></RequireNav>} />
            <Route path="warehouse/:section" element={<RequireNav navKey="warehouse"><Warehouse /></RequireNav>} />
            <Route path="petty-cash" element={<RequireNav navKey="petty_cash"><PettyCashPage /></RequireNav>} />
            <Route path="kitchen" element={<RequireNav navKey="kitchen"><Kitchen /></RequireNav>} />
            <Route path="job-cards" element={<RequireNav navKey="job_cards"><JobCards /></RequireNav>} />
            <Route path="vehicle-registry" element={<RequireNav navKey="vehicle_registry"><VehicleRegistry /></RequireNav>} />
            <Route path="mechanics" element={<RequireNav navKey="mechanics"><Mechanics /></RequireNav>} />
            <Route path="quotations" element={<RequireNav navKey="quotations"><Quotations /></RequireNav>} />
            <Route path="production" element={<RequireNav navKey="production"><Production /></RequireNav>} />
            <Route path="equipment-rental" element={<RequireNav navKey="equipment_rental"><EquipmentRental /></RequireNav>} />
            <Route path="transactions" element={<RequireNav navKey="transactions"><Transactions /></RequireNav>} />
            <Route path="refund-audit" element={<RequireNav navKey="refund_audit"><RefundAudit /></RequireNav>} />
            <Route path="security" element={<RequireNav navKey="security"><Security /></RequireNav>} />
            <Route path="discount-reviews" element={<RequireNav navKey="discount_reviews"><DiscountReviews /></RequireNav>} />
            <Route path="reports" element={<RequireNav navKey="reports"><Reports /></RequireNav>} />
            <Route path="insights" element={<RequireNav navKey="insights"><Insights /></RequireNav>} />
            <Route path="payment/return" element={<PaymentReturn />} />
            <Route path="staff" element={<RequireNav navKey="staff"><Staff /></RequireNav>} />
            <Route path="tasks" element={<RequireNav navKey="tasks"><Tasks /></RequireNav>} />
            <Route path="branches" element={<RequireNav navKey="branches"><Branches /></RequireNav>} />
            <Route path="fiscalisation" element={<RequireNav navKey="fiscalisation"><Fiscalisation /></RequireNav>} />
            <Route path="payments" element={<RequireNav navKey="payments"><Payments /></RequireNav>} />
            <Route path="hr" element={<RequireNav navKey="hr"><HR /></RequireNav>} />
            <Route path="invoicing" element={<RequireNav navKey="invoicing"><Invoicing /></RequireNav>} />
            <Route path="customers" element={<RequireNav navKey="customers"><Customers /></RequireNav>} />
            <Route path="statements" element={<RequireNav navKey="statements"><Statements /></RequireNav>} />
            <Route path="accounting" element={<RequireNav navKey="accounting"><Accounting /></RequireNav>} />
            <Route path="notifications" element={<Notifications />} />
            {/* Onboarding Practice is deliberately NOT RequireNav-gated --
                every user can replay their own tour regardless of the
                permissions a vendor configured for them. */}
            <Route path="onboarding" element={<OnboardingPractice />} />
            <Route path="requests" element={<RequireNav navKey="requests"><Requests /></RequireNav>} />
            <Route path="desktop" element={<RequireNav navKey="desktop"><DesktopApp /></RequireNav>} />
            <Route path="settings" element={<RequireNav navKey="settings"><Settings /></RequireNav>} />
            <Route path="configurations" element={<RequireNav navKey="configurations"><Configurations /></RequireNav>} />
            {/* Unknown /app/* paths used to fall through to the global
                catch-all and eject signed-in users to the public landing
                page, send them back to their own dashboard instead. */}
            <Route path="*" element={<AppIndexRedirect />} />
          </Route>

          {/* Super Admin Portal */}
          <Route
            path="/admin/super"
            element={
              <SuperAdminRoute>
                <AdminLayout />
              </SuperAdminRoute>
            }
          >
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<SuperAdminDashboard />} />
            <Route path="notifications" element={<AdminNotifications />} />
            <Route path="tenants" element={<AdminTenants />} />
            <Route path="marketing" element={<AdminMarketing />} />
            <Route path="users" element={<AdminUsers />} />
            <Route path="fiscal-requests" element={<AdminFiscalRequests />} />
            <Route path="branch-requests" element={<AdminBranchRequests />} />
            <Route path="accounting-erp-requests" element={<AdminAccountingErpRequests />} />
            <Route path="vat-requests" element={<AdminVatRequests />} />
            <Route path="ai-insights-requests" element={<AdminAiInsightsRequests />} />
            <Route path="subscriptions" element={<SuperAdminSubscriptions />} />
            <Route path="billing" element={<SuperAdminBilling />} />
            <Route path="pricing" element={<SuperAdminPricing />} />
            <Route path="staff" element={<AdminStaff />} />
            <Route path="roles" element={<SuperAdminRoles />} />
            <Route path="support" element={<AdminSupport />} />
            <Route path="announcements" element={<SuperAdminAnnouncements />} />
            <Route path="broadcasts" element={<SuperAdminBroadcasts />} />
            <Route path="communications" element={<AdminCommunications />} />
            <Route path="versions" element={<SuperAdminVersions />} />
            <Route path="audit-logs" element={<SuperAdminAudit />} />
            <Route path="api-keys" element={<SuperAdminApiKeys />} />
            <Route path="desktop-releases" element={<SuperAdminDesktopReleases />} />
            <Route path="desktop-fleet" element={<SuperAdminDesktopFleet />} />
            <Route path="compliance" element={<SuperAdminCompliance />} />
            <Route path="backups" element={<SuperAdminBackups />} />
            <Route path="settings" element={<AdminSettings />} />
            <Route path="health" element={<SuperAdminHealth />} />
          </Route>

          {/* Admin Panel (Staff Operations) */}
          <Route
            path="/admin"
            element={
              <AdminRoute>
                <AdminLayout />
              </AdminRoute>
            }
          >
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<AdminDashboard />} />
            <Route path="marketing" element={<AdminMarketing />} />
            <Route path="users" element={<AdminUsers />} />
            <Route path="fiscal-requests" element={<AdminFiscalRequests />} />
            <Route path="branch-requests" element={<AdminBranchRequests />} />
            <Route path="accounting-erp-requests" element={<AdminAccountingErpRequests />} />
            <Route path="vat-requests" element={<AdminVatRequests />} />
            <Route path="ai-insights-requests" element={<AdminAiInsightsRequests />} />
            <Route path="support" element={<AdminSupport />} />
            <Route path="announcements" element={<SuperAdminAnnouncements />} />
            <Route path="versions" element={<SuperAdminVersions />} />
            <Route path="pricing" element={<SuperAdminPricing />} />
            <Route path="reports" element={<AdminReports />} />
            <Route path="profile" element={<AdminSettings />} />
            <Route path="notifications" element={<AdminNotifications />} />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </BrowserRouter>
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            borderRadius: '12px',
            background: '#1e293b',
            color: '#fff',
            fontSize: '14px',
          },
        }}
      />
    </QueryClientProvider>
  )
}
