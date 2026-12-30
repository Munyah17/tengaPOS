import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import {
  Settings as SettingsIcon, CreditCard,
  Bell, Shield, Palette, Globe, ExternalLink, Cpu,
  CheckCircle, Loader, Eye, EyeOff, X, Info,
} from 'lucide-react'
import Button from '@/components/common/Button'
import ThemeToggle from '@/components/common/ThemeToggle'
import { useThemeStore } from '@/stores/themeStore'
import { useFiscalStore } from '@/stores/fiscalStore'
import { pingDevice } from '@/lib/fiscalApi'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { useFiscalPricing, getSetting } from '@/lib/platformSettings'
import { CURRENCIES, PAYMENT_PROVIDERS } from '@/utils/constants'
import {
  fetchAllTenantData, fetchBranches, fetchReceiptConfigs,
  submitReceiptConfig, approveReceiptConfig, rejectReceiptConfig,
  submitConfigChange, fetchPendingConfigChanges, uploadDocumentLogo,
  changeOwnPassword,
} from '@/lib/db'
import { loadWithOfflineCache } from '@/lib/offlineCache'
import { INDUSTRIES } from '@/lib/whitelabelTheme'
import { PAPER_SIZES, PRINTER_CONNECTIONS, fetchAgentPrinters, printToPosPrinter } from '@/lib/posPrinter'
import { Download, Clock, Printer, BriefcaseBusiness, Sparkles, Receipt, Loader2, MessageCircle, Cloud, DatabaseBackup } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { formatCurrency, formatDate } from '@/utils/formatters'
import toast from 'react-hot-toast'

const sections = [
  { id: 'general', label: 'General', icon: SettingsIcon },
  { id: 'store', label: 'Receipts Config', icon: Printer },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'fiscalisation', label: 'ZIMRA Fiscal', icon: Cpu },
  { id: 'accounting_erp', label: 'Accounting & ERP', icon: BriefcaseBusiness },
  { id: 'ai_insights_addon', label: 'AI Insights', icon: Sparkles },
  { id: 'whatsapp_receipts_addon', label: 'WhatsApp Receipts', icon: MessageCircle },
  { id: 'cloud_access', label: 'Cloud Access', icon: Cloud },
  { id: 'backups_recovery', label: 'Backups & Recovery', icon: DatabaseBackup },
  { id: 'billing', label: 'Billing', icon: Receipt },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'security', label: 'Security', icon: Shield },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'whitelabel', label: 'White Label', icon: Globe },
  { id: 'about', label: 'About', icon: Info },
]

// Shop managers run day-to-day operations but don't own the business -
// payment gateway credentials, ZIMRA fiscal device registration, add-on
// billing decisions, and the account-security/data-export tools stay Vendor-only.
const SHOP_MANAGER_HIDDEN_SECTIONS = ['payments', 'fiscalisation', 'security', 'accounting_erp', 'ai_insights_addon', 'whatsapp_receipts_addon', 'cloud_access', 'backups_recovery']

// WhatsApp Receipts pricing fallback -- live values come from
// platform_settings.whatsapp_receipts_pricing (Super Admin editable).
const WA_FALLBACK = {
  tiers: {
    starter:  { monthly: 5,  yearly: 50,  quota: 100,  label: 'Starter' },
    growth:   { monthly: 12, yearly: 120, quota: 400,  label: 'Growth' },
    business: { monthly: 25, yearly: 250, quota: 1500, label: 'Business' },
  },
  topups: {
    topup_100: { price: 3,  credits: 100, label: '100 receipts' },
    topup_300: { price: 8,  credits: 300, label: '300 receipts' },
    topup_750: { price: 15, credits: 750, label: '750 receipts' },
  },
}

export default function Settings() {
  const [activeSection, setActiveSection] = useState('general')
  const { posMode, setPosMode } = useThemeStore()
  const { tenant, role, branch: homeBranch, initAuth, user } = useAuthStore()
  const enabledModes = tenant?.enabled_modes?.length ? tenant.enabled_modes : [tenant?.pos_mode || 'retail']
  const fiscal = useFiscalStore()
  const visibleSections = role === 'shop_manager'
    ? sections.filter((s) => !SHOP_MANAGER_HIDDEN_SECTIONS.includes(s.id))
    : sections
  const isShopManager = role === 'shop_manager'

  /* eslint-disable react-hooks/set-state-in-effect -- syncing UI state to role/tenant changes is exactly what this effect is for */
  useEffect(() => {
    if (!visibleSections.some((s) => s.id === activeSection)) setActiveSection('general')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role])
  /* eslint-enable react-hooks/set-state-in-effect */

  // ─── Platform Billing, invoices tengaPOS raises against this tenant ───
  const [searchParams] = useSearchParams()
  const [platformInvoices, setPlatformInvoices] = useState([])
  const [loadingInvoices, setLoadingInvoices] = useState(false)
  const [payingInvoiceId, setPayingInvoiceId] = useState(null)
  const [confirmingRef, setConfirmingRef] = useState(false)
  const [claimNoteFor, setClaimNoteFor] = useState(null)
  const [claimNote, setClaimNote] = useState('')

  const loadPlatformInvoices = () => {
    if (!tenant?.id) return
    setLoadingInvoices(true)
    supabase.from('platform_invoices').select('*').eq('tenant_id', tenant.id).order('created_at', { ascending: false })
      .then(({ data, error }) => { if (!error) setPlatformInvoices(data || []) })
      .finally(() => setLoadingInvoices(false))
  }
  /* eslint-disable react-hooks/set-state-in-effect -- fetch-on-mount data load */
  useEffect(loadPlatformInvoices, [tenant?.id])
  /* eslint-enable react-hooks/set-state-in-effect */

  // Returning from a Stripe/Paynow redirect for a platform invoice payment
  // -- same poll-until-webhook-lands pattern as Checkout.jsx.
  /* eslint-disable react-hooks/set-state-in-effect -- one-time reaction to payment-return URL params */
  useEffect(() => {
    const ref = searchParams.get('ref')
    const returnStatus = searchParams.get('status')
    if (!ref || !returnStatus || returnStatus === 'cancelled') return
    setActiveSection('billing')
    setConfirmingRef(true)
    let tries = 0
    const timer = setInterval(async () => {
      tries += 1
      const { data } = await supabase.from('platform_invoices').select('status').eq('reference', ref).maybeSingle()
      if (data?.status === 'paid') {
        clearInterval(timer)
        setConfirmingRef(false)
        toast.success('Payment confirmed!')
        loadPlatformInvoices()
      } else if (tries > 20) {
        clearInterval(timer)
        setConfirmingRef(false)
        toast('Still confirming, this updates automatically once it clears.', { icon: '⏳' })
      }
    }, 3000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])
  /* eslint-enable react-hooks/set-state-in-effect */

  const payPlatformInvoice = async (invoice, provider) => {
    setPayingInvoiceId(invoice.id)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const { data, error } = await supabase.functions.invoke('signup-checkout', {
        body: { type: 'platform_invoice', invoice_id: invoice.id, provider, return_url: `${window.location.origin}/app/settings` },
        headers: { Authorization: `Bearer ${session?.access_token}` },
      })
      if (error) {
        let msg = error.message
        try { const ctx = await error.context?.json(); if (ctx?.error) msg = ctx.error } catch { /* keep default */ }
        throw new Error(msg)
      }
      if (data?.error) throw new Error(data.error)
      if (!data?.url) throw new Error('No checkout URL returned')
      window.location.assign(data.url)
    } catch (err) {
      toast.error(err.message || 'Could not start payment')
      setPayingInvoiceId(null)
    }
  }

  const submitCashClaim = async (invoice) => {
    setPayingInvoiceId(invoice.id)
    try {
      const { error } = await supabase.rpc('request_platform_invoice_cash_confirmation', { p_invoice_id: invoice.id, p_note: claimNote.trim() || null })
      if (error) throw error
      toast.success("We'll confirm your payment shortly")
      setClaimNoteFor(null)
      setClaimNote('')
    } catch (err) {
      toast.error(err.message || 'Failed to submit')
    } finally {
      setPayingInvoiceId(null)
    }
  }

  // Shop Manager edits apply immediately but revert automatically if the
  // Vendor hasn't approved within 48 hours, this tracks anything still
  // awaiting that decision so the editor can see their own submission status.
  const [pendingChanges, setPendingChanges] = useState([])
  const loadPendingChanges = () => {
    if (!tenant?.id) return
    fetchPendingConfigChanges(tenant.id).then(setPendingChanges).catch((err) => console.warn('Failed to load pending config changes:', err))
  }
  useEffect(loadPendingChanges, [tenant?.id])
  const findPendingChange = (configArea, receiptBranchId = null) =>
    pendingChanges.find((c) => c.status === 'pending' && c.config_area === configArea
      && (configArea !== 'receipts_config' || (c.receipt_branch_id || null) === (receiptBranchId || null)))
  const hoursLeft = (expiresAt) => Math.max(0, Math.round((new Date(expiresAt) - new Date()) / 3600000))

  // ─── Receipts Config: real, persisted receipt branding/paper/template ───
  const RECEIPT_TEMPLATES = [
    { key: 'zimra_default', label: 'ZIMRA Default Receipt', hint: 'Standard ZIMRA-format receipt, no customisation.' },
    { key: 'zimra_customized', label: 'ZIMRA + Customisation', hint: 'ZIMRA format, with your own store info and footer message.' },
    { key: 'fully_customized', label: 'Fully Customized Receipt', hint: 'Your own layout, hides the ZIMRA fiscal section even if fiscalisation is active.' },
  ]
  const [branches, setBranches] = useState([])
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' })
  const [pwSaving, setPwSaving] = useState(false)
  const [receiptConfigs, setReceiptConfigs] = useState([])
  const [scopeBranchId, setScopeBranchId] = useState(role === 'shop_manager' ? (homeBranch?.id || '') : '')
  const [receiptForm, setReceiptForm] = useState({
    templateMode: 'zimra_default', storeName: '', storeAddress: '', storeContacts: '',
    tin: '', vatNumber: '', footerMessage: '', paperWidthMm: 80, printerConnection: 'usb',
    showPosPrint: true, autoPrint: false, headerMessage: '', customLines: [], logoUrl: '', bankDetails: '', comPort: '', printerName: '',
  })
  // What the local Print Agent can see on THIS device (installed printers,
  // Windows default, COM ports) -- feeds the printer-name picker + COM
  // datalist. null when the agent isn't running here (e.g. Android webapp).
  const [agentStatus, setAgentStatus] = useState(null)
  const [agentProbed, setAgentProbed] = useState(false)
  const [testPrinting, setTestPrinting] = useState(false)
  const [uploadingLogo, setUploadingLogo] = useState(false)
  const [savingReceiptConfig, setSavingReceiptConfig] = useState(false)

  const loadReceiptConfigs = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(['receiptConfigs', tenant.id], () => fetchReceiptConfigs(tenant.id), {
      onData: setReceiptConfigs,
    })
  }
  useEffect(loadReceiptConfigs, [tenant?.id])
  useEffect(() => {
    if (!tenant?.id) return
    fetchBranches(tenant.id).then(setBranches).catch(() => toast.error("Couldn't load branches"))
  }, [tenant?.id])

  // Probe the local Print Agent when the printer config tab opens so the
  // printer picker shows what's actually installed on this till. Cheap and
  // silent when the agent isn't running (Android webapp, agent not installed).
  useEffect(() => {
    if (activeSection !== 'store') return
    fetchAgentPrinters().then((s) => { setAgentStatus(s); setAgentProbed(true) })
  }, [activeSection])

  // Populate the form from whatever config already exists for the selected
  // scope (tenant default, or a specific branch), blank/defaults otherwise.
  // A scope can now hold two rows: the approved config plus a pending draft.
  // Shop managers see their own pending submission first (that's what they're
  // editing); vendors see the approved config that's actually printing.
  /* eslint-disable react-hooks/set-state-in-effect -- syncing the form to the selected branch's saved config */
  useEffect(() => {
    const scopeRows = receiptConfigs.filter((c) => (c.branch_id || '') === (scopeBranchId || ''))
    const existing = role === 'shop_manager'
      ? (scopeRows.find((c) => c.pending_approval) || scopeRows.find((c) => !c.pending_approval))
      : (scopeRows.find((c) => !c.pending_approval) || scopeRows[0])
    setReceiptForm({
      templateMode: existing?.template_mode || 'zimra_default',
      storeName: existing?.store_name || '',
      storeAddress: existing?.store_address || '',
      storeContacts: existing?.store_contacts || '',
      tin: existing?.tin || '',
      vatNumber: existing?.vat_number || '',
      footerMessage: existing?.footer_message || '',
      paperWidthMm: existing?.paper_width_mm || 80,
      printerConnection: existing?.printer_connection || 'usb',
      showPosPrint: existing?.show_pos_print !== false,
      autoPrint: existing?.auto_print === true,
      headerMessage: existing?.header_message || '',
      customLines: Array.isArray(existing?.custom_lines) ? existing.custom_lines : [],
      logoUrl: existing?.logo_url || '',
      bankDetails: existing?.bank_details || '',
      comPort: existing?.com_port || '',
      printerName: existing?.printer_name || '',
    })
  }, [scopeBranchId, receiptConfigs, role])
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleTestPrint = async () => {
    setTestPrinting(true)
    try {
      const now = new Date()
      await printToPosPrinter([
        { text: 'TENGAPOS TEST RECEIPT', bold: true, center: true },
        { text: `${now.toLocaleDateString()} ${now.toLocaleTimeString()}`, center: true },
        '--------------------------------',
        { text: 'Printer output is working.', center: true },
        { text: `Connection: ${receiptForm.printerConnection}${receiptForm.comPort ? ' ' + receiptForm.comPort : ''}${receiptForm.printerName ? ' ' + receiptForm.printerName : ''}`, center: true },
      ], receiptForm.printerConnection, receiptForm.comPort, receiptForm.printerName)
      toast.success('Test receipt sent to the printer')
    } catch (err) {
      toast.error(err.message || 'Test print failed')
    } finally {
      setTestPrinting(false)
    }
  }

  const handleSaveReceiptConfig = async () => {
    setSavingReceiptConfig(true)
    try {
      if (isShopManager) {
        // Applies immediately and reverts automatically if the Vendor
        // hasn't approved it within 48 hours, see submit_config_change.
        await submitConfigChange(tenant.id, homeBranch?.id, 'receipts_config', scopeBranchId || null, {
          template_mode: receiptForm.templateMode,
          store_name: receiptForm.storeName,
          store_address: receiptForm.storeAddress,
          store_contacts: receiptForm.storeContacts,
          tin: receiptForm.tin,
          vat_number: receiptForm.vatNumber,
          footer_message: receiptForm.footerMessage,
          paper_width_mm: receiptForm.paperWidthMm,
          printer_connection: receiptForm.printerConnection,
          show_pos_print: receiptForm.showPosPrint,
          auto_print: receiptForm.autoPrint,
          header_message: receiptForm.headerMessage,
          custom_lines: receiptForm.customLines,
          logo_url: receiptForm.logoUrl,
          bank_details: receiptForm.bankDetails,
          com_port: receiptForm.comPort,
          printer_name: receiptForm.printerName,
        })
        toast.success("Receipt config updated, awaiting the owner's approval (reverts automatically in 48h if not approved)")
        loadPendingChanges()
      } else {
        await submitReceiptConfig({ ...receiptForm, branchId: scopeBranchId || null })
        toast.success('Receipt config saved')
      }
      loadReceiptConfigs()
    } catch (err) {
      toast.error(err.message || 'Failed to save receipt config')
    } finally {
      setSavingReceiptConfig(false)
    }
  }

  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file || !tenant?.id) return
    setUploadingLogo(true)
    try {
      const url = await uploadDocumentLogo(tenant.id, file)
      setReceiptForm((f) => ({ ...f, logoUrl: url }))
      toast.success('Logo uploaded, click Save to apply it to quotes and invoices')
    } catch (err) {
      toast.error(err.message || 'Failed to upload logo')
    } finally {
      setUploadingLogo(false)
      e.target.value = ''
    }
  }

  const handleApproveReceiptConfig = async (id) => {
    try {
      await approveReceiptConfig(id)
      toast.success('Approved')
      loadReceiptConfigs()
    } catch (err) {
      toast.error(err.message || 'Failed to approve')
    }
  }

  const handleRejectReceiptConfig = async (id) => {
    try {
      await rejectReceiptConfig(id)
      toast.success('Rejected')
      loadReceiptConfigs()
    } catch (err) {
      toast.error(err.message || 'Failed to reject')
    }
  }

  const pendingConfigs = receiptConfigs.filter((c) => c.pending_approval)

  // ─── Fiscalisation add-on subscription ───
  const fiscalPricing = useFiscalPricing()
  const fiscalUnlocked = tenant?.features?.fiscalisation === true
  const [fiscalPeriod, setFiscalPeriod] = useState('monthly')
  const [fiscalPayMethod, setFiscalPayMethod] = useState('paynow')
  const [fiscalRequesting, setFiscalRequesting] = useState(false)
  const [pendingFiscalRequest, setPendingFiscalRequest] = useState(null)

  const loadPendingFiscalRequest = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['pendingFiscalRequest', tenant.id],
      () => supabase
        .from('fiscalisation_requests')
        .select('*')
        .eq('tenant_id', tenant.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data, error }) => { if (error) throw error; return data }),
      { onData: setPendingFiscalRequest },
    )
  }
  useEffect(loadPendingFiscalRequest, [tenant?.id])

  const requestFiscalisation = async () => {
    setFiscalRequesting(true)
    try {
      const price = fiscalPricing[fiscalPeriod]?.price
      if (fiscalPayMethod === 'cash') {
        // Cash: goes to the operations team for approval
        const { error } = await supabase.from('fiscalisation_requests').insert({
          tenant_id: tenant.id,
          period: fiscalPeriod,
          method: 'cash',
          amount: price,
        })
        if (error) throw error
        toast.success('Request sent! Our team will confirm your cash payment and activate fiscalisation.')
        setPendingFiscalRequest({ status: 'pending', period: fiscalPeriod, method: 'cash' })
      } else {
        // Online: hosted checkout (Stripe or Paynow), webhook unlocks the feature
        const { data: { session } } = await supabase.auth.getSession()
        const { data, error } = await supabase.functions.invoke('signup-checkout', {
          body: {
            type: 'fiscalisation',
            period: fiscalPeriod,
            provider: fiscalPayMethod,
            return_url: `${window.location.origin}/app/settings`,
          },
          headers: { Authorization: `Bearer ${session?.access_token}` },
        })
        if (error) {
          let msg = error.message
          try {
            const ctx = await error.context?.json()
            if (ctx?.error) msg = ctx.error
          } catch { /* keep default */ }
          throw new Error(msg)
        }
        if (data?.error) throw new Error(data.error)
        if (!data?.url) throw new Error('No checkout URL returned')
        window.location.href = data.url
        return
      }
    } catch (err) {
      toast.error(err.message || 'Could not submit request')
    } finally {
      setFiscalRequesting(false)
    }
  }

  // ─── Accounting & ERP add-on ($5/month flat, houses HR & Payroll and Invoicing) ───
  const ERP_PRICING = { monthly: { price: 5, label: 'Monthly' }, quarterly: { price: 13, label: '3 Months' }, halfyear: { price: 24, label: '6 Months' }, yearly: { price: 45, label: 'Yearly' } }
  const erpUnlocked = tenant?.features?.accounting_erp === true
  const [erpPeriod, setErpPeriod] = useState('monthly')
  const [erpPayMethod, setErpPayMethod] = useState('paynow')
  const [erpRequesting, setErpRequesting] = useState(false)
  const [pendingErpRequest, setPendingErpRequest] = useState(null)

  const loadPendingErpRequest = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['pendingErpRequest', tenant.id],
      () => supabase
        .from('accounting_erp_requests')
        .select('*')
        .eq('tenant_id', tenant.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data, error }) => { if (error) throw error; return data }),
      { onData: setPendingErpRequest },
    )
  }
  useEffect(loadPendingErpRequest, [tenant?.id])

  const requestAccountingErp = async () => {
    setErpRequesting(true)
    try {
      const price = ERP_PRICING[erpPeriod]?.price
      if (erpPayMethod === 'cash') {
        const { error } = await supabase.from('accounting_erp_requests').insert({
          tenant_id: tenant.id,
          period: erpPeriod,
          method: 'cash',
          amount: price,
        })
        if (error) throw error
        toast.success('Request sent! Our team will confirm your cash payment and activate Accounting & ERP.')
        setPendingErpRequest({ status: 'pending', period: erpPeriod, method: 'cash' })
      } else {
        const { data: { session } } = await supabase.auth.getSession()
        const { data, error } = await supabase.functions.invoke('signup-checkout', {
          body: {
            type: 'accounting_erp',
            period: erpPeriod,
            provider: erpPayMethod,
            return_url: `${window.location.origin}/app/settings`,
          },
          headers: { Authorization: `Bearer ${session?.access_token}` },
        })
        if (error) {
          let msg = error.message
          try {
            const ctx = await error.context?.json()
            if (ctx?.error) msg = ctx.error
          } catch { /* keep default */ }
          throw new Error(msg)
        }
        if (data?.error) throw new Error(data.error)
        if (!data?.url) throw new Error('No checkout URL returned')
        window.location.href = data.url
        return
      }
    } catch (err) {
      toast.error(err.message || 'Could not submit request')
    } finally {
      setErpRequesting(false)
    }
  }

  // ─── AI Insights add-on ($1/month) ───
  const AI_PRICING = { monthly: { price: 1, label: 'Monthly' }, quarterly: { price: 3, label: '3 Months' }, halfyear: { price: 5, label: '6 Months' }, yearly: { price: 9, label: 'Yearly' } }
  const aiUnlocked = tenant?.features?.ai_insights === true
  const [aiPeriod, setAiPeriod] = useState('monthly')
  const [aiPayMethod, setAiPayMethod] = useState('paynow')
  const [aiRequesting, setAiRequesting] = useState(false)
  const [pendingAiRequest, setPendingAiRequest] = useState(null)

  const loadPendingAiRequest = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['pendingAiRequest', tenant.id],
      () => supabase
        .from('ai_insights_requests')
        .select('*')
        .eq('tenant_id', tenant.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data, error }) => { if (error) throw error; return data }),
      { onData: setPendingAiRequest },
    )
  }
  useEffect(loadPendingAiRequest, [tenant?.id])

  const requestAiInsights = async () => {
    setAiRequesting(true)
    try {
      const price = AI_PRICING[aiPeriod]?.price
      if (aiPayMethod === 'cash') {
        const { error } = await supabase.from('ai_insights_requests').insert({
          tenant_id: tenant.id,
          period: aiPeriod,
          method: 'cash',
          amount: price,
        })
        if (error) throw error
        toast.success('Request sent! Our team will confirm your cash payment and activate AI Insights.')
        setPendingAiRequest({ status: 'pending', period: aiPeriod, method: 'cash' })
      } else {
        const { data: { session } } = await supabase.auth.getSession()
        const { data, error } = await supabase.functions.invoke('signup-checkout', {
          body: {
            type: 'ai_insights',
            period: aiPeriod,
            provider: aiPayMethod,
            return_url: `${window.location.origin}/app/settings`,
          },
          headers: { Authorization: `Bearer ${session?.access_token}` },
        })
        if (error) {
          let msg = error.message
          try {
            const ctx = await error.context?.json()
            if (ctx?.error) msg = ctx.error
          } catch { /* keep default */ }
          throw new Error(msg)
        }
        if (data?.error) throw new Error(data.error)
        if (!data?.url) throw new Error('No checkout URL returned')
        window.location.href = data.url
        return
      }
    } catch (err) {
      toast.error(err.message || 'Could not submit request')
    } finally {
      setAiRequesting(false)
    }
  }

  // ─── WhatsApp Receipts add-on (metered: tier quota + top-up credits) ───
  // Pricing comes from platform_settings.whatsapp_receipts_pricing so the
  // Super Admin can retune tiers/packs without a deploy. Online payment
  // only -- cash approval would need its own admin review page (see
  // AdminAiInsightsRequests.jsx for that pattern) which isn't built for
  // this add-on yet.
  const [waPricing, setWaPricing] = useState(WA_FALLBACK)
  const [waUsage, setWaUsage] = useState(null)
  const whatsappUnlocked = tenant?.features?.whatsapp_receipts === true
  const [waTier, setWaTier] = useState('starter')
  const [whatsappPeriod, setWhatsappPeriod] = useState('monthly')
  const [whatsappPayMethod, setWhatsappPayMethod] = useState('paynow')
  const [whatsappRequesting, setWhatsappRequesting] = useState(false)

  useEffect(() => {
    getSetting('whatsapp_receipts_pricing', null).then((v) => {
      if (v?.tiers || v?.topups) {
        setWaPricing({
          tiers: { ...WA_FALLBACK.tiers, ...(v.tiers || {}) },
          topups: { ...WA_FALLBACK.topups, ...(v.topups || {}) },
        })
      }
    })
  }, [])

  useEffect(() => {
    if (!whatsappUnlocked || !tenant?.id) return
    supabase.rpc('whatsapp_receipts_usage', { p_tenant_id: tenant.id })
      .then(({ data }) => { if (data?.ok) setWaUsage(data) })
  }, [whatsappUnlocked, tenant?.id])

  const requestWhatsappCheckout = async (type, extra) => {
    setWhatsappRequesting(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const { data, error } = await supabase.functions.invoke('signup-checkout', {
        body: {
          type,
          ...extra,
          provider: whatsappPayMethod,
          return_url: `${window.location.origin}/app/settings`,
        },
        headers: { Authorization: `Bearer ${session?.access_token}` },
      })
      if (error) {
        let msg = error.message
        try {
          const ctx = await error.context?.json()
          if (ctx?.error) msg = ctx.error
        } catch { /* keep default */ }
        throw new Error(msg)
      }
      if (data?.error) throw new Error(data.error)
      if (!data?.url) throw new Error('No checkout URL returned')
      window.location.assign(data.url)
    } catch (err) {
      toast.error(err.message || 'Could not start checkout')
      setWhatsappRequesting(false)
    }
  }

  const requestWhatsappReceipts = () => requestWhatsappCheckout('whatsapp_receipts', { tier: waTier, period: whatsappPeriod })
  const requestWhatsappTopup = (pack) => requestWhatsappCheckout('whatsapp_topup', { topup: pack })

  // ─── Cloud Access ($5/month per branch, Head Office portal) ───
  const CLOUD_ACCESS_MONTHLY = 5
  const [cloudBranchId, setCloudBranchId] = useState('')
  const [cloudMonths, setCloudMonths] = useState(1)
  const [cloudPayMethod, setCloudPayMethod] = useState('paynow')
  const [cloudRequesting, setCloudRequesting] = useState(false)
  const [cloudRequests, setCloudRequests] = useState([])

  const loadCloudAccessRequests = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['cloudAccessRequests', tenant.id],
      () => supabase
        .from('cloud_access_requests')
        .select('*, branches(name)')
        .eq('tenant_id', tenant.id)
        .order('created_at', { ascending: false })
        .limit(10)
        .then(({ data, error }) => { if (error) throw error; return data || [] }),
      { onData: setCloudRequests },
    )
  }
  useEffect(loadCloudAccessRequests, [tenant?.id])

  const cloudAccessUntil = (branch) => branch?.cloud_access_paid_until ? new Date(branch.cloud_access_paid_until) : null
  const cloudAccessActive = (branch) => branch?.cloud_access_enabled && cloudAccessUntil(branch) > new Date()
  const cloudAmount = CLOUD_ACCESS_MONTHLY * cloudMonths

  const subscribeCloudAccess = async () => {
    const branch = branches.find((b) => b.id === cloudBranchId)
    if (!branch) { toast.error('Choose a branch first'); return }
    setCloudRequesting(true)
    try {
      const { data: reqRow, error: reqErr } = await supabase
        .from('cloud_access_requests')
        .insert({
          tenant_id: tenant.id,
          branch_id: branch.id,
          months: cloudMonths,
          amount: cloudAmount,
          method: cloudPayMethod,
        })
        .select('id')
        .single()
      if (reqErr) throw reqErr

      if (cloudPayMethod === 'cash') {
        toast.success('Request sent! Our team will confirm your payment and enable Cloud Access.')
        loadCloudAccessRequests()
        setCloudRequesting(false)
        return
      }

      const { data: { session } } = await supabase.auth.getSession()
      const { data, error } = await supabase.functions.invoke('signup-checkout', {
        body: {
          type: 'cloud_access',
          cloud_access_request_id: reqRow.id,
          provider: cloudPayMethod,
          return_url: `${window.location.origin}/app/settings`,
        },
        headers: { Authorization: `Bearer ${session?.access_token}` },
      })
      if (error) {
        let msg = error.message
        try {
          const ctx = await error.context?.json()
          if (ctx?.error) msg = ctx.error
        } catch { /* keep default */ }
        throw new Error(msg)
      }
      if (data?.error) throw new Error(data.error)
      if (!data?.url) throw new Error('No checkout URL returned')
      window.location.href = data.url
    } catch (err) {
      toast.error(err.message || 'Could not submit request')
      setCloudRequesting(false)
    }
  }

  // ─── Backups & Recovery (paid add-on, priced by storage tier) ───
  const [backupPricing, setBackupPricing] = useState({ 5: 3, 20: 8, 100: 20 })
  const [backupTier, setBackupTier] = useState(5)
  const [backupMonths, setBackupMonths] = useState(1)
  const [backupPayMethod, setBackupPayMethod] = useState('paynow')
  const [backupRequesting, setBackupRequesting] = useState(false)
  const [backupRequests, setBackupRequests] = useState([])
  const [backupSnapshots, setBackupSnapshots] = useState([])
  const [backupExporting, setBackupExporting] = useState(false)
  const [restoreTarget, setRestoreTarget] = useState(null)
  const [restoreConfirm, setRestoreConfirm] = useState('')
  const [restoring, setRestoring] = useState(false)

  const backupActive = tenant?.backup_expires_at && new Date(tenant.backup_expires_at) > new Date()
  const backupAmount = (backupPricing[backupTier] || 0) * backupMonths

  const loadBackupState = () => {
    if (!tenant?.id) return
    getSetting('backup_pricing', null).then((v) => { if (v) setBackupPricing({ 5: 3, 20: 8, 100: 20, ...v }) })
    supabase.from('backup_requests').select('*').eq('tenant_id', tenant.id).order('created_at', { ascending: false }).limit(10)
      .then(({ data }) => setBackupRequests(data || []))
    supabase.from('backup_snapshots').select('*').eq('tenant_id', tenant.id).order('created_at', { ascending: false }).limit(20)
      .then(({ data }) => setBackupSnapshots(data || []))
  }
  useEffect(loadBackupState, [tenant?.id])

  const subscribeBackups = async () => {
    setBackupRequesting(true)
    try {
      const { data: reqRow, error: reqErr } = await supabase
        .from('backup_requests')
        .insert({ tenant_id: tenant.id, tier_gb: backupTier, months: backupMonths, amount: backupAmount, method: backupPayMethod })
        .select('id')
        .single()
      if (reqErr) throw reqErr

      if (backupPayMethod === 'cash') {
        toast.success('Request sent! Our team will confirm your payment and activate the add-on.')
        loadBackupState()
        setBackupRequesting(false)
        return
      }
      const { data: { session } } = await supabase.auth.getSession()
      const { data, error } = await supabase.functions.invoke('signup-checkout', {
        body: { type: 'backup', backup_request_id: reqRow.id, provider: backupPayMethod, return_url: `${window.location.origin}/app/settings` },
        headers: { Authorization: `Bearer ${session?.access_token}` },
      })
      if (error) {
        let msg = error.message
        try { const ctx = await error.context?.json(); if (ctx?.error) msg = ctx.error } catch { /* keep default */ }
        throw new Error(msg)
      }
      if (data?.error) throw new Error(data.error)
      if (!data?.url) throw new Error('No checkout URL returned')
      window.location.href = data.url
    } catch (err) {
      toast.error(err.message || 'Could not submit request')
      setBackupRequesting(false)
    }
  }

  const exportNow = async () => {
    setBackupExporting(true)
    const { data, error } = await supabase.functions.invoke('backup-export', {
      body: { action: 'export', tenant_id: tenant.id },
    })
    setBackupExporting(false)
    if (error || !data?.ok) return toast.error(data?.error || error?.message || 'Export failed')
    toast.success(`Snapshot saved, ${(data.bytes / 1048576).toFixed(1)} MB across ${data.rows} rows`)
    loadBackupState()
  }

  const downloadSnapshot = async (snap) => {
    const { data, error } = await supabase.functions.invoke('backup-export', {
      body: { action: 'download_url', tenant_id: tenant.id, path: snap.storage_path },
    })
    if (error || !data?.url) return toast.error(data?.error || error?.message || 'Could not get download link')
    window.open(data.url, '_blank')
  }

  const restoreSnapshot = async () => {
    if (restoreConfirm !== 'RESTORE' || !restoreTarget) return
    setRestoring(true)
    const { data, error } = await supabase.functions.invoke('backup-export', {
      body: { action: 'restore', tenant_id: tenant.id, path: restoreTarget.storage_path, confirm: 'RESTORE' },
    })
    setRestoring(false)
    if (error || !data?.ok) return toast.error(data?.error || error?.message || 'Restore failed')
    const failed = data.errors ? Object.keys(data.errors).length : 0
    const tables = Object.keys(data.restored || {}).length
    toast.success(`Restored ${tables} tables${failed ? `, ${failed} reported errors` : ''}. Reload to see your data.`)
    setRestoreTarget(null)
    setRestoreConfirm('')
    loadBackupState()
  }

  // Paynow integration state
  const [paynowId, setPaynowId] = useState('')
  const [paynowKey, setPaynowKey] = useState('')
  const [showPaynowKey, setShowPaynowKey] = useState(false)
  const [paynowSaving, setPaynowSaving] = useState(false)
  const [paynowConfigured, setPaynowConfigured] = useState(false)

  const loadPaynowConfig = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['paynowConfig', tenant.id],
      () => supabase
        .from('tenants')
        .select('paynow_integration_id, paynow_integration_key')
        .eq('id', tenant.id)
        .single()
        .then(({ data, error }) => { if (error) throw error; return data }),
      {
        onData: (data) => {
          if (data?.paynow_integration_id) {
            setPaynowId(data.paynow_integration_id)
            setPaynowKey(data.paynow_integration_key || '')
            setPaynowConfigured(true)
          }
        },
      },
    )
  }
  useEffect(loadPaynowConfig, [tenant?.id])

  const handleSavePaynow = async () => {
    if (!paynowId.trim() || !paynowKey.trim()) {
      toast.error('Both Integration ID and Integration Key are required')
      return
    }
    setPaynowSaving(true)
    try {
      const { error } = await supabase
        .from('tenants')
        .update({ paynow_integration_id: paynowId.trim(), paynow_integration_key: paynowKey.trim() })
        .eq('id', tenant.id)
      if (error) throw error
      setPaynowConfigured(true)
      toast.success('Paynow credentials saved')
    } catch (err) {
      toast.error(err.message || 'Failed to save Paynow settings')
    } finally {
      setPaynowSaving(false)
    }
  }

  // Stripe integration state, tenant's own keys, mirrors the Paynow card
  const [stripePubKey, setStripePubKey] = useState('')
  const [stripeSecretKey, setStripeSecretKey] = useState('')
  const [showStripeKey, setShowStripeKey] = useState(false)
  const [stripeSaving, setStripeSaving] = useState(false)
  const [stripeConfigured, setStripeConfigured] = useState(false)

  const loadStripeConfig = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['stripeConfig', tenant.id],
      () => supabase
        .from('tenants')
        .select('stripe_publishable_key, stripe_secret_key')
        .eq('id', tenant.id)
        .single()
        .then(({ data, error }) => { if (error) throw error; return data }),
      {
        onData: (data) => {
          if (data?.stripe_publishable_key) {
            setStripePubKey(data.stripe_publishable_key)
            setStripeSecretKey(data.stripe_secret_key || '')
            setStripeConfigured(true)
          }
        },
      },
    )
  }
  useEffect(loadStripeConfig, [tenant?.id])

  const handleSaveStripe = async () => {
    if (!stripePubKey.trim() || !stripeSecretKey.trim()) {
      toast.error('Both Publishable Key and Secret Key are required')
      return
    }
    setStripeSaving(true)
    try {
      const { error } = await supabase
        .from('tenants')
        .update({ stripe_publishable_key: stripePubKey.trim(), stripe_secret_key: stripeSecretKey.trim() })
        .eq('id', tenant.id)
      if (error) throw error
      setStripeConfigured(true)
      toast.success('Stripe credentials saved')
    } catch (err) {
      toast.error(err.message || 'Failed to save Stripe settings')
    } finally {
      setStripeSaving(false)
    }
  }

  // ZeePay integration state, tenant's own keys, mirrors the Paynow card.
  // The webhook secret is what ZeePay signs payment events with -- without
  // it, webhooks land but get rejected, and status falls back to polling.
  const [zeepayKey, setZeepayKey] = useState('')
  const [zeepayWebhook, setZeepayWebhook] = useState('')
  const [showZeepayKey, setShowZeepayKey] = useState(false)
  const [zeepaySaving, setZeepaySaving] = useState(false)
  const [zeepayConfigured, setZeepayConfigured] = useState(false)

  const loadZeePayConfig = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['zeepayConfig', tenant.id],
      () => supabase
        .from('tenants')
        .select('zeepay_api_key, zeepay_webhook_secret')
        .eq('id', tenant.id)
        .single()
        .then(({ data, error }) => { if (error) throw error; return data }),
      {
        onData: (data) => {
          if (data?.zeepay_api_key) {
            setZeepayKey(data.zeepay_api_key)
            setZeepayWebhook(data.zeepay_webhook_secret || '')
            setZeepayConfigured(true)
          }
        },
      },
    )
  }
  useEffect(loadZeePayConfig, [tenant?.id])

  const handleSaveZeePay = async () => {
    if (!zeepayKey.trim()) {
      toast.error('API Key is required')
      return
    }
    setZeepaySaving(true)
    try {
      const { error } = await supabase
        .from('tenants')
        .update({
          zeepay_api_key:        zeepayKey.trim(),
          zeepay_webhook_secret: zeepayWebhook.trim() || null,
        })
        .eq('id', tenant.id)
      if (error) throw error
      setZeepayConfigured(true)
      toast.success('ZeePay credentials saved')
    } catch (err) {
      toast.error(err.message || 'Failed to save ZeePay settings')
    } finally {
      setZeepaySaving(false)
    }
  }

  // "Refresh Online Updates" button, reload all of this page's network data
  useEffect(() => {
    const handler = () => { loadPendingFiscalRequest(); loadPaynowConfig(); loadStripeConfig(); loadZeePayConfig() }
    window.addEventListener('tengapos:force-refresh', handler)
    return () => window.removeEventListener('tengapos:force-refresh', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant?.id])

  // ─── General: business name, currency, VAT ───
  const [businessName, setBusinessName] = useState(tenant?.name || '')
  const [currency, setCurrency] = useState(tenant?.currency || 'USD')
  const [vatEnabled, setVatEnabledLocal] = useState(tenant?.vat_enabled !== false)
  const [vatRate, setVatRate] = useState(tenant?.vat_rate ?? 15.5)
  // Vendor-only, plain free switch (no unlock flow like VAT) -- see
  // 1786190000_salesperson_capture_toggle.sql. Off by default so it never
  // newly appears for a tenant that didn't ask for it.
  const [salespersonCaptureEnabled, setSalespersonCaptureEnabled] = useState(tenant?.salesperson_capture_enabled === true)
  // Placeholder seam for a future health263.system integration -- no code
  // reads or acts on this yet, see 1786290000_health263_stub.sql.
  const [health263FacilityId, setHealth263FacilityId] = useState(tenant?.health263_facility_id || '')
  const [generalSaving, setGeneralSaving] = useState(false)

  /* eslint-disable react-hooks/set-state-in-effect -- syncing form fields to the loaded tenant record */
  useEffect(() => {
    if (tenant) {
      setBusinessName(tenant.name || '')
      setCurrency(tenant.currency || 'USD')
      setVatEnabledLocal(tenant.vat_enabled !== false)
      setVatRate(tenant.vat_rate ?? 15.5)
      setSalespersonCaptureEnabled(tenant.salesperson_capture_enabled === true)
      setHealth263FacilityId(tenant.health263_facility_id || '')
    }
  }, [tenant])
  /* eslint-enable react-hooks/set-state-in-effect */

  // ─── VAT: free platform-gated request, Vendor requests, Super Admin
  // approves. Once unlocked, the toggle above is a normal free switch,
  // Vendor-only (Shop Managers see it but can't touch it). ───
  const vatUnlocked = tenant?.features?.vat === true
  const [vatNumberInput, setVatNumberInput] = useState('')
  const [vatRequestNotes, setVatRequestNotes] = useState('')
  const [vatRequesting, setVatRequesting] = useState(false)
  const [pendingVatRequest, setPendingVatRequest] = useState(null)

  const loadPendingVatRequest = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(
      ['pendingVatRequest', tenant.id],
      () => supabase
        .from('vat_requests')
        .select('*')
        .eq('tenant_id', tenant.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data, error }) => { if (error) throw error; return data }),
      { onData: setPendingVatRequest },
    )
  }
  useEffect(loadPendingVatRequest, [tenant?.id])

  const requestVat = async () => {
    setVatRequesting(true)
    try {
      const { error } = await supabase.from('vat_requests').insert({
        tenant_id: tenant.id,
        vat_number: vatNumberInput.trim() || null,
        notes: vatRequestNotes.trim() || null,
      })
      if (error) throw error
      toast.success('Request sent! Our team will verify and enable VAT on your account.')
      setPendingVatRequest({ status: 'pending' })
    } catch (err) {
      toast.error(err.message || 'Could not submit request')
    } finally {
      setVatRequesting(false)
    }
  }

  const handleSaveGeneral = async () => {
    setGeneralSaving(true)
    try {
      if (isShopManager) {
        // Applies immediately and reverts automatically if the Vendor
        // hasn't approved it within 48 hours. VAT never goes through this
        // path, Shop Managers can't see or edit it at all (see below).
        await submitConfigChange(tenant.id, homeBranch?.id, 'general', null, {
          name: businessName.trim(),
          currency,
        })
        toast.success("Settings updated, awaiting the owner's approval (reverts automatically in 48h if not approved)")
        loadPendingChanges()
      } else {
        const { error } = await supabase
          .from('tenants')
          .update({
            name: businessName.trim(), currency, vat_enabled: vatEnabled, vat_rate: Number(vatRate) || 15.5,
            salesperson_capture_enabled: salespersonCaptureEnabled,
            health263_facility_id: health263FacilityId.trim() || null,
          })
          .eq('id', tenant.id)
        if (error) throw error
        toast.success('Settings saved')
      }
      await initAuth()
    } catch (err) {
      toast.error(err.message || 'Failed to save settings')
    } finally {
      setGeneralSaving(false)
    }
  }

  // ─── Download all data ───
  const [downloadingData, setDownloadingData] = useState(false)
  const handleChangePassword = async (e) => {
    e.preventDefault()
    if (pwForm.next.length < 8) { toast.error('New password must be at least 8 characters'); return }
    if (pwForm.next !== pwForm.confirm) { toast.error("New passwords don't match"); return }
    setPwSaving(true)
    try {
      await changeOwnPassword(user?.email, pwForm.current, pwForm.next)
      setPwForm({ current: '', next: '', confirm: '' })
      toast.success('Password changed')
    } catch (err) {
      toast.error(err.message || 'Could not change password')
    } finally {
      setPwSaving(false)
    }
  }

  const handleDownloadData = async () => {
    setDownloadingData(true)
    try {
      const data = await fetchAllTenantData(tenant.id)
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `tengapos-data-${tenant.name?.replace(/\s+/g, '-') || 'export'}-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      toast.success('Your data has been downloaded')
    } catch (err) {
      toast.error(err.message || 'Failed to export data')
    } finally {
      setDownloadingData(false)
    }
  }

  // ─── Delete test data (Vendor-only, own tenant, date-range scoped) ───
  const [cleanupFrom, setCleanupFrom] = useState('')
  const [cleanupTo, setCleanupTo] = useState('')
  const [cleanupPreview, setCleanupPreview] = useState(null)
  const [cleanupConfirmText, setCleanupConfirmText] = useState('')
  const [cleanupBusy, setCleanupBusy] = useState(false)

  const previewCleanup = async () => {
    if (!cleanupFrom || !cleanupTo) { toast.error('Pick a date range'); return }
    setCleanupBusy(true)
    setCleanupPreview(null)
    setCleanupConfirmText('')
    try {
      const { data, error } = await supabase.rpc('delete_test_transactions', {
        p_from: new Date(cleanupFrom).toISOString(),
        p_to: new Date(cleanupTo + 'T23:59:59').toISOString(),
        p_dry_run: true,
      })
      if (error) throw error
      setCleanupPreview(data)
    } catch (err) {
      toast.error(err.message || 'Failed to preview')
    } finally {
      setCleanupBusy(false)
    }
  }

  const confirmCleanup = async () => {
    if (cleanupConfirmText !== 'ARCHIVE') { toast.error('Type ARCHIVE to confirm'); return }
    setCleanupBusy(true)
    try {
      const { data, error } = await supabase.rpc('delete_test_transactions', {
        p_from: new Date(cleanupFrom).toISOString(),
        p_to: new Date(cleanupTo + 'T23:59:59').toISOString(),
        p_dry_run: false,
      })
      if (error) throw error
      toast.success(`Archived ${data.orders} orders, ${data.documents} documents, ${data.job_cards} job cards — stock restored`)
      setCleanupPreview(null)
      setCleanupFrom('')
      setCleanupTo('')
      setCleanupConfirmText('')
      window.dispatchEvent(new CustomEvent('tengapos:force-refresh'))
    } catch (err) {
      toast.error(err.message || 'Failed to delete')
    } finally {
      setCleanupBusy(false)
    }
  }

  const [fiscalForm, setFiscalForm] = useState({
    deviceID: '',
    activationKey: '',
    deviceSerialNo: '',
    deviceModelName: 'tengaPOS-v2',
    deviceModelVersionNo: '2.0.0',
    tin: '',
    vatNumber: '',
    branchName: '',
    branchAddress: '',
    branchContacts: '',
    isEnabled: false,
  })
  const [fiscalLoading, setFiscalLoading] = useState(false)
  const [fiscalSaving, setFiscalSaving] = useState(false)
  const [pingLoading, setPingLoading] = useState(false)

  // Load fiscal config from DB on mount (multi-tenant: each vendor has their own row)
  /* eslint-disable react-hooks/set-state-in-effect -- fetch-on-mount data load */
  useEffect(() => {
    if (!tenant?.id) return
    setFiscalLoading(true)
    supabase
      .from('tenant_fiscal_configs')
      .select('*')
      .eq('tenant_id', tenant.id)
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          const row = {
            deviceID: data.device_id || '',
            activationKey: data.activation_key || '',
            deviceSerialNo: data.device_serial_no || '',
            deviceModelName: data.device_model_name || 'tengaPOS-v2',
            deviceModelVersionNo: data.device_model_version_no || '2.0.0',
            tin: data.tin || '',
            vatNumber: data.vat_number || '',
            branchName: data.branch_name || '',
            branchAddress: data.branch_address || '',
            branchContacts: data.branch_contacts || '',
            isEnabled: data.is_enabled ?? false,
          }
          setFiscalForm(row)
          fiscal.loadFromDB(data)
        }
      })
      .finally(() => setFiscalLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fiscal store is a stable zustand reference; re-running on every fiscal state change would loop
  }, [tenant?.id])
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleFiscalSave = async () => {
    if (!tenant?.id) return
    setFiscalSaving(true)
    try {
      const upsertData = {
        tenant_id:              tenant.id,
        device_id:              fiscalForm.deviceID.trim(),
        activation_key:         fiscalForm.activationKey.trim(),
        device_serial_no:       fiscalForm.deviceSerialNo.trim(),
        device_model_name:      fiscalForm.deviceModelName.trim(),
        device_model_version_no: fiscalForm.deviceModelVersionNo.trim(),
        tin:                    fiscalForm.tin.trim(),
        vat_number:             fiscalForm.vatNumber.trim(),
        branch_name:            fiscalForm.branchName.trim(),
        branch_address:         fiscalForm.branchAddress.trim(),
        branch_contacts:        fiscalForm.branchContacts.trim(),
        is_enabled:             fiscalForm.isEnabled,
        updated_at:             new Date().toISOString(),
      }
      const { error } = await supabase
        .from('tenant_fiscal_configs')
        .upsert(upsertData, { onConflict: 'tenant_id' })
      if (error) throw error
      // Sync runtime store
      fiscal.setConfig({
        deviceID:             fiscalForm.deviceID,
        activationKey:        fiscalForm.activationKey,
        deviceSerialNo:       fiscalForm.deviceSerialNo,
        deviceModelName:      fiscalForm.deviceModelName,
        deviceModelVersionNo: fiscalForm.deviceModelVersionNo,
        tin:                  fiscalForm.tin,
        vatNumber:            fiscalForm.vatNumber,
        branchName:           fiscalForm.branchName,
        branchAddress:        fiscalForm.branchAddress,
        branchContacts:       fiscalForm.branchContacts,
        isEnabled:            fiscalForm.isEnabled,
      })
      toast.success('ZIMRA settings saved')
    } catch (err) {
      toast.error(err.message || 'Failed to save ZIMRA settings')
    } finally {
      setFiscalSaving(false)
    }
  }

  const isSupabaseConfigured = !!(
    import.meta.env.VITE_SUPABASE_URL &&
    import.meta.env.VITE_SUPABASE_URL !== 'https://placeholder.supabase.co'
  )

  const handlePingDevice = async () => {
    if (!fiscalForm.isEnabled) {
      toast.error('Enable fiscalisation first')
      return
    }
    if (!fiscalForm.deviceID) {
      toast.error('Enter and save a Device ID first')
      return
    }
    if (!isSupabaseConfigured) {
      toast.error('Service not available, contact support')
      return
    }
    setPingLoading(true)
    try {
      await pingDevice({ tenantId: tenant?.id, deviceID: fiscalForm.deviceID })
      toast.success('Device reachable, connection OK')
    } catch (err) {
      const msg = err?.message || ''
      if (msg.includes('not found') || msg.includes('404')) {
        toast.error('ZIMRA service unavailable, contact support')
      } else {
        toast.error('ZIMRA device unreachable, check device ID and ZIMRA FDMS status')
      }
    } finally {
      setPingLoading(false)
    }
  }

  return (
    <div className="p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Settings</h1>
        <p className="text-sm text-slate-500">Manage your store configuration</p>
      </div>

      {/* Mobile: horizontal scrolling tab strip */}
      <div className="mb-4 -mx-6 flex overflow-x-auto px-6 pb-2 md:hidden">
        <div className="flex gap-1.5">
          {visibleSections.map((section) => (
            <button
              key={section.id}
              onClick={() => setActiveSection(section.id)}
              className={`flex flex-shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
                activeSection === section.id
                  ? 'bg-brand-600 text-white'
                  : 'border border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800'
              }`}
            >
              <section.icon className="h-3.5 w-3.5 flex-shrink-0" />
              {section.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex gap-6">
        {/* Sidebar, desktop only */}
        <div className="hidden w-56 flex-shrink-0 md:block">
          <div className="space-y-1">
            {visibleSections.map((section) => (
              <button
                key={section.id}
                onClick={() => setActiveSection(section.id)}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors ${
                  activeSection === section.id
                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-400'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                }`}
              >
                <section.icon className="h-4 w-4" />
                {section.label}
              </button>
            ))}
          </div>
        </div>

        {/* Content */}
        <div className="flex-1">
          <motion.div
            key={activeSection}
            initial={{ opacity: 0, x: 10 }}
            animate={{ opacity: 1, x: 0 }}
            className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            {activeSection === 'general' && (
              <div className="space-y-6">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">General Settings</h3>

                {isShopManager && findPendingChange('general') && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700/60 dark:bg-amber-900/20 dark:text-amber-300">
                    Awaiting the owner's approval, reverts automatically in {hoursLeft(findPendingChange('general').expires_at)}h if not approved.
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Business Name</label>
                  <input
                    type="text"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Currency</label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c.code} value={c.code}>{c.label}</option>
                    ))}
                  </select>
                </div>

                {/* VAT, free, but platform-gated: the Vendor must request it
                    and have it verified/approved before it can be turned on.
                    Once unlocked, it's a normal free switch, Vendor-only,
                    Shop Managers see it greyed out, never editable. */}
                {!vatUnlocked ? (
                  !isShopManager && (
                    <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-5 dark:border-amber-700/50 dark:bg-amber-900/20">
                      <h4 className="font-bold text-amber-900 dark:text-amber-200">Enable VAT</h4>
                      {pendingVatRequest ? (
                        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
                          Your request is <b>awaiting verification</b> by our team.
                        </p>
                      ) : (
                        <>
                          <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
                            Free, we just verify your VAT registration first.
                          </p>
                          <div className="mt-3 space-y-2">
                            <input
                              type="text"
                              value={vatNumberInput}
                              onChange={(e) => setVatNumberInput(e.target.value)}
                              placeholder="Your VAT registration number"
                              className="w-full rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm dark:border-amber-800/40 dark:bg-slate-900 dark:text-white"
                            />
                            <textarea
                              value={vatRequestNotes}
                              onChange={(e) => setVatRequestNotes(e.target.value)}
                              placeholder="Anything else we should know? (optional)"
                              rows={2}
                              className="w-full rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm dark:border-amber-800/40 dark:bg-slate-900 dark:text-white"
                            />
                          </div>
                          <button
                            onClick={requestVat}
                            disabled={vatRequesting}
                            className="mt-3 w-full rounded-xl bg-amber-600 py-2.5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-60 sm:w-auto sm:px-6"
                          >
                            {vatRequesting ? 'Sending…' : 'Request VAT'}
                          </button>
                        </>
                      )}
                    </div>
                  )
                ) : (
                  <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">VAT (Value Added Tax)</span>
                        <p className="text-xs text-slate-500">Shelf prices already include VAT, nothing is added at checkout.</p>
                      </div>
                      <label className={`relative inline-flex items-center ${isShopManager ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}>
                        <input
                          type="checkbox"
                          checked={vatEnabled}
                          disabled={isShopManager}
                          onChange={(e) => !isShopManager && setVatEnabledLocal(e.target.checked)}
                          className="peer sr-only"
                        />
                        <div className="peer h-5 w-9 rounded-full bg-slate-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all peer-checked:bg-brand-600 peer-checked:after:translate-x-full dark:bg-slate-600" />
                      </label>
                    </div>
                    {/* Rate field stays visible but locked while VAT is off, or for Shop Managers always */}
                    <div className="mt-3">
                      <label className="mb-1 block text-xs font-medium text-slate-500">VAT Rate (%)</label>
                      <input
                        type="number"
                        step="0.1"
                        value={vatRate}
                        onChange={(e) => setVatRate(e.target.value)}
                        disabled={!vatEnabled || isShopManager}
                        className="w-32 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                    {!vatEnabled && (
                      <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
                        VAT is disabled.
                      </p>
                    )}
                  </div>
                )}

                {/* Salesperson capture at checkout -- Vendor-only, off by
                    default so it doesn't newly appear for tenants who never
                    asked for it. When on, POS.jsx shows "+ Add Salesperson"
                    (staff dropdown + manual entry); when off, that entire
                    section is not rendered at all -- see POS.jsx. */}
                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">Salesperson at Checkout</span>
                      <p className="text-xs text-slate-500">
                        Lets the person checking out select or enter a salesperson (from your staff list, or typed manually) on each sale.
                      </p>
                    </div>
                    <label className={`relative inline-flex items-center ${isShopManager ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}>
                      <input
                        type="checkbox"
                        checked={salespersonCaptureEnabled}
                        disabled={isShopManager}
                        onChange={(e) => !isShopManager && setSalespersonCaptureEnabled(e.target.checked)}
                        className="peer sr-only"
                      />
                      <div className="peer h-5 w-9 rounded-full bg-slate-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all peer-checked:bg-brand-600 peer-checked:after:translate-x-full dark:bg-slate-600" />
                    </label>
                  </div>
                  {isShopManager && (
                    <p className="mt-2 text-xs text-slate-400">Owner-only setting.</p>
                  )}
                </div>

                {posMode === 'pharmacy' && (
                  <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">Health263 Facility ID</span>
                    <p className="mb-2 text-xs text-slate-500">Optional, reserved for a future health263.system integration. Nothing reads this yet.</p>
                    <input
                      type="text"
                      value={health263FacilityId}
                      disabled={isShopManager}
                      onChange={(e) => !isShopManager && setHealth263FacilityId(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>
                )}

                <Button onClick={handleSaveGeneral} disabled={generalSaving}>
                  {generalSaving ? 'Saving…' : 'Save Changes'}
                </Button>
              </div>
            )}

            {activeSection === 'appearance' && (
              <div className="space-y-6">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Appearance</h3>
                <div>
                  <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">Theme Mode</label>
                  <ThemeToggle />
                </div>
                <div>
                  <label className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">POS Mode</label>
                  {enabledModes.length > 1 ? (
                    <div className="flex gap-3">
                      {[
                        { key: 'retail', label: 'Retail (Blue)', barClass: 'bg-brand-500', activeClass: 'border-brand-500 bg-brand-50 dark:bg-brand-950' },
                        { key: 'restaurant', label: 'Restaurant (Green)', barClass: 'bg-restaurant-500', activeClass: 'border-restaurant-500 bg-restaurant-50 dark:bg-restaurant-950' },
                        { key: 'workshop', label: 'Workshop (Red/Amber)', barClass: 'bg-gradient-to-r from-red-600 to-amber-500', activeClass: 'border-red-500 bg-red-50 dark:bg-red-950/40' },
                        { key: 'hardware', label: 'Hardware (Orange)', barClass: 'bg-orange-500', activeClass: 'border-orange-500 bg-orange-50 dark:bg-orange-950/40' },
                        { key: 'manufacturing', label: 'Manufacturing (Indigo)', barClass: 'bg-indigo-500', activeClass: 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40' },
                        { key: 'pharmacy', label: 'Pharmacy (Teal)', barClass: 'bg-teal-500', activeClass: 'border-teal-500 bg-teal-50 dark:bg-teal-950/40' },
                        { key: 'bar', label: 'Bar / Liquor Store (Violet)', barClass: 'bg-violet-500', activeClass: 'border-violet-500 bg-violet-50 dark:bg-violet-950/40' },
                      ].filter((m) => enabledModes.includes(m.key)).map((m) => (
                        <button
                          key={m.key}
                          onClick={() => setPosMode(m.key)}
                          className={`flex-1 rounded-xl border-2 p-4 text-center ${
                            posMode === m.key ? m.activeClass : 'border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          <div className={`mb-2 h-3 w-full rounded ${m.barClass}`} />
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">{m.label}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-slate-500">
                      Your account is set to {posMode === 'restaurant' ? 'Restaurant' : posMode === 'workshop' ? 'Workshop' : posMode === 'hardware' ? 'Hardware' : posMode === 'manufacturing' ? 'Manufacturing' : posMode === 'pharmacy' ? 'Pharmacy' : posMode === 'bar' ? 'Bar / Liquor Store' : posMode === 'wholesale' ? 'Wholesale / Distribution' : 'Retail'} mode. Contact us if you need a different or additional mode enabled.
                    </p>
                  )}
                </div>
              </div>
            )}

            {activeSection === 'payments' && (
              <div className="space-y-6">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Payment Methods</h3>
                <p className="text-sm text-slate-500">Providers your store accepts payments through.</p>

                <div className="grid grid-cols-2 gap-3">
                  {PAYMENT_PROVIDERS.map((p) => (
                    <div
                      key={p.id}
                      className={`rounded-xl border p-3.5 ${
                        p.status === 'coming_soon'
                          ? 'border-slate-100 bg-slate-50 opacity-70 dark:border-slate-800 dark:bg-slate-800/50'
                          : 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-bold text-slate-900 dark:text-white">{p.name}</span>
                        {p.status === 'coming_soon' && (
                          <span className="flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                            <Clock className="h-2.5 w-2.5" /> Coming Soon
                          </span>
                        )}
                        {p.status === 'via_paynow' && (
                          <span className="rounded-full bg-[#f7941d]/15 px-2 py-0.5 text-[10px] font-bold text-[#f7941d]">Via Paynow</span>
                        )}
                        {p.status === 'available' && (
                          <span className="rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-bold text-green-700 dark:bg-green-900/40 dark:text-green-400">Available</span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-500">{p.desc}</p>
                    </div>
                  ))}
                </div>

                {/* Stripe Integration */}
                <div className="rounded-2xl border border-indigo-500/30 bg-indigo-500/5 p-5 dark:border-indigo-500/20 dark:bg-indigo-500/10">
                  <div className="mb-4 flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white font-extrabold text-sm">S</div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white">Stripe Integration</h4>
                        {stripeConfigured && (
                          <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-700 dark:bg-green-900/40 dark:text-green-400">
                            Configured
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        Accept card payments worldwide via Stripe hosted checkout. Your keys are stored securely and never exposed to the client.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Publishable Key</label>
                      <input
                        type="text"
                        value={stripePubKey}
                        onChange={(e) => setStripePubKey(e.target.value)}
                        placeholder="pk_live_..."
                        className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Secret Key</label>
                      <div className="relative">
                        <input
                          type={showStripeKey ? 'text' : 'password'}
                          value={stripeSecretKey}
                          onChange={(e) => setStripeSecretKey(e.target.value)}
                          placeholder="sk_live_..."
                          className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 pr-10 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() => setShowStripeKey(!showStripeKey)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          {showStripeKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-500">
                      Get your keys from{' '}
                      <span className="font-semibold text-indigo-600 dark:text-indigo-400">dashboard.stripe.com</span>
                      {' → Developers → API keys.'}
                    </p>
                    <Button onClick={handleSaveStripe} disabled={stripeSaving}>
                      {stripeSaving ? 'Saving…' : 'Save Stripe Settings'}
                    </Button>
                  </div>
                </div>

                {/* Paynow Integration */}
                <div className="rounded-2xl border border-[#f7941d]/30 bg-[#f7941d]/5 p-5 dark:border-[#f7941d]/20 dark:bg-[#f7941d]/10">
                  <div className="mb-4 flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#f7941d] text-white font-extrabold text-sm">PN</div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white">Paynow Integration</h4>
                        {paynowConfigured && (
                          <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-700 dark:bg-green-900/40 dark:text-green-400">
                            Configured
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        Accept EcoCash, OneMoney, InnBucks and Omari via Paynow hosted checkout. Each vendor uses their own Paynow account, TengaPOS never touches payment data.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Integration ID
                      </label>
                      <input
                        type="text"
                        value={paynowId}
                        onChange={(e) => setPaynowId(e.target.value)}
                        placeholder="e.g. 12345"
                        className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Integration Key
                      </label>
                      <div className="relative">
                        <input
                          type={showPaynowKey ? 'text' : 'password'}
                          value={paynowKey}
                          onChange={(e) => setPaynowKey(e.target.value)}
                          placeholder="Your Paynow integration key"
                          className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 pr-10 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPaynowKey(!showPaynowKey)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          {showPaynowKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <p className="text-xs text-slate-500">
                      Get your credentials from{' '}
                      <span className="font-semibold text-[#f7941d]">paynow.co.zw</span>
                      {' → Merchant → Integration Settings.'}
                      {' '}Keys are stored securely and never exposed to the client.
                    </p>

                    <Button
                      onClick={handleSavePaynow}
                      disabled={paynowSaving}
                      className="!bg-[#f7941d] hover:!bg-[#e0851a]"
                    >
                      {paynowSaving ? 'Saving…' : 'Save Paynow Settings'}
                    </Button>
                  </div>
                </div>

                {/* ZeePay Integration */}
                <div className="rounded-2xl border border-[#4f46e5]/30 bg-[#4f46e5]/5 p-5 dark:border-[#4f46e5]/20 dark:bg-[#4f46e5]/10">
                  <div className="mb-4 flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#4f46e5] text-white font-extrabold text-sm">ZP</div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white">ZeePay Integration</h4>
                        {zeepayConfigured && (
                          <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-700 dark:bg-green-900/40 dark:text-green-400">
                            Configured
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        Accept EcoCash PIN push, InnBucks, Omari and cards via ZeePay hosted checkout. Each vendor uses their own ZeePay account.
                      </p>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        API Key
                      </label>
                      <div className="relative">
                        <input
                          type={showZeepayKey ? 'text' : 'password'}
                          value={zeepayKey}
                          onChange={(e) => setZeepayKey(e.target.value)}
                          placeholder="zp_test_... or zp_live_..."
                          className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 pr-10 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() => setShowZeepayKey(!showZeepayKey)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          {showZeepayKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Webhook Secret <span className="font-normal text-slate-400">(recommended)</span>
                      </label>
                      <input
                        type="password"
                        value={zeepayWebhook}
                        onChange={(e) => setZeepayWebhook(e.target.value)}
                        placeholder="From your ZeePay webhook registration"
                        className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    </div>

                    <p className="text-xs text-slate-500">
                      Get your API key from your ZeePay dashboard, then register this webhook URL there:
                      <br />
                      <code className="mt-1 block break-all rounded bg-slate-100 px-2 py-1 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {import.meta.env.VITE_SUPABASE_URL}/functions/v1/zeepay-webhook
                      </code>
                      Use <b>zp_test_</b> keys while testing — no real money moves. Keys are stored securely and never exposed to the client.
                    </p>

                    <Button
                      onClick={handleSaveZeePay}
                      disabled={zeepaySaving}
                      className="!bg-[#4f46e5] hover:!bg-[#4338ca]"
                    >
                      {zeepaySaving ? 'Saving…' : 'Save ZeePay Settings'}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {activeSection === 'fiscalisation' && (
              <div className="space-y-6">
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white">ZIMRA Fiscalisation</h3>
                    <p className="text-sm text-slate-500">
                      Optional add-on, issue ZIMRA-compliant receipts and file fiscal day returns.
                      From ${fiscalPricing.monthly?.price ?? 20}/month.
                    </p>
                  </div>
                  {fiscal.isRegistered && (
                    <span className="flex items-center gap-1.5 rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-700 dark:bg-green-950 dark:text-green-400">
                      <CheckCircle className="h-3.5 w-3.5" />
                      Registered
                    </span>
                  )}
                </div>

                {/* Add-on subscription gate */}
                {!fiscalUnlocked && (
                  <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-5 dark:border-amber-700/50 dark:bg-amber-900/20">
                    <h4 className="font-bold text-amber-900 dark:text-amber-200">Activate ZIMRA Fiscalisation</h4>
                    {pendingFiscalRequest ? (
                      <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
                        Your cash payment request is <b>awaiting confirmation</b> by our team.
                        Fiscalisation unlocks as soon as it's approved.
                      </p>
                    ) : (
                      <>
                        <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
                          Choose a period, pay online or by cash, and the module unlocks automatically.
                        </p>
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {Object.entries(fiscalPricing).map(([key, p]) => (
                            <button
                              key={key}
                              onClick={() => setFiscalPeriod(key)}
                              className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                                fiscalPeriod === key
                                  ? 'border-amber-600 bg-white dark:bg-slate-900'
                                  : 'border-amber-200 bg-white/60 hover:border-amber-400 dark:border-amber-800/40 dark:bg-white/5'
                              }`}
                            >
                              <p className="text-lg font-extrabold text-slate-900 dark:text-white">${p.price}</p>
                              <p className="text-xs text-slate-500">{p.label}</p>
                            </button>
                          ))}
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {[
                            { key: 'paynow', label: 'Paynow · EcoCash' },
                            { key: 'stripe', label: 'Card · Stripe' },
                            { key: 'cash', label: 'Cash (approved by our team)' },
                          ].map((m) => (
                            <button
                              key={m.key}
                              onClick={() => setFiscalPayMethod(m.key)}
                              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                                fiscalPayMethod === m.key
                                  ? 'bg-amber-600 text-white'
                                  : 'bg-white text-slate-600 hover:bg-amber-100 dark:bg-white/10 dark:text-slate-300'
                              }`}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                        <button
                          onClick={requestFiscalisation}
                          disabled={fiscalRequesting}
                          className="mt-4 w-full rounded-xl bg-amber-600 py-2.5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-60 sm:w-auto sm:px-6"
                        >
                          {fiscalRequesting
                            ? 'Processing…'
                            : fiscalPayMethod === 'cash'
                              ? `Request Fiscalisation $${fiscalPricing[fiscalPeriod]?.price} cash`
                              : `Request Fiscalisation, pay $${fiscalPricing[fiscalPeriod]?.price} now`}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {fiscalUnlocked && tenant?.fiscal_expires_at && (
                  <div className="flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800/50 dark:bg-green-900/20 dark:text-green-300">
                    <CheckCircle className="h-4 w-4 flex-shrink-0" />
                    Fiscalisation add-on active until {new Date(tenant.fiscal_expires_at).toLocaleDateString('en-GB')}
                  </div>
                )}

                {/* Enable toggle */}
                <div className="flex items-center justify-between rounded-xl bg-slate-50 p-4 dark:bg-slate-800">
                  <div>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">Enable Fiscalisation</span>
                    <p className="text-xs text-slate-500">
                      {!fiscalUnlocked
                        ? 'Request this add-on above before you can turn it on'
                        : fiscalForm.isEnabled
                        ? 'Receipts will be submitted to ZIMRA FDMS on each sale'
                        : 'Disabled, the fields below are locked until you enable it'}
                    </p>
                  </div>
                  <label className={`relative inline-flex items-center ${fiscalUnlocked ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`}>
                    <input
                      type="checkbox"
                      checked={fiscalForm.isEnabled}
                      disabled={!fiscalUnlocked}
                      onChange={(e) => {
                        if (!fiscalUnlocked) return
                        setFiscalForm(f => ({ ...f, isEnabled: e.target.checked }))
                      }}
                      className="peer sr-only"
                    />
                    <div className="peer h-5 w-9 rounded-full bg-slate-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all peer-checked:bg-brand-600 peer-checked:after:translate-x-full dark:bg-slate-600" />
                  </label>
                </div>

                {/* Fiscal day status */}
                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">Fiscal Day Status</span>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      fiscal.fiscalDayStatus === 'FiscalDayOpened'
                        ? 'bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-400'
                        : fiscal.fiscalDayStatus === 'FiscalDayClosed'
                        ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400'
                    }`}>
                      {fiscal.fiscalDayStatus}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500">Day No: {fiscal.fiscalDayNo} &nbsp;|&nbsp; Last Receipt No: {fiscal.lastReceiptGlobalNo}</div>
                  {fiscal.certificateValidTill && (
                    <div className="mt-1 text-xs text-slate-500">
                      Certificate valid till: {new Date(fiscal.certificateValidTill).toLocaleDateString('en-GB')}
                    </div>
                  )}
                </div>

                <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
                  <h4 className="mb-4 text-sm font-bold uppercase text-slate-500 tracking-wide">Device Credentials</h4>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">Device ID</label>
                      <input
                        type="text"
                        value={fiscalForm.deviceID}
                        onChange={(e) => setFiscalForm(f => ({ ...f, deviceID: e.target.value }))}
                        placeholder="e.g. 1234567890"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">Activation Key</label>
                      <input
                        type="password"
                        autoComplete="off"
                        value={fiscalForm.activationKey}
                        onChange={(e) => setFiscalForm(f => ({ ...f, activationKey: e.target.value }))}
                        placeholder="Device activation key"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">Device Serial No</label>
                      <input
                        type="text"
                        value={fiscalForm.deviceSerialNo}
                        onChange={(e) => setFiscalForm(f => ({ ...f, deviceSerialNo: e.target.value }))}
                        placeholder="e.g. SN-ABC123"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">Device Model Name</label>
                      <input
                        type="text"
                        value={fiscalForm.deviceModelName}
                        onChange={(e) => setFiscalForm(f => ({ ...f, deviceModelName: e.target.value }))}
                        placeholder="e.g. tengaPOS-v2"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">Device Model Version</label>
                      <input
                        type="text"
                        value={fiscalForm.deviceModelVersionNo}
                        onChange={(e) => setFiscalForm(f => ({ ...f, deviceModelVersionNo: e.target.value }))}
                        placeholder="e.g. 2.0.0"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                  </div>
                </div>

                <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
                  <h4 className="mb-4 text-sm font-bold uppercase text-slate-500 tracking-wide">Taxpayer Information</h4>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">TIN (Tax ID Number)</label>
                      <input
                        type="text"
                        value={fiscalForm.tin}
                        onChange={(e) => setFiscalForm(f => ({ ...f, tin: e.target.value }))}
                        placeholder="10-digit TIN"
                        maxLength={10}
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">VAT Registration No</label>
                      <input
                        type="text"
                        value={fiscalForm.vatNumber}
                        onChange={(e) => setFiscalForm(f => ({ ...f, vatNumber: e.target.value }))}
                        placeholder="VAT number"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                  </div>
                </div>

                <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
                  <h4 className="mb-4 text-sm font-bold uppercase text-slate-500 tracking-wide">Branch / Trading Address</h4>
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">Branch Name</label>
                      <input
                        type="text"
                        value={fiscalForm.branchName}
                        onChange={(e) => setFiscalForm(f => ({ ...f, branchName: e.target.value }))}
                        placeholder="e.g. Main Branch"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">Branch Address</label>
                      <input
                        type="text"
                        value={fiscalForm.branchAddress}
                        onChange={(e) => setFiscalForm(f => ({ ...f, branchAddress: e.target.value }))}
                        placeholder="e.g. 123 Samora Machel Ave, Harare"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">Branch Contacts</label>
                      <input
                        type="text"
                        value={fiscalForm.branchContacts}
                        onChange={(e) => setFiscalForm(f => ({ ...f, branchContacts: e.target.value }))}
                        placeholder="e.g. +263 77 123 4567"
                        disabled={!fiscalForm.isEnabled}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                      />
                    </div>
                  </div>
                </div>

                {fiscalLoading && (
                  <div className="flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm text-slate-500 dark:bg-slate-800">
                    <Loader className="h-4 w-4 animate-spin" /> Loading your ZIMRA configuration…
                  </div>
                )}

                <div className="flex gap-3 border-t border-slate-200 pt-4 dark:border-slate-700">
                  <Button onClick={handleFiscalSave} disabled={fiscalSaving}>
                    {fiscalSaving ? 'Saving…' : 'Save Configuration'}
                  </Button>
                  <button
                    onClick={handlePingDevice}
                    disabled={pingLoading || !fiscalForm.isEnabled}
                    title="Test ZIMRA device connection"
                    className="flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    {pingLoading ? (
                      <Loader className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle className="h-4 w-4" />
                    )}
                    Test Connection
                  </button>
                </div>
              </div>
            )}

            {activeSection === 'accounting_erp' && (
              <div className="space-y-6">
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white">Accounting & ERP</h3>
                    <p className="text-sm text-slate-500">
                      Optional add-on, HR & Payroll and Invoicing, in one bundle. ${ERP_PRICING.monthly.price}/month.
                    </p>
                  </div>
                  {erpUnlocked && (
                    <span className="flex items-center gap-1.5 rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-700 dark:bg-green-950 dark:text-green-400">
                      <CheckCircle className="h-3.5 w-3.5" />
                      Active
                    </span>
                  )}
                </div>

                {!erpUnlocked && (
                  <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-5 dark:border-amber-700/50 dark:bg-amber-900/20">
                    <h4 className="font-bold text-amber-900 dark:text-amber-200">Activate Accounting & ERP</h4>
                    {pendingErpRequest ? (
                      <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
                        Your cash payment request is <b>awaiting confirmation</b> by our team.
                        Accounting & ERP unlocks as soon as it's approved.
                      </p>
                    ) : (
                      <>
                        <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
                          Choose a period, pay online or by cash, and it unlocks automatically.
                        </p>
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {Object.entries(ERP_PRICING).map(([key, p]) => (
                            <button
                              key={key}
                              onClick={() => setErpPeriod(key)}
                              className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                                erpPeriod === key
                                  ? 'border-amber-600 bg-white dark:bg-slate-900'
                                  : 'border-amber-200 bg-white/60 hover:border-amber-400 dark:border-amber-800/40 dark:bg-white/5'
                              }`}
                            >
                              <p className="text-lg font-extrabold text-slate-900 dark:text-white">${p.price}</p>
                              <p className="text-xs text-slate-500">{p.label}</p>
                            </button>
                          ))}
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {[
                            { key: 'paynow', label: 'Paynow · EcoCash' },
                            { key: 'stripe', label: 'Card · Stripe' },
                            { key: 'cash', label: 'Cash (approved by our team)' },
                          ].map((m) => (
                            <button
                              key={m.key}
                              onClick={() => setErpPayMethod(m.key)}
                              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                                erpPayMethod === m.key
                                  ? 'bg-amber-600 text-white'
                                  : 'bg-white text-slate-600 hover:bg-amber-100 dark:bg-white/10 dark:text-slate-300'
                              }`}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                        <button
                          onClick={requestAccountingErp}
                          disabled={erpRequesting}
                          className="mt-4 w-full rounded-xl bg-amber-600 py-2.5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-60 sm:w-auto sm:px-6"
                        >
                          {erpRequesting
                            ? 'Processing…'
                            : erpPayMethod === 'cash'
                              ? `Request Accounting & ERP $${ERP_PRICING[erpPeriod]?.price} cash`
                              : `Request Accounting & ERP, pay $${ERP_PRICING[erpPeriod]?.price} now`}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {erpUnlocked && tenant?.accounting_erp_expires_at && (
                  <div className="flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800/50 dark:bg-green-900/20 dark:text-green-300">
                    <CheckCircle className="h-4 w-4 flex-shrink-0" />
                    Accounting & ERP add-on active until {new Date(tenant.accounting_erp_expires_at).toLocaleDateString('en-GB')}
                  </div>
                )}

                {erpUnlocked && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => window.location.assign('/app/hr')}>
                      Open HR & Payroll
                    </Button>
                    <Button variant="secondary" onClick={() => window.location.assign('/app/invoicing')}>
                      Open Invoicing
                    </Button>
                  </div>
                )}
              </div>
            )}

            {activeSection === 'billing' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">Billing</h3>
                  <p className="text-sm text-slate-500">Invoices from tengaPOS for your plan and add-ons</p>
                </div>

                {confirmingRef && (
                  <div className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800 dark:border-blue-800/50 dark:bg-blue-900/20 dark:text-blue-300">
                    <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin" />
                    Confirming your payment…
                  </div>
                )}

                {loadingInvoices ? (
                  <div className="flex items-center justify-center py-12 text-sm text-slate-400">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
                  </div>
                ) : platformInvoices.length === 0 ? (
                  <div className="rounded-2xl border-2 border-dashed border-slate-200 py-12 text-center text-sm text-slate-400 dark:border-slate-700">
                    No invoices yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {platformInvoices.map((inv) => {
                      const payable = ['sent', 'overdue'].includes(inv.status)
                      const busy = payingInvoiceId === inv.id
                      return (
                        <div key={inv.id} className="rounded-2xl border border-slate-200 p-4 dark:border-slate-700">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="font-semibold text-slate-900 dark:text-white">{inv.description}</p>
                              <p className="text-xs text-slate-500">
                                {formatCurrency(inv.amount, inv.currency)}
                                {inv.due_date && ` · due ${formatDate(inv.due_date)}`}
                              </p>
                            </div>
                            <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold capitalize ${
                              inv.status === 'paid' ? 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300'
                                : inv.status === 'overdue' ? 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300'
                                : inv.status === 'cancelled' ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-500'
                                : 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300'
                            }`}>{inv.status}</span>
                          </div>

                          {payable && (
                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              <Button size="sm" onClick={() => payPlatformInvoice(inv, 'paynow')} disabled={busy}>
                                {busy ? 'Redirecting…' : 'Pay with Paynow'}
                              </Button>
                              <Button size="sm" variant="secondary" onClick={() => payPlatformInvoice(inv, 'stripe')} disabled={busy}>
                                Pay with Card
                              </Button>
                              {claimNoteFor === inv.id ? (
                                <div className="flex flex-1 items-center gap-2">
                                  <input
                                    value={claimNote}
                                    onChange={(e) => setClaimNote(e.target.value)}
                                    placeholder="e.g. EcoCash ref, bank transfer date…"
                                    className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                                  />
                                  <Button size="sm" variant="secondary" onClick={() => submitCashClaim(inv)} disabled={busy}>Submit</Button>
                                  <button onClick={() => { setClaimNoteFor(null); setClaimNote('') }} className="text-slate-400 hover:text-slate-600"><X className="h-4 w-4" /></button>
                                </div>
                              ) : (
                                <button onClick={() => setClaimNoteFor(inv.id)} className="text-xs font-semibold text-slate-500 hover:underline">
                                  I've paid via cash/transfer
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {activeSection === 'ai_insights_addon' && (
              <div className="space-y-6">
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white">AI Insights</h3>
                    <p className="text-sm text-slate-500">
                      Optional add-on, AI-powered sales, pricing, and stock recommendations. ${AI_PRICING.monthly.price}/month.
                    </p>
                  </div>
                  {aiUnlocked && (
                    <span className="flex items-center gap-1.5 rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-700 dark:bg-green-950 dark:text-green-400">
                      <CheckCircle className="h-3.5 w-3.5" />
                      Active
                    </span>
                  )}
                </div>

                {!aiUnlocked && (
                  <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-5 dark:border-amber-700/50 dark:bg-amber-900/20">
                    <h4 className="font-bold text-amber-900 dark:text-amber-200">Activate AI Insights</h4>
                    {pendingAiRequest ? (
                      <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
                        Your cash payment request is <b>awaiting confirmation</b> by our team.
                        AI Insights unlocks as soon as it's approved.
                      </p>
                    ) : (
                      <>
                        <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">
                          Choose a period, pay online or by cash, and it unlocks automatically.
                        </p>
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {Object.entries(AI_PRICING).map(([key, p]) => (
                            <button
                              key={key}
                              onClick={() => setAiPeriod(key)}
                              className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                                aiPeriod === key
                                  ? 'border-amber-600 bg-white dark:bg-slate-900'
                                  : 'border-amber-200 bg-white/60 hover:border-amber-400 dark:border-amber-800/40 dark:bg-white/5'
                              }`}
                            >
                              <p className="text-lg font-extrabold text-slate-900 dark:text-white">${p.price}</p>
                              <p className="text-xs text-slate-500">{p.label}</p>
                            </button>
                          ))}
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {[
                            { key: 'paynow', label: 'Paynow · EcoCash' },
                            { key: 'stripe', label: 'Card · Stripe' },
                            { key: 'cash', label: 'Cash (approved by our team)' },
                          ].map((m) => (
                            <button
                              key={m.key}
                              onClick={() => setAiPayMethod(m.key)}
                              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                                aiPayMethod === m.key
                                  ? 'bg-amber-600 text-white'
                                  : 'bg-white text-slate-600 hover:bg-amber-100 dark:bg-white/10 dark:text-slate-300'
                              }`}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                        <button
                          onClick={requestAiInsights}
                          disabled={aiRequesting}
                          className="mt-4 w-full rounded-xl bg-amber-600 py-2.5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-60 sm:w-auto sm:px-6"
                        >
                          {aiRequesting
                            ? 'Processing…'
                            : aiPayMethod === 'cash'
                              ? `Request AI Insights $${AI_PRICING[aiPeriod]?.price} cash`
                              : `Request AI Insights, pay $${AI_PRICING[aiPeriod]?.price} now`}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {aiUnlocked && tenant?.ai_insights_expires_at && (
                  <div className="flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800/50 dark:bg-green-900/20 dark:text-green-300">
                    <CheckCircle className="h-4 w-4 flex-shrink-0" />
                    AI Insights add-on active until {new Date(tenant.ai_insights_expires_at).toLocaleDateString('en-GB')}
                  </div>
                )}

                {aiUnlocked && (
                  <Button variant="secondary" onClick={() => window.location.assign('/app/insights')}>
                    Open AI Insights
                  </Button>
                )}
              </div>
            )}

            {activeSection === 'whatsapp_receipts_addon' && (
              <div className="space-y-6">
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white">WhatsApp Receipts</h3>
                    <p className="text-sm text-slate-500">
                      Push a PDF receipt straight to a customer's WhatsApp from the receipt screen —
                      fiscalised receipts carry the ZIMRA QR and verification codes too.
                    </p>
                  </div>
                  {whatsappUnlocked && (
                    <span className="flex items-center gap-1.5 rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-700 dark:bg-green-950 dark:text-green-400">
                      <CheckCircle className="h-3.5 w-3.5" />
                      Active{waUsage?.tier ? ` · ${waPricing.tiers[waUsage.tier]?.label || waUsage.tier}` : ''}
                    </span>
                  )}
                </div>

                {whatsappUnlocked && waUsage && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">This month</span>
                      <span className="text-slate-500">{waUsage.used} / {waUsage.quota} receipts</span>
                    </div>
                    <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
                      <div
                        className={`h-full rounded-full transition-all ${waUsage.used / waUsage.quota >= 0.9 ? 'bg-amber-500' : 'bg-green-500'}`}
                        style={{ width: `${Math.min(100, (waUsage.used / Math.max(1, waUsage.quota)) * 100)}%` }}
                      />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-slate-500">
                      <span>Top-up credits: <strong className="text-slate-800 dark:text-white">{waUsage.credits}</strong></span>
                      {tenant?.whatsapp_receipts_expires_at && (
                        <span>Plan active until {new Date(tenant.whatsapp_receipts_expires_at).toLocaleDateString('en-GB')}</span>
                      )}
                    </div>
                  </div>
                )}

                <div className="rounded-2xl border-2 border-green-300 bg-green-50 p-5 dark:border-green-700/50 dark:bg-green-900/20">
                  <h4 className="font-bold text-green-900 dark:text-green-200">
                    {whatsappUnlocked ? 'Change plan' : 'Activate WhatsApp Receipts'}
                  </h4>
                  <p className="mt-1 text-sm text-green-800 dark:text-green-300">
                    Every plan includes a monthly receipt quota. Pick a tier, choose billing period, pay online.
                  </p>
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {Object.entries(waPricing.tiers).map(([key, t]) => (
                      <button
                        key={key}
                        onClick={() => setWaTier(key)}
                        className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                          waTier === key
                            ? 'border-green-600 bg-white dark:bg-slate-900'
                            : 'border-green-200 bg-white/60 hover:border-green-400 dark:border-green-800/40 dark:bg-white/5'
                        }`}
                      >
                        <p className="text-sm font-bold text-slate-900 dark:text-white">{t.label}</p>
                        <p className="text-lg font-extrabold text-slate-900 dark:text-white">
                          ${whatsappPeriod === 'yearly' ? t.yearly : t.monthly}
                          <span className="text-xs font-medium text-slate-500">/{whatsappPeriod === 'yearly' ? 'yr' : 'mo'}</span>
                        </p>
                        <p className="text-xs text-slate-500">{t.quota.toLocaleString()} receipts/mo</p>
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {[{ key: 'monthly', label: 'Monthly' }, { key: 'yearly', label: 'Yearly · 2 months free' }].map((m) => (
                      <button
                        key={m.key}
                        onClick={() => setWhatsappPeriod(m.key)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                          whatsappPeriod === m.key
                            ? 'bg-green-600 text-white'
                            : 'bg-white text-slate-600 hover:bg-green-100 dark:bg-white/10 dark:text-slate-300'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {[
                      { key: 'paynow', label: 'Paynow · EcoCash' },
                      { key: 'stripe', label: 'Card · Stripe' },
                    ].map((m) => (
                      <button
                        key={m.key}
                        onClick={() => setWhatsappPayMethod(m.key)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                          whatsappPayMethod === m.key
                            ? 'bg-green-600 text-white'
                            : 'bg-white text-slate-600 hover:bg-green-100 dark:bg-white/10 dark:text-slate-300'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={requestWhatsappReceipts}
                    disabled={whatsappRequesting}
                    className="mt-4 w-full rounded-xl bg-green-600 py-2.5 text-sm font-bold text-white hover:bg-green-700 disabled:opacity-60 sm:w-auto sm:px-6"
                  >
                    {whatsappRequesting
                      ? 'Processing…'
                      : `${whatsappUnlocked ? 'Switch to' : 'Subscribe —'} ${waPricing.tiers[waTier]?.label} · $${whatsappPeriod === 'yearly' ? waPricing.tiers[waTier]?.yearly : waPricing.tiers[waTier]?.monthly}`}
                  </button>
                </div>

                {whatsappUnlocked && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-white/5">
                    <h4 className="font-bold text-slate-900 dark:text-white">Top-up credits</h4>
                    <p className="mt-1 text-sm text-slate-500">
                      Ran past your monthly quota? Top-up packs never expire and kick in automatically —
                      no plan change needed.
                    </p>
                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {Object.entries(waPricing.topups).map(([key, p]) => (
                        <button
                          key={key}
                          onClick={() => requestWhatsappTopup(key)}
                          disabled={whatsappRequesting}
                          className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-left transition-colors hover:border-green-400 disabled:opacity-60 dark:border-white/10 dark:bg-white/5"
                        >
                          <p className="text-lg font-extrabold text-slate-900 dark:text-white">${p.price}</p>
                          <p className="text-xs text-slate-500">+{p.credits.toLocaleString()} receipts</p>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {whatsappUnlocked && (
                  <p className="text-sm text-slate-500">
                    Look for "Send via WhatsApp" on the receipt screen after any completed sale.
                  </p>
                )}
              </div>
            )}

            {activeSection === 'cloud_access' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">Cloud Access</h3>
                  <p className="text-sm text-slate-500">
                    Head Office portal for your branches, monitor sales, stock and staff activity across every
                    site, push configs and inventory, manage branches and tasks. ${CLOUD_ACCESS_MONTHLY}/month per
                    branch. Your desktop apps keep working offline whether this is active or not.
                  </p>
                </div>

                {branches.length > 0 && (
                  <div className="space-y-2">
                    {branches.map((b) => {
                      const active = cloudAccessActive(b)
                      const until = cloudAccessUntil(b)
                      return (
                        <div key={b.id} className="flex items-center justify-between rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-700">
                          <div>
                            <p className="text-sm font-semibold text-slate-900 dark:text-white">{b.name}</p>
                            <p className="text-xs text-slate-500">
                              {active ? `Cloud Access until ${until.toLocaleDateString('en-GB')}` : 'No Cloud Access'}
                            </p>
                          </div>
                          <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                            active ? 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-500'
                          }`}>
                            {active ? 'Active' : 'Off'}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className="rounded-2xl border-2 border-sky-300 bg-sky-50 p-5 dark:border-sky-700/50 dark:bg-sky-900/20">
                  <h4 className="font-bold text-sky-900 dark:text-sky-200">Enable or renew Cloud Access</h4>
                  <p className="mt-1 text-sm text-sky-800 dark:text-sky-300">
                    Pick a branch and a period. Paying extends any time the branch already has.
                  </p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-sky-800 dark:text-sky-300">Branch</label>
                      <select
                        value={cloudBranchId}
                        onChange={(e) => setCloudBranchId(e.target.value)}
                        className="w-full rounded-xl border border-sky-200 bg-white px-3 py-2 text-sm dark:border-sky-800/50 dark:bg-slate-900 dark:text-white"
                      >
                        <option value="">Choose a branch…</option>
                        {branches.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}{cloudAccessActive(b) ? ` (active until ${cloudAccessUntil(b).toLocaleDateString('en-GB')})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-sky-800 dark:text-sky-300">Months</label>
                      <select
                        value={cloudMonths}
                        onChange={(e) => setCloudMonths(Number(e.target.value))}
                        className="w-full rounded-xl border border-sky-200 bg-white px-3 py-2 text-sm dark:border-sky-800/50 dark:bg-slate-900 dark:text-white"
                      >
                        {[1, 3, 6, 12].map((m) => (
                          <option key={m} value={m}>{m} month{m > 1 ? 's' : ''} — ${CLOUD_ACCESS_MONTHLY * m}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {[
                      { key: 'paynow', label: 'Paynow · EcoCash' },
                      { key: 'stripe', label: 'Card · Stripe' },
                      { key: 'cash', label: 'Cash / transfer' },
                    ].map((m) => (
                      <button
                        key={m.key}
                        onClick={() => setCloudPayMethod(m.key)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                          cloudPayMethod === m.key
                            ? 'bg-sky-600 text-white'
                            : 'bg-white text-slate-600 hover:bg-sky-100 dark:bg-white/10 dark:text-slate-300'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={subscribeCloudAccess}
                    disabled={cloudRequesting || !cloudBranchId}
                    className="mt-4 w-full rounded-xl bg-sky-600 py-2.5 text-sm font-bold text-white hover:bg-sky-700 disabled:opacity-60 sm:w-auto sm:px-6"
                  >
                    {cloudRequesting ? 'Processing…'
                      : cloudPayMethod === 'cash' ? `Submit request, pay $${cloudAmount} cash`
                      : `Subscribe, pay $${cloudAmount} now`}
                  </button>
                </div>

                {cloudRequests.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Recent requests</p>
                    {cloudRequests.map((r) => (
                      <div key={r.id} className="flex items-center justify-between rounded-xl border border-slate-200 px-4 py-2.5 text-sm dark:border-slate-700">
                        <div>
                          <span className="font-medium text-slate-900 dark:text-white">{r.branches?.name || 'Branch'}</span>
                          <span className="text-slate-500"> · {r.months} mo · {formatCurrency(r.amount, 'USD')} · {r.method}</span>
                        </div>
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold capitalize ${
                          ['paid', 'approved'].includes(r.status) ? 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300'
                            : r.status === 'pending' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-500'
                        }`}>{r.status}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeSection === 'backups_recovery' && (
              <div className="space-y-6">
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white">Backups &amp; Recovery</h3>
                    <p className="text-sm text-slate-500">
                      Paid add-on — a full data export of your business runs weekly and on demand, priced by
                      the storage you reserve. Snapshots can be downloaded or used to restore.
                    </p>
                  </div>
                  {backupActive && (
                    <span className="flex items-center gap-1.5 rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-700 dark:bg-green-950 dark:text-green-400">
                      <CheckCircle className="h-3.5 w-3.5" /> Active
                    </span>
                  )}
                </div>

                {backupActive && (
                  <div className="flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800/50 dark:bg-green-900/20 dark:text-green-300">
                    <CheckCircle className="h-4 w-4 flex-shrink-0" />
                    {tenant.backup_tier_gb}GB storage tier · active until {new Date(tenant.backup_expires_at).toLocaleDateString('en-GB')}
                  </div>
                )}

                <div className="rounded-2xl border-2 border-indigo-300 bg-indigo-50 p-5 dark:border-indigo-700/50 dark:bg-indigo-900/20">
                  <h4 className="font-bold text-indigo-900 dark:text-indigo-200">
                    {backupActive ? 'Extend or upgrade storage' : 'Activate Backups & Recovery'}
                  </h4>
                  <p className="mt-1 text-sm text-indigo-800 dark:text-indigo-300">
                    Pick a storage size and a period. Paying extends any time you already have.
                  </p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-indigo-800 dark:text-indigo-300">Storage tier</label>
                      <select
                        value={backupTier}
                        onChange={(e) => setBackupTier(Number(e.target.value))}
                        className="w-full rounded-xl border border-indigo-200 bg-white px-3 py-2 text-sm dark:border-indigo-800/50 dark:bg-slate-900 dark:text-white"
                      >
                        {Object.entries(backupPricing).map(([gb, price]) => (
                          <option key={gb} value={gb}>{gb}GB — ${price}/month</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-indigo-800 dark:text-indigo-300">Months</label>
                      <select
                        value={backupMonths}
                        onChange={(e) => setBackupMonths(Number(e.target.value))}
                        className="w-full rounded-xl border border-indigo-200 bg-white px-3 py-2 text-sm dark:border-indigo-800/50 dark:bg-slate-900 dark:text-white"
                      >
                        {[1, 3, 6, 12].map((m) => (
                          <option key={m} value={m}>{m} month{m > 1 ? 's' : ''}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {[
                      { key: 'paynow', label: 'Paynow · EcoCash' },
                      { key: 'stripe', label: 'Card · Stripe' },
                      { key: 'cash', label: 'Cash / transfer' },
                    ].map((m) => (
                      <button
                        key={m.key}
                        onClick={() => setBackupPayMethod(m.key)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                          backupPayMethod === m.key
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white text-slate-600 hover:bg-indigo-100 dark:bg-white/10 dark:text-slate-300'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={subscribeBackups}
                    disabled={backupRequesting}
                    className="mt-4 w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-60 sm:w-auto sm:px-6"
                  >
                    {backupRequesting ? 'Processing…'
                      : backupPayMethod === 'cash' ? `Submit request, pay $${backupAmount} cash`
                      : `Subscribe, pay $${backupAmount} now`}
                  </button>
                </div>

                {backupActive && (
                  <div className="rounded-2xl border border-slate-200 p-5 dark:border-slate-700">
                    <div className="mb-3 flex items-center justify-between">
                      <h4 className="font-bold text-slate-900 dark:text-white">Snapshots</h4>
                      <button
                        onClick={exportNow}
                        disabled={backupExporting}
                        className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-60"
                      >
                        {backupExporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                        Export now
                      </button>
                    </div>
                    {backupSnapshots.length === 0 ? (
                      <p className="text-sm text-slate-400">No snapshots yet — the weekly job runs Sundays, or use Export now.</p>
                    ) : (
                      <div className="space-y-2">
                        {backupSnapshots.map((s) => (
                          <div key={s.id} className="flex items-center justify-between rounded-xl border border-slate-100 px-4 py-2.5 text-sm dark:border-slate-800">
                            <div>
                              <span className="font-medium text-slate-900 dark:text-white capitalize">{s.kind === 'pre_restore' ? 'pre-restore' : s.kind} snapshot</span>
                              <span className="text-slate-500"> · {(s.size_bytes / 1048576).toFixed(1)} MB · {s.rows} rows · {new Date(s.created_at).toLocaleString()}</span>
                            </div>
                            <div className="flex items-center gap-3">
                              <button onClick={() => downloadSnapshot(s)} className="text-xs font-bold text-indigo-600 hover:underline dark:text-indigo-400">
                                Download
                              </button>
                              <button onClick={() => { setRestoreTarget(s); setRestoreConfirm('') }} className="text-xs font-bold text-red-600 hover:underline dark:text-red-400">
                                Restore
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {backupRequests.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Recent requests</p>
                    {backupRequests.map((r) => (
                      <div key={r.id} className="flex items-center justify-between rounded-xl border border-slate-200 px-4 py-2.5 text-sm dark:border-slate-700">
                        <span className="text-slate-700 dark:text-slate-300">{r.tier_gb}GB · {r.months} mo · {formatCurrency(r.amount, 'USD')} · {r.method}</span>
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold capitalize ${
                          r.status === 'paid' ? 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300'
                            : r.status === 'pending' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-500'
                        }`}>{r.status}</span>
                      </div>
                    ))}
                  </div>
                )}

                {restoreTarget && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
                    <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl dark:bg-slate-900">
                      <h4 className="text-lg font-bold text-red-600">Restore this snapshot?</h4>
                      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                        This <strong>replaces all current business data</strong> with the snapshot from{' '}
                        {new Date(restoreTarget.created_at).toLocaleString()} ({(restoreTarget.size_bytes / 1048576).toFixed(1)} MB, {restoreTarget.rows} rows).
                        Sales, stock, customers and settings entered since then will be overwritten.
                      </p>
                      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                        A <strong>pre-restore safety snapshot</strong> of the current state is taken automatically,
                        so this can be undone.
                      </p>
                      <label className="mt-4 block text-xs font-semibold text-slate-500">
                        Type RESTORE to confirm
                        <input
                          value={restoreConfirm}
                          onChange={(e) => setRestoreConfirm(e.target.value)}
                          className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                          placeholder="RESTORE"
                        />
                      </label>
                      <div className="mt-4 flex justify-end gap-2">
                        <button
                          onClick={() => { setRestoreTarget(null); setRestoreConfirm('') }}
                          className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={restoreSnapshot}
                          disabled={restoreConfirm !== 'RESTORE' || restoring}
                          className="flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50"
                        >
                          {restoring && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          {restoring ? 'Restoring…' : 'Restore now'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeSection === 'whitelabel' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">White Label Branding</h3>
                  <p className="mt-1 text-sm text-slate-500">
                    Your brand replaces tengaPOS branding across the portal, reports, and printed documents.
                    This is a Business/Enterprise add-on set up by tengaPOS. Contact us if you'd like it changed.
                  </p>
                </div>

                {tenant?.whitelabel?.enabled ? (
                  <div className="space-y-4">
                    <div className="flex items-center gap-2 rounded-xl border border-green-300 bg-green-50 px-4 py-2.5 text-sm font-semibold text-green-800 dark:border-green-700/60 dark:bg-green-900/20 dark:text-green-300">
                      <CheckCircle className="h-4 w-4" /> White label is active for your account
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <p className="text-xs font-semibold uppercase text-slate-400">Brand Name</p>
                        <p className="text-sm text-slate-900 dark:text-white">{tenant.whitelabel.brand_name || '-'}</p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase text-slate-400">Support Contact</p>
                        <p className="text-sm text-slate-900 dark:text-white">
                          {tenant.whitelabel.support_email || tenant.whitelabel.support_phone || '-'}
                        </p>
                      </div>
                      {tenant.whitelabel.tagline && (
                        <div>
                          <p className="text-xs font-semibold uppercase text-slate-400">Tagline</p>
                          <p className="text-sm text-slate-900 dark:text-white">{tenant.whitelabel.tagline}</p>
                        </div>
                      )}
                      {tenant.whitelabel.industry && (
                        <div>
                          <p className="text-xs font-semibold uppercase text-slate-400">Industry</p>
                          <p className="text-sm text-slate-900 dark:text-white">
                            {INDUSTRIES.find((i) => i.key === tenant.whitelabel.industry)?.label || tenant.whitelabel.industry}
                          </p>
                        </div>
                      )}
                    </div>
                    {tenant.whitelabel.primary_color && (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold uppercase text-slate-400">Brand Colours</p>
                        <div className="flex items-center gap-3">
                          <div className="flex items-center gap-2">
                            <div className="h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700" style={{ backgroundColor: tenant.whitelabel.primary_color }} />
                            <span className="text-xs text-slate-500">Primary</span>
                          </div>
                          {tenant.whitelabel.secondary_color && (
                            <div className="flex items-center gap-2">
                              <div className="h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700" style={{ backgroundColor: tenant.whitelabel.secondary_color }} />
                              <span className="text-xs text-slate-500">Accent</span>
                            </div>
                          )}
                        </div>
                        <p className="mt-2 text-xs text-slate-500">
                          Already applied to your PDF report and invoice/quotation exports.
                        </p>
                      </div>
                    )}
                    {tenant.whitelabel.logo_url && (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold uppercase text-slate-400">Logo</p>
                        <img src={tenant.whitelabel.logo_url} alt="Brand logo" className="h-12 rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700" />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border-2 border-dashed border-slate-200 p-6 text-center dark:border-slate-700">
                    <p className="text-sm text-slate-500">
                      White label isn't set up on your account yet. It's available on Business and Enterprise plans.
                    </p>
                    <a
                      href="mailto:info@globalspaceweb.co.zw?subject=White%20Label%20Enquiry"
                      className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-sm font-bold text-white hover:bg-brand-700"
                    >
                      Contact us to enable it <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                )}
              </div>
            )}

            {activeSection === 'store' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">Receipts Config</h3>
                  <p className="mt-1 text-sm text-slate-500">
                    What actually prints on the receipt, store details, TIN, paper size, and layout.
                    {role === 'shop_manager' && " Changes take effect right away, but revert automatically if the business owner hasn't approved them within 48 hours."}
                  </p>
                </div>

                {isShopManager && findPendingChange('receipts_config', scopeBranchId || null) && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700/60 dark:bg-amber-900/20 dark:text-amber-300">
                    Awaiting the owner's approval, reverts automatically in {hoursLeft(findPendingChange('receipts_config', scopeBranchId || null).expires_at)}h if not approved.
                  </div>
                )}

                {/* Vendor: pending approval queue */}
                {role === 'vendor' && pendingConfigs.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-700/60 dark:bg-amber-900/20">
                    <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                      {pendingConfigs.length} change{pendingConfigs.length !== 1 ? 's' : ''} awaiting your approval
                    </p>
                    {pendingConfigs.map((c) => (
                      <div key={c.id} className="flex items-center justify-between gap-3 rounded-lg bg-white p-3 text-sm dark:bg-slate-900">
                        <span className="text-slate-700 dark:text-slate-300">
                          {c.branches?.name || 'Unknown branch'}, {RECEIPT_TEMPLATES.find(t => t.key === c.template_mode)?.label}
                        </span>
                        <div className="flex flex-shrink-0 gap-2">
                          <button onClick={() => handleApproveReceiptConfig(c.id)} className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700">Approve</button>
                          <button onClick={() => handleRejectReceiptConfig(c.id)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300">Reject</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Scope selector, every branch can carry its own template/details
                    entirely independent of the others; this is a picker, not a
                    single all-or-one-branch choice. Each chip shows what that
                    branch is currently set to, so it's clear at a glance which
                    branches already have their own config vs. are inheriting
                    the tenant-wide default. */}
                <div>
                  <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">
                    {role === 'vendor' ? 'Configure receipts for' : 'Applies to'}
                  </label>
                  {role === 'vendor' ? (
                    <div className="flex flex-wrap gap-2">
                      {[{ id: '', name: 'All Branches (default)' }, ...branches].map((b) => {
                        const scopeId = b.id || ''
                        const own = receiptConfigs.find((c) => (c.branch_id || '') === scopeId && !c.pending_approval)
                        const label = own ? (RECEIPT_TEMPLATES.find((t) => t.key === own.template_mode)?.label || own.template_mode) : null
                        const active = scopeBranchId === scopeId
                        return (
                          <button
                            key={scopeId || 'default'}
                            type="button"
                            onClick={() => setScopeBranchId(scopeId)}
                            className={`rounded-xl border px-3 py-2 text-left text-sm transition-colors ${
                              active
                                ? 'border-brand-500 bg-brand-50 dark:bg-brand-950'
                                : 'border-slate-200 hover:border-slate-300 dark:border-slate-700 dark:hover:border-slate-600'
                            }`}
                          >
                            <p className="font-semibold text-slate-900 dark:text-white">{b.name}</p>
                            <p className="text-xs text-slate-500">{label || 'Using default'}</p>
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {branches.find((b) => b.id === homeBranch?.id)?.name || 'Your branch'} only
                    </div>
                  )}
                  {role === 'vendor' && (
                    <p className="mt-1.5 text-xs text-slate-500">
                      Each branch keeps its own store name, address, TIN, and template, pick a branch above, set what you want, and save. Branches left on "Using default" print with the tenant-wide default you set for "All Branches."
                    </p>
                  )}
                </div>

                {/* Template mode */}
                <div>
                  <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Receipt Template</label>
                  <div className="space-y-2">
                    {RECEIPT_TEMPLATES.map((t, i) => (
                      <label
                        key={t.key}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${
                          receiptForm.templateMode === t.key
                            ? 'border-brand-500 bg-brand-50 dark:bg-brand-950'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <input
                          type="radio"
                          checked={receiptForm.templateMode === t.key}
                          onChange={() => setReceiptForm((f) => ({ ...f, templateMode: t.key }))}
                          className="mt-0.5"
                        />
                        <div>
                          <p className="text-sm font-semibold text-slate-900 dark:text-white">Option {i + 1}. {t.label}</p>
                          <p className="text-xs text-slate-500">{t.hint}</p>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Header Message (optional)</label>
                  <textarea
                    value={receiptForm.headerMessage}
                    onChange={(e) => setReceiptForm((f) => ({ ...f, headerMessage: e.target.value }))}
                    placeholder="Prints above your store name, e.g. a promo line or slogan."
                    rows={2}
                    className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>

                {/* Store info */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Store Name</label>
                    <input
                      type="text"
                      value={receiptForm.storeName}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, storeName: e.target.value }))}
                      placeholder={tenant?.name || 'Your Business Name'}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Store Contacts (up to 3 numbers)</label>
                    {/* Still stored as one "store_contacts" string (no schema
                        change) -- these 3 fields just split/join it with
                        " | " so a client doesn't have to guess that typing
                        multiple numbers into one field even works. */}
                    {(() => {
                      const parts = receiptForm.storeContacts ? receiptForm.storeContacts.split(' | ') : []
                      const setPart = (i, val) => {
                        const next = [parts[0] || '', parts[1] || '', parts[2] || '']
                        next[i] = val
                        setReceiptForm((f) => ({ ...f, storeContacts: next.filter(Boolean).join(' | ') }))
                      }
                      return (
                        <div className="space-y-1.5">
                          {[0, 1, 2].map((i) => (
                            <input
                              key={i}
                              type="text"
                              value={parts[i] || ''}
                              onChange={(e) => setPart(i, e.target.value)}
                              placeholder={i === 0 ? '+263 77 123 4567' : `Phone ${i + 1} (optional)`}
                              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                            />
                          ))}
                        </div>
                      )
                    })()}
                  </div>
                </div>
                <div>
                  <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Store Address</label>
                  <input
                    type="text"
                    value={receiptForm.storeAddress}
                    onChange={(e) => setReceiptForm((f) => ({ ...f, storeAddress: e.target.value }))}
                    placeholder="123 Samora Machel Ave, Harare"
                    className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>

                {/* Logo + banking details -- printed on quotes and invoices
                    (not the thermal receipt, which has no room for an image) */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Logo (quotes & invoices)</label>
                    <div className="flex items-center gap-3">
                      {receiptForm.logoUrl && (
                        <img src={receiptForm.logoUrl} alt="Logo" className="h-12 w-12 flex-shrink-0 rounded-lg border border-slate-200 bg-white object-contain p-1 dark:border-slate-700" />
                      )}
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {uploadingLogo ? 'Uploading…' : receiptForm.logoUrl ? 'Change logo' : 'Upload logo'}
                        <input type="file" accept="image/*" onChange={handleLogoUpload} disabled={uploadingLogo} className="hidden" />
                      </label>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Banking Details (quotes & invoices)</label>
                    <textarea
                      value={receiptForm.bankDetails}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, bankDetails: e.target.value }))}
                      placeholder={'Bank: CBZ Bank\nAccount Name: Your Business\nAccount No: 0123456789\nBranch: Borrowdale'}
                      rows={4}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">TIN</label>
                    <input
                      type="text"
                      value={receiptForm.tin}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, tin: e.target.value }))}
                      placeholder="e.g. 2000123456"
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">VAT Registration No.</label>
                    {/* VAT is switched off for this tenant (General settings) -
                        field stays visible but locked, and never prints. */}
                    <input
                      type="text"
                      value={receiptForm.vatNumber}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, vatNumber: e.target.value }))}
                      disabled={tenant?.vat_enabled === false}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:disabled:bg-slate-900"
                    />
                    {tenant?.vat_enabled === false && (
                      <p className="mt-1 text-xs text-slate-400">VAT is disabled in General settings.</p>
                    )}
                  </div>
                </div>
                <div>
                  <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Footer Message (optional)</label>
                  <textarea
                    value={receiptForm.footerMessage}
                    onChange={(e) => setReceiptForm((f) => ({ ...f, footerMessage: e.target.value }))}
                    placeholder="Leave blank for the default 'Thank You For Your Purchase' line."
                    rows={2}
                    className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">
                    Custom Lines (optional)
                    <span className="ml-2 font-normal text-slate-400">Website, socials, return policy, anything else you want printed</span>
                  </label>
                  <div className="space-y-2">
                    {receiptForm.customLines.map((line, i) => (
                      <div key={i} className="flex gap-2">
                        <input
                          type="text"
                          value={line.label}
                          onChange={(e) => setReceiptForm((f) => ({
                            ...f,
                            customLines: f.customLines.map((l, idx) => idx === i ? { ...l, label: e.target.value } : l),
                          }))}
                          placeholder="Label (optional)"
                          className="w-1/3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                        />
                        <input
                          type="text"
                          value={line.value}
                          onChange={(e) => setReceiptForm((f) => ({
                            ...f,
                            customLines: f.customLines.map((l, idx) => idx === i ? { ...l, value: e.target.value } : l),
                          }))}
                          placeholder="e.g. www.yourstore.co.zw"
                          className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() => setReceiptForm((f) => ({ ...f, customLines: f.customLines.filter((_, idx) => idx !== i) }))}
                          className="rounded-xl border border-slate-200 px-3 text-slate-400 hover:bg-slate-50 hover:text-red-500 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => setReceiptForm((f) => ({ ...f, customLines: [...f.customLines, { label: '', value: '' }] }))}
                      className="rounded-xl border border-dashed border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-500 hover:border-brand-400 hover:text-brand-600 dark:border-slate-700 dark:text-slate-400"
                    >
                      + Add a line
                    </button>
                  </div>
                </div>

                {/* Printer hardware */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Paper Size</label>
                    <select
                      value={receiptForm.paperWidthMm}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, paperWidthMm: Number(e.target.value) }))}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      {PAPER_SIZES.map((p) => <option key={p.mm} value={p.mm}>{p.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Printer Connection</label>
                    <select
                      value={receiptForm.printerConnection}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, printerConnection: e.target.value }))}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      {PRINTER_CONNECTIONS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                    </select>
                  </div>
                </div>

                {receiptForm.printerConnection !== 'bluetooth' && receiptForm.printerConnection !== 'rawbt' && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">Windows Printer</label>
                    {agentStatus?.printers?.length ? (
                      <select
                        value={receiptForm.printerName}
                        onChange={(e) => setReceiptForm((f) => ({ ...f, printerName: e.target.value }))}
                        className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      >
                        <option value="">Default printer{agentStatus.defaultPrinter ? ` (${agentStatus.defaultPrinter})` : ''}</option>
                        {agentStatus.printers.map((p) => <option key={p} value={p}>{p}</option>)}
                        {receiptForm.printerName && !agentStatus.printers.includes(receiptForm.printerName) && (
                          <option value={receiptForm.printerName}>{receiptForm.printerName} (saved)</option>
                        )}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={receiptForm.printerName}
                        onChange={(e) => setReceiptForm((f) => ({ ...f, printerName: e.target.value }))}
                        placeholder="e.g. Xprinter XP-58 (blank = Windows default)"
                        className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    )}
                    <p className="mt-1 text-xs text-slate-500">
                      {agentStatus?.printers?.length
                        ? 'Every printer installed on this device works — any vendor driver (XPrinter, Epson, Star, Rongta, all-in-one terminal printers), or Windows\' built-in "Generic / Text Only" driver for printers with no vendor driver. Jobs go out as RAW ESC/POS, so the driver brand doesn\'t matter — only that it\'s bound to the printer\'s port.'
                        : agentProbed
                          ? 'No printers detected — the Print Agent is not running on this device, or none are installed. You can still type a printer name.'
                          : 'Detecting printers on this device…'}
                    </p>
                    {agentProbed && !agentStatus && (
                      <a
                        href="/downloads/tengapos-print-agent.zip"
                        download
                        className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-brand-300 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-100 dark:border-brand-700 dark:bg-brand-900/30 dark:text-brand-300"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download Print Agent for this Windows till
                      </a>
                    )}
                    {agentProbed && !agentStatus && (
                      <p className="mt-1 text-xs text-slate-400">
                        Required on each Windows PC that prints receipts — extract the zip and run the .bat once (no admin needed). It starts the agent automatically at sign-in.
                      </p>
                    )}
                  </div>
                )}

                {(receiptForm.printerConnection === 'serial' || receiptForm.printerConnection === 'bridge') && (
                  <div>
                    <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">COM Port (Windows only)</label>
                    <input
                      type="text"
                      list="agent-com-ports"
                      value={receiptForm.comPort}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, comPort: e.target.value }))}
                      placeholder="e.g. COM5"
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <datalist id="agent-com-ports">
                      {(agentStatus?.comPorts || []).map((p) => <option key={p} value={p} />)}
                    </datalist>
                    <p className="mt-1 text-xs text-slate-500">
                      For a Bluetooth thermal printer that only supports classic Bluetooth (most cheap/generic printers,
                      e.g. MPT-11), Web Bluetooth can't reach these at all. Pair it in Windows' own Bluetooth settings
                      first (it'll appear as a COM port there). On Chrome/Edge that's all you need — click POS Printer
                      on a receipt, pick the printer's COM port once, and it prints with nothing to install. You can
                      also type the port here and run the TengaPOS Print Agent instead, or leave blank to print via the
                      normal Windows printer/spooler.
                    </p>
                  </div>
                )}

                {/* Verify the configured path end-to-end before saving --
                    sends a small test receipt through the CURRENT form values
                    (not the last-saved config) exactly as the POS Printer
                    button would. */}
                <div className="flex items-center justify-between rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <div>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">Test Print</span>
                    <p className="text-xs text-slate-500">Send a test receipt through the settings above to verify the printer works.</p>
                  </div>
                  <Button variant="secondary" onClick={handleTestPrint} disabled={testPrinting}>
                    <Printer className="h-4 w-4" />
                    {testPrinting ? 'Printing…' : 'Test Print'}
                  </Button>
                </div>

                {/* Optional POS Printer button on the receipt modal */}
                <div className="flex items-center justify-between rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <div>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">'POS Printer' Button</span>
                    <p className="text-xs text-slate-500">Show the direct-to-thermal-printer button on the receipt popup. Turn off if you only use the standard Print option.</p>
                  </div>
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input
                      type="checkbox"
                      checked={receiptForm.showPosPrint}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, showPosPrint: e.target.checked }))}
                      className="peer sr-only"
                    />
                    <div className="peer h-5 w-9 rounded-full bg-slate-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all peer-checked:bg-brand-600 peer-checked:after:translate-x-full dark:bg-slate-600" />
                  </label>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <div>
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">Auto-Print After Checkout</span>
                    <p className="text-xs text-slate-500">Send every receipt to the thermal printer automatically when the receipt popup opens — no button click needed. Run Test Print once on each till so the browser knows which printer/port to use.</p>
                  </div>
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input
                      type="checkbox"
                      checked={receiptForm.autoPrint}
                      onChange={(e) => setReceiptForm((f) => ({ ...f, autoPrint: e.target.checked }))}
                      className="peer sr-only"
                    />
                    <div className="peer h-5 w-9 rounded-full bg-slate-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all peer-checked:bg-brand-600 peer-checked:after:translate-x-full dark:bg-slate-600" />
                  </label>
                </div>

                <Button onClick={handleSaveReceiptConfig} disabled={savingReceiptConfig}>
                  {savingReceiptConfig ? 'Saving…' : role === 'shop_manager' ? 'Submit for Approval' : 'Save Changes'}
                </Button>
              </div>
            )}

            {activeSection === 'notifications' && (
              <div className="space-y-6">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Notifications</h3>
                <p className="text-sm text-slate-500">
                  Low-stock alerts, kitchen order updates, and platform announcements appear automatically
                  in the bell icon at the top of every page, no setup needed.
                </p>
              </div>
            )}

            {activeSection === 'security' && (
              <div className="space-y-6">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Security &amp; Data</h3>

                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">Download Your Data</span>
                      <p className="mt-0.5 text-xs text-slate-500">
                        Export all your products, orders, transactions, staff, branches, and tasks as a single file -
                        useful for backups or if you close your account.
                      </p>
                    </div>
                    <Button variant="secondary" onClick={handleDownloadData} disabled={downloadingData}>
                      <Download className="h-4 w-4" />
                      {downloadingData ? 'Exporting…' : 'Download'}
                    </Button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">Password</span>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Change your own sign-in password here. Staff can also use "Forgot password?" on the
                    sign-in screen, or ask an Admin/Shop Manager to reset it from the Staff page.
                  </p>
                  <form onSubmit={handleChangePassword} className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <input
                      type="password"
                      required
                      autoComplete="current-password"
                      placeholder="Current password"
                      value={pwForm.current}
                      onChange={(e) => setPwForm((f) => ({ ...f, current: e.target.value }))}
                      className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <input
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      placeholder="New password (8+ chars)"
                      value={pwForm.next}
                      onChange={(e) => setPwForm((f) => ({ ...f, next: e.target.value }))}
                      className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <input
                      type="password"
                      required
                      autoComplete="new-password"
                      placeholder="Confirm new password"
                      value={pwForm.confirm}
                      onChange={(e) => setPwForm((f) => ({ ...f, confirm: e.target.value }))}
                      className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    <div className="sm:col-span-3">
                      <Button type="submit" disabled={pwSaving} className="px-4 py-2 text-sm">
                        {pwSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                        {pwSaving ? 'Changing…' : 'Change password'}
                      </Button>
                    </div>
                  </form>
                </div>

                <div className="rounded-xl border-2 border-red-200 bg-red-50/50 p-4 dark:border-red-900/50 dark:bg-red-950/10">
                  <span className="text-sm font-semibold text-red-700 dark:text-red-400">Archive Test Data</span>
                  <p className="mt-0.5 text-xs text-slate-500">
                    For clearing out test sales made while setting up, before you go live. Cancels the
                    orders, quotations/invoices, and job cards created in the date range below, restores
                    their stock, and records a reversing entry so the audit trail stays intact -
                    products, customers, staff, and branches are never touched. This cannot be undone.
                  </p>
                  <div className="mt-3 flex flex-wrap items-end gap-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-500">From</label>
                      <input type="date" value={cleanupFrom} onChange={(e) => { setCleanupFrom(e.target.value); setCleanupPreview(null) }} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-500">To</label>
                      <input type="date" value={cleanupTo} onChange={(e) => { setCleanupTo(e.target.value); setCleanupPreview(null) }} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                    </div>
                    <Button variant="secondary" onClick={previewCleanup} disabled={cleanupBusy || !cleanupFrom || !cleanupTo}>
                      {cleanupBusy && !cleanupPreview ? 'Checking…' : 'Preview'}
                    </Button>
                  </div>

                  {cleanupPreview && (
                    <div className="mt-4 rounded-xl border border-red-200 bg-white p-3 dark:border-red-900/50 dark:bg-slate-900">
                      {cleanupPreview.orders === 0 && cleanupPreview.transactions === 0 && cleanupPreview.documents === 0 && cleanupPreview.job_cards === 0 ? (
                        <p className="text-sm text-slate-500">Nothing to archive in that range.</p>
                      ) : (
                        <>
                          <p className="text-sm text-slate-700 dark:text-slate-300">
                            This will cancel <b>{cleanupPreview.orders}</b> orders, <b>{cleanupPreview.documents}</b> quotations/invoices,
                            and <b>{cleanupPreview.job_cards}</b> job cards, and restore their stock.
                          </p>
                          <label className="mb-1 mt-3 block text-xs font-semibold text-slate-500">Type ARCHIVE to confirm</label>
                          <div className="flex items-center gap-2">
                            <input
                              value={cleanupConfirmText}
                              onChange={(e) => setCleanupConfirmText(e.target.value)}
                              placeholder="ARCHIVE"
                              className="w-40 rounded-xl border border-red-300 bg-white px-3 py-2 text-sm dark:border-red-800 dark:bg-slate-800 dark:text-white"
                            />
                            <Button variant="danger" onClick={confirmCleanup} disabled={cleanupBusy || cleanupConfirmText !== 'ARCHIVE'}>
                              {cleanupBusy ? 'Archiving…' : 'Archive'}
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeSection === 'about' && (
              <div className="space-y-6">
                <div className="flex items-center gap-4">
                  <img src="/favicon.png" alt="TengaPOS" className="h-16 w-16 rounded-2xl" />
                  <div>
                    <h3 className="text-lg font-bold text-slate-900 dark:text-white">TengaPOS</h3>
                    <p className="text-sm text-slate-500">Version {__BUILD_VERSION__}</p>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">About</span>
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                    Offline-first point of sale and business management for retail, restaurants, pharmacies,
                    and service businesses. Keeps selling when the internet is down and syncs when it returns -
                    with ZIMRA fiscal receipts, multi-branch operations, staff management, and reporting
                    built in.
                  </p>
                  <p className="mt-3 text-xs leading-relaxed text-slate-500">
                    Copyright &copy; {new Date().getFullYear()} TengaPOS. All rights reserved.
                  </p>
                  <a href="https://www.tengapos.co.zw" target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                    www.tengapos.co.zw <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">Licence</span>
                  <div className="mt-2 space-y-1.5 text-sm">
                    <div className="flex justify-between gap-4">
                      <span className="text-slate-500">Account</span>
                      <span className="font-medium text-slate-900 dark:text-white">{tenant?.business_name || '—'}</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-slate-500">Status</span>
                      <span className={`font-medium capitalize ${tenant?.status === 'active' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                        {tenant?.status || '—'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-slate-500">Plan</span>
                      <span className="font-medium text-slate-900 dark:text-white">
                        {tenant?.plan_type ? tenant.plan_type.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : 'Trial'}
                      </span>
                    </div>
                    {tenant?.plan_start_date && (
                      <div className="flex justify-between gap-4">
                        <span className="text-slate-500">Licensed since</span>
                        <span className="font-medium text-slate-900 dark:text-white">{formatDate(tenant.plan_start_date)}</span>
                      </div>
                    )}
                    {tenant?.hosting_expires_at && (
                      <div className="flex justify-between gap-4">
                        <span className="text-slate-500">Hosting valid until</span>
                        <span className={`font-medium ${new Date(tenant.hosting_expires_at) < new Date() ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white'}`}>
                          {formatDate(tenant.hosting_expires_at)}
                        </span>
                      </div>
                    )}
                  </div>
                  <p className="mt-3 text-xs text-slate-500">
                    Desktop app licences are managed separately under your one-time licence key -
                    see Downloads on the website.
                  </p>
                </div>
              </div>
            )}
          </motion.div>
        </div>
      </div>
    </div>
  )
}
