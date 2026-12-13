// Admin-portal sidebar nav per role — extracted from AdminSidebar.jsx so
// non-component modules (AdminStaff's permission editor) can read the
// role's default page set without the react-refresh only-export-components
// rule firing on a component file.
import {
  LayoutDashboard, Building2, Users, LifeBuoy, BarChart3,
  Settings, Shield, Bell, DollarSign, Tag, Database, Activity, Mail, Lock, Eye, Megaphone, Phone, Rocket, Percent,
  Calculator, Sparkles, KeyRound, MonitorDown, Store,
} from 'lucide-react'

export const NAV_BY_ROLE = {
  super_admin: [
    // OVERVIEW
    { icon: LayoutDashboard, label: 'Dashboard', path: '/admin/super/dashboard', group: 'OVERVIEW' },
    { icon: Bell, label: 'Notifications', path: '/admin/super/notifications', group: 'OVERVIEW', badge: true },
    { icon: Activity, label: 'System Health', path: '/admin/super/health', group: 'OVERVIEW' },

    // TENANT MANAGEMENT
    { icon: Building2, label: 'All Tenants', path: '/admin/super/tenants', group: 'TENANTS' },
    { icon: Phone, label: 'Marketing Database', path: '/admin/super/marketing', group: 'TENANTS' },
    { icon: Users, label: 'User Management', path: '/admin/super/users', group: 'TENANTS' },
    { icon: Eye, label: 'Fiscal Requests', path: '/admin/super/fiscal-requests', group: 'TENANTS' },
    { icon: Store, label: 'Branch Requests', path: '/admin/super/branch-requests', group: 'TENANTS' },
    { icon: Calculator, label: 'Accounting & ERP Requests', path: '/admin/super/accounting-erp-requests', group: 'TENANTS' },
    { icon: Percent, label: 'VAT Requests', path: '/admin/super/vat-requests', group: 'TENANTS' },
    { icon: Sparkles, label: 'AI Insights Requests', path: '/admin/super/ai-insights-requests', group: 'TENANTS' },
    { icon: DollarSign, label: 'Subscriptions', path: '/admin/super/subscriptions', group: 'TENANTS' },
    { icon: BarChart3, label: 'Billing & Revenue', path: '/admin/super/billing', group: 'TENANTS' },
    { icon: Tag, label: 'Pricing Tiers', path: '/admin/super/pricing', group: 'TENANTS' },

    // STAFF MANAGEMENT
    { icon: Users, label: 'Staff Management', path: '/admin/super/staff', group: 'STAFF' },
    { icon: Lock, label: 'Roles & Permissions', path: '/admin/super/roles', group: 'STAFF' },

    // COMMUNICATIONS
    { icon: Rocket, label: 'Version Tracker', path: '/admin/super/versions', group: 'COMMS' },
    { icon: Megaphone, label: 'Announcements', path: '/admin/super/announcements', group: 'COMMS' },
    { icon: Mail, label: 'Email Broadcasts', path: '/admin/super/broadcasts', group: 'COMMS' },
    { icon: Mail, label: 'Communications', path: '/admin/super/communications', group: 'COMMS' },

    // SUPPORT
    { icon: LifeBuoy, label: 'Support Tickets', path: '/admin/super/support', group: 'SUPPORT' },

    // DESKTOP
    { icon: MonitorDown, label: 'Fleet & Security', path: '/admin/super/desktop-fleet', group: 'DESKTOP' },
    { icon: MonitorDown, label: 'Releases', path: '/admin/super/desktop-releases', group: 'DESKTOP' },

    // DEVELOPERS
    { icon: KeyRound, label: 'API Keys', path: '/admin/super/api-keys', group: 'DEVELOPERS' },

    // COMPLIANCE
    { icon: Shield, label: 'Audit Logs', path: '/admin/super/audit-logs', group: 'COMPLIANCE' },
    { icon: Eye, label: 'ZIMRA Compliance', path: '/admin/super/compliance', group: 'COMPLIANCE' },

    // SYSTEM
    { icon: Database, label: 'Backups & Recovery', path: '/admin/super/backups', group: 'SYSTEM' },
    { icon: Settings, label: 'System Settings', path: '/admin/super/settings', group: 'SYSTEM' },
  ],

  admin: [
    // LIMITED TO OPERATIONS ONLY
    { icon: LayoutDashboard, label: 'Dashboard', path: '/admin/dashboard', group: 'OPERATIONS' },
    { icon: Phone, label: 'Marketing Database', path: '/admin/marketing', group: 'OPERATIONS' },
    { icon: Users, label: 'User Management', path: '/admin/users', group: 'OPERATIONS' },
    { icon: Eye, label: 'Fiscal Requests', path: '/admin/fiscal-requests', group: 'OPERATIONS' },
    { icon: Store, label: 'Branch Requests', path: '/admin/branch-requests', group: 'OPERATIONS' },
    { icon: Calculator, label: 'Accounting & ERP Requests', path: '/admin/accounting-erp-requests', group: 'OPERATIONS' },
    { icon: Percent, label: 'VAT Requests', path: '/admin/vat-requests', group: 'OPERATIONS' },
    { icon: Sparkles, label: 'AI Insights Requests', path: '/admin/ai-insights-requests', group: 'OPERATIONS' },
    { icon: LifeBuoy, label: 'Support Tickets', path: '/admin/support', group: 'OPERATIONS' },
    { icon: Bell, label: 'Notifications', path: '/admin/notifications', group: 'OPERATIONS', badge: true },
    { icon: Rocket, label: 'Version Tracker', path: '/admin/versions', group: 'COMMS' },
    { icon: Megaphone, label: 'Send Announcement', path: '/admin/announcements', group: 'COMMS' },
    { icon: Tag, label: 'Announcement Popup', path: '/admin/pricing', group: 'COMMS' },
    { icon: Eye, label: 'Reports (View Only)', path: '/admin/reports', group: 'REPORTS', readonly: true },
    { icon: Settings, label: 'Profile Settings', path: '/admin/profile', group: 'ACCOUNT' },
  ],

  tech_support: [
    { icon: LayoutDashboard, label: 'Dashboard', path: '/admin/dashboard', group: 'SUPPORT' },
    { icon: LifeBuoy, label: 'Support Tickets', path: '/admin/support', group: 'SUPPORT' },
  ],
}
