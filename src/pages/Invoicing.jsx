import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import { Plus, FileText, Receipt, Download, ArrowRightLeft, Trash2, X, RefreshCw, Wrench, DollarSign, Loader2, Landmark } from 'lucide-react'
import Button from '@/components/common/Button'
import Modal from '@/components/common/Modal'
import DateInput from '@/components/common/DateInput'
import { useAuthStore } from '@/stores/authStore'
import { useReceiptConfigStore } from '@/stores/receiptConfigStore'
import { useFiscalStore } from '@/stores/fiscalStore'
import { fiscaliseDocument } from '@/lib/fiscalApi'
import {
  fetchDocuments, insertDocument, updateDocument, cancelDocument, convertQuotationToInvoice,
  fetchProducts, fetchCustomers, findOrCreateCustomer, uploadDocumentLogo, submitReceiptConfig,
  recordInvoicePayment, voidInvoicePayment, fetchInvoicePayments,
} from '@/lib/db'
import { loadWithOfflineCache } from '@/lib/offlineCache'
import { formatCurrency, formatDate, formatDateTime, generateDocNumber, stripLeadingZero } from '@/utils/formatters'
import { generateDocumentPDF } from '@/utils/invoicePdf'
import { PAYMENT_METHODS } from '@/utils/constants'
import toast from 'react-hot-toast'

function RecordPaymentModal({ doc, currency, onClose, onPaid }) {
  const [payments, setPayments] = useState([])
  const [loadingPayments, setLoadingPayments] = useState(true)
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState(PAYMENT_METHODS[0]?.id || 'cash')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [voidingId, setVoidingId] = useState(null)
  const fmt = (n) => formatCurrency(n, currency)

  const load = () => {
    setLoadingPayments(true)
    fetchInvoicePayments(doc.id).then(setPayments).catch(() => toast.error('Failed to load payments')).finally(() => setLoadingPayments(false))
  }
  /* eslint-disable react-hooks/set-state-in-effect -- fetch-on-mount data load */
  useEffect(load, [doc.id])
  /* eslint-enable react-hooks/set-state-in-effect */

  const paidSoFar = payments.filter((p) => !p.voided_at).reduce((s, p) => s + Number(p.amount), 0)
  const balance = Number(doc.total) - paidSoFar

  const submit = async (e) => {
    e.preventDefault()
    const amt = Number(amount)
    if (!amt || amt <= 0) { toast.error('Enter an amount greater than zero'); return }
    if (amt > balance) { toast.error(`That would exceed the balance due of ${fmt(balance)}`); return }
    setSaving(true)
    try {
      await recordInvoicePayment(doc.id, { amount: amt, method, note: note.trim() || null })
      toast.success('Payment recorded')
      setAmount(''); setNote('')
      load()
      onPaid()
    } catch (err) {
      toast.error(err.message || 'Failed to record payment')
    } finally {
      setSaving(false)
    }
  }

  const handleVoid = async (paymentId) => {
    if (!window.confirm('Void this payment? The invoice balance will be recalculated.')) return
    setVoidingId(paymentId)
    try {
      await voidInvoicePayment(paymentId)
      load()
      onPaid()
    } catch (err) {
      toast.error(err.message || 'Failed to void payment')
    } finally {
      setVoidingId(null)
    }
  }

  return (
    <Modal isOpen={!!doc} onClose={onClose} title={`Payments ${doc.doc_number}`}>
      <div className="mb-4 grid grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-center dark:border-slate-800 dark:bg-slate-800/50">
        <div><p className="text-xs text-slate-400">Total</p><p className="font-bold text-slate-900 dark:text-white">{fmt(doc.total)}</p></div>
        <div><p className="text-xs text-slate-400">Paid</p><p className="font-bold text-green-600 dark:text-green-400">{fmt(paidSoFar)}</p></div>
        <div><p className="text-xs text-slate-400">Balance</p><p className="font-bold text-slate-900 dark:text-white">{fmt(balance)}</p></div>
      </div>

      {balance > 0 && (
        <form onSubmit={submit} className="mb-4 space-y-3 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-500">Amount</label>
              <input
                type="number" min="0.01" step="0.01" value={amount}
                onChange={(e) => setAmount(stripLeadingZero(e.target.value))}
                placeholder={fmt(balance)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-500">Method</label>
              <select value={method} onChange={(e) => setMethod(e.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white">
                {PAYMENT_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </div>
          </div>
          <input
            type="text" value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="Note (optional)"
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
          <Button type="submit" variant="primary" disabled={saving} className="w-full justify-center">
            {saving ? 'Recording…' : 'Record Payment'}
          </Button>
        </form>
      )}

      <p className="mb-2 text-xs font-bold uppercase tracking-widest text-slate-400">Payment History</p>
      {loadingPayments ? (
        <div className="py-6 text-center text-sm text-slate-400"><Loader2 className="mx-auto h-4 w-4 animate-spin" /></div>
      ) : payments.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-400">No payments recorded yet.</p>
      ) : (
        <div className="space-y-2">
          {payments.map((p) => (
            <div key={p.id} className={`flex items-center justify-between rounded-xl border border-slate-100 px-3 py-2 text-sm dark:border-slate-800 ${p.voided_at ? 'opacity-50' : ''}`}>
              <div>
                <p className="font-semibold text-slate-900 dark:text-white">{fmt(p.amount)} {p.voided_at && <span className="text-xs font-normal text-red-500">(voided)</span>}</p>
                <p className="text-xs text-slate-400">{formatDateTime(p.paid_at)} · {p.method} · {p.users?.name || '-'}</p>
              </div>
              {!p.voided_at && (
                <button onClick={() => handleVoid(p.id)} disabled={voidingId === p.id} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 disabled:opacity-50 dark:hover:bg-red-950">
                  {voidingId === p.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

const STATUS_COLORS = {
  draft: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
  sent: 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300',
  accepted: 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300',
  paid: 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300',
  cancelled: 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300',
}

// Empty strings (not 0) for price/discount: a literal 0 in the field forces
// whoever's typing to position the cursor around it, and it can never be
// cleared -- Number() below turns '' back into 0 at save/calc time anyway.
const BLANK_ITEM = { description: '', qty: 1, unit_price: '', discount_pct: '', is_service: false }
const BLANK_FORM = {
  customerName: '', customerEmail: '', customerPhone: '', customerAddress: '',
  items: [{ ...BLANK_ITEM }], notes: '', validUntil: '', dueDate: '', vatEnabled: true,
}

// Invoices are issued anticipating payment — the due date is almost always
// a standard credit term from issue day, not a date someone wants to hunt
// for on a calendar (which opens on the CURRENT month, so near month-end
// nearly every visible day is in the past and future months hide behind
// the chevron). One tap sets due = today + N.
const CREDIT_TERMS = [
  { label: 'Receipt', days: 0 }, { label: 'Net 7', days: 7 },
  { label: 'Net 14', days: 14 }, { label: 'Net 30', days: 30 },
  { label: 'Net 60', days: 60 }, { label: 'Net 90', days: 90 },
]
function addDaysISO(days) {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// `standalone` is set by Quotations.jsx (Workshop Mode's built-in
// quotations page) -- same document engine, no Accounting & ERP add-on
// gate, and locked to quotations only (invoices stay part of the paid add-on).
export default function Invoicing({ standalone = false } = {}) {
  const { tenant, branch, user, role } = useAuthStore()
  const navigate = useNavigate()
  const receiptConfig = useReceiptConfigStore()
  const fiscal = useFiscalStore()
  const [uploadingLogo, setUploadingLogo] = useState(false)

  // Quick logo upload right where quotes/invoices are made, instead of
  // needing to find it inside Settings > Receipts Config first. Vendor-only
  // (same restriction as the full Receipts Config save) -- keeps every
  // other field exactly as Settings already has it, just adds the logo.
  const handleQuickLogoUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file || !tenant?.id) return
    setUploadingLogo(true)
    try {
      const url = await uploadDocumentLogo(tenant.id, file)
      await submitReceiptConfig({ ...receiptConfig, branchId: null, logoUrl: url })
      useReceiptConfigStore.setState({ logoUrl: url })
      toast.success('Logo added, it now prints on your quotes and invoices')
    } catch (err) {
      toast.error(err.message || 'Failed to upload logo')
    } finally {
      setUploadingLogo(false)
      e.target.value = ''
    }
  }
  const [docType, setDocType] = useState('quotation')
  const [documents, setDocuments] = useState([])
  const [loading, setLoading] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(BLANK_FORM)
  const [saving, setSaving] = useState(false)
  const [products, setProducts] = useState([])
  const [customers, setCustomers] = useState([])
  const [selectedCustomerId, setSelectedCustomerId] = useState('')
  const [payingDoc, setPayingDoc] = useState(null)
  // Which line-item row (by index) currently has its product-suggestion
  // dropdown open, so typing in one row's description doesn't pop up
  // suggestions under every other row.
  const [autocompleteRow, setAutocompleteRow] = useState(null)

  useEffect(() => {
    if (!tenant?.id) return
    fetchProducts(tenant.id).then(setProducts).catch((err) => console.warn('Failed to load products for invoicing:', err))
    fetchCustomers(tenant.id).then(setCustomers).catch((err) => console.warn('Failed to load customers for invoicing:', err))
  }, [tenant?.id])

  // VAT only actually applies when it's both activated as a plan feature
  // (tenant.features.vat -- a Super Admin-approved add-on) AND not switched
  // off by the tenant themselves -- vat_enabled alone defaults truthy even
  // for tenants who never activated VAT at all.
  const vatActive = tenant?.features?.vat === true && tenant?.vat_enabled !== false
  // Tenant-wide default -- each document can still override this (see
  // form.vatEnabled), since not every quote/invoice should be VAT-rated
  // (e.g. exempt customers, export jobs).
  const tenantVatDefault = vatActive
  const vatRate = tenant?.vat_rate ?? 15.5
  const fmt = (n) => formatCurrency(n, tenant?.currency)

  const loadDocuments = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(['documents', tenant.id], () => fetchDocuments(tenant.id), {
      onData: setDocuments,
      onError: () => toast.error('Failed to load documents'),
      onLoadingChange: setLoading,
    })
  }
  useEffect(loadDocuments, [tenant?.id])
  useEffect(() => {
    window.addEventListener('tengapos:force-refresh', loadDocuments)
    return () => window.removeEventListener('tengapos:force-refresh', loadDocuments)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant?.id])

  const filtered = documents.filter((d) => d.doc_type === docType)

  const openCreate = () => {
    setEditing(null)
    setForm({ ...BLANK_FORM, vatEnabled: tenantVatDefault })
    setSelectedCustomerId('')
    setShowForm(true)
  }

  const openEdit = (doc) => {
    setEditing(doc)
    setSelectedCustomerId('')
    setForm({
      customerName: doc.customer_name || '',
      customerEmail: doc.customer_email || '',
      customerPhone: doc.customer_phone || '',
      customerAddress: doc.customer_address || '',
      // Same no-prefilled-0 rule for editing: a saved 0 shows as an empty
      // field, not a '0' the user has to type around. Round-trips back to
      // 0 on save via the Number() normalization in handleSave.
      items: doc.items?.length ? doc.items.map((it) => ({ ...it, unit_price: it.unit_price === 0 ? '' : it.unit_price, discount_pct: it.discount_pct === 0 ? '' : it.discount_pct })) : [{ ...BLANK_ITEM }],
      notes: doc.notes || '',
      validUntil: doc.valid_until || '',
      dueDate: doc.due_date || '',
      vatEnabled: doc.vat_enabled !== false,
    })
    setShowForm(true)
  }

  // Picking a saved customer autofills every field below -- they stay
  // editable either way, so a repeat customer's changed number/address
  // still gets typed in and saved back (see findOrCreateCustomer on save).
  const selectCustomer = (customerId) => {
    setSelectedCustomerId(customerId)
    const c = customers.find((c) => c.id === customerId)
    if (c) {
      setForm((f) => ({ ...f, customerName: c.name || '', customerEmail: c.email || '', customerPhone: c.phone || '', customerAddress: c.address || '' }))
    }
  }

  const updateItem = (i, field, value) => setForm((f) => ({
    ...f,
    items: f.items.map((it, idx) => idx === i ? { ...it, [field]: value } : it),
  }))
  const addItem = () => setForm((f) => ({ ...f, items: [...f.items, { ...BLANK_ITEM }] }))
  const removeItem = (i) => setForm((f) => ({ ...f, items: f.items.filter((_, idx) => idx !== i) }))

  const pickProduct = (i, product) => {
    setForm((f) => ({ ...f, items: f.items.map((it, idx) => idx === i ? { ...it, description: product.name, unit_price: product.price, is_service: false } : it) }))
    setAutocompleteRow(null)
  }
  // Services (labor, custom work) don't have a meaningful quantity the way
  // stocked goods do -- toggling this hides the qty input and pins it at 1,
  // rather than requiring every service line to awkwardly carry a "1".
  const toggleService = (i) => setForm((f) => ({
    ...f,
    items: f.items.map((it, idx) => {
      if (idx !== i) return it
      const isService = !it.is_service
      return { ...it, is_service: isService, qty: isService ? 1 : it.qty }
    }),
  }))
  const productMatches = (query) => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return products.filter((p) => p.name?.toLowerCase().includes(q) || p.sku?.toLowerCase().includes(q)).slice(0, 8)
  }

  const computeTotals = (items, vatEnabled = tenantVatDefault) => {
    const grossTotal = items.reduce((s, i) => s + (i.qty * i.unit_price * (1 - (i.discount_pct || 0) / 100)), 0)
    if (!vatEnabled) return { subtotal: grossTotal, vatAmount: 0, total: grossTotal }
    const vatAmount = grossTotal * (vatRate / (100 + vatRate))
    return { subtotal: grossTotal - vatAmount, vatAmount, total: grossTotal }
  }

  const handleSave = async (e) => {
    e.preventDefault()
    if (!form.customerName.trim()) { toast.error('Customer name is required'); return }
    const validItems = form.items
      .filter((i) => i.description.trim() && Number(i.qty) > 0)
      .map((i) => ({ ...i, qty: Number(i.qty) || 0, unit_price: Number(i.unit_price) || 0, discount_pct: Number(i.discount_pct) || 0 }))
    if (validItems.length === 0) { toast.error('Add at least one line item'); return }
    setSaving(true)
    try {
      const { subtotal, vatAmount, total } = computeTotals(validItems, form.vatEnabled)
      // Resolve/create the customer record first so its id can be stored
      // directly on the document -- this is what makes Statements a
      // reliable join instead of matching on denormalized text later.
      const customerId = tenant?.id
        ? await findOrCreateCustomer(tenant.id, {
            name: form.customerName.trim(), phone: form.customerPhone.trim(), email: form.customerEmail.trim(), address: form.customerAddress.trim(),
          })
        : null
      if (customerId) setCustomers((prev) => (prev.some((c) => c.id === customerId) ? prev : [...prev, { id: customerId, name: form.customerName.trim(), phone: form.customerPhone.trim() }]))

      const payload = {
        customerId: customerId || selectedCustomerId || editing?.customer_id || null,
        customerName: form.customerName.trim(),
        customerEmail: form.customerEmail.trim() || null,
        customerPhone: form.customerPhone.trim() || null,
        customerAddress: form.customerAddress.trim() || null,
        items: validItems,
        subtotal, vatAmount, total,
        vatEnabled: form.vatEnabled,
        notes: form.notes.trim() || null,
        validUntil: form.validUntil || null,
        dueDate: form.dueDate || null,
      }
      if (editing) {
        const updated = await updateDocument(editing.id, payload)
        setDocuments((prev) => prev.map((d) => d.id === editing.id ? updated : d))
        toast.success(`${docType === 'invoice' ? 'Invoice' : 'Quotation'} updated`)
      } else {
        const created = await insertDocument(tenant.id, branch?.id, user?.id, {
          ...payload,
          docType,
          docNumber: generateDocNumber(docType === 'invoice' ? 'INV' : 'QUO'),
        })
        setDocuments((prev) => [created, ...prev])
        toast.success(`${docType === 'invoice' ? 'Invoice' : 'Quotation'} created`)
      }
      setShowForm(false)
    } catch (err) {
      toast.error(err.message || 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (doc) => {
    const prev = documents
    setDocuments((d) => d.map((x) => x.id === doc.id ? { ...x, status: 'cancelled' } : x))
    try {
      await cancelDocument(doc.id)
      toast.success('Cancelled')
    } catch (err) {
      toast.error(err.message || 'Failed to delete')
      setDocuments(prev)
    }
  }

  const handleConvert = async (doc) => {
    try {
      const invoice = await convertQuotationToInvoice(doc, generateDocNumber('INV'), user?.id)
      setDocuments((prev) => [invoice, ...prev.map((d) => d.id === doc.id ? { ...d, status: 'accepted', converted_to_id: invoice.id } : d)])
      toast.success(`Converted to invoice ${invoice.doc_number}`)
    } catch (err) {
      toast.error(err.message || 'Failed to convert')
    }
  }

  // An invoice is fiscalised the first time it leaves 'draft' — that's the
  // tax point (issuance), same moment a POS sale fiscalises at checkout.
  // Once stamped, re-fiscalising is impossible (FDMS can't update a receipt;
  // corrections need a CreditNote), so the stamp doubles as the dedupe key.
  const canFiscalise = (doc) =>
    fiscal.isEnabled && fiscal.isRegistered &&
    doc.doc_type === 'invoice' && !doc.fiscalised_at &&
    doc.status !== 'draft' && doc.status !== 'cancelled'

  const handleFiscalise = async (doc, { quiet = false } = {}) => {
    try {
      const data = await fiscaliseDocument(doc, {
        tenantId: tenant.id,
        currency: tenant?.currency || 'USD',
        vatRate,
        username: user?.username || user?.name || null,
      })
      setDocuments((prev) => prev.map((d) => d.id === doc.id
        ? { ...d, fiscalised_at: new Date().toISOString(), fdms_receipt_global_no: data?.receiptGlobalNo ?? d.fdms_receipt_global_no, fiscal_qr_url: data?.receiptQrUrl || d.fiscal_qr_url }
        : d))
      if (data?.warning) {
        toast(`Invoice fiscalised locally, ZIMRA unreachable: ${data.warning}`, { duration: 6000 })
      } else if (!quiet) {
        toast.success(`Invoice ${doc.doc_number} fiscalised with ZIMRA`)
      }
    } catch (err) {
      // Non-blocking like the POS path — but loud, an unfiscalised invoice
      // is a compliance gap the user needs to see.
      toast.error(`Fiscal submission failed for ${doc.doc_number}: ${err.message}`, { duration: 6000 })
    }
  }

  const handleStatusChange = async (doc, status) => {
    // 'cancelled' and 'paid' are ledger events, not edits — they go through
    // their own functions so payments get checked/recorded properly (the
    // document-status guard blocks a direct flip).
    if (status === 'cancelled') {
      try {
        await cancelDocument(doc.id)
        setDocuments((prev) => prev.map((d) => d.id === doc.id ? { ...d, status: 'cancelled' } : d))
      } catch (err) {
        toast.error(err.message || 'Failed to cancel')
      }
      return
    }
    if (status === 'paid') {
      setPayingDoc(doc)
      return
    }
    try {
      const updated = await updateDocument(doc.id, {
        ...doc, status,
        customerId: doc.customer_id, customerName: doc.customer_name,
        customerEmail: doc.customer_email, customerPhone: doc.customer_phone, customerAddress: doc.customer_address,
        subtotal: doc.subtotal, vatAmount: doc.vat_amount, vatEnabled: doc.vat_enabled, total: doc.total,
      })
      setDocuments((prev) => prev.map((d) => d.id === doc.id ? updated : d))
      // Leaving draft on an invoice = issued = fiscalised (fire-and-forget,
      // the status change itself must not wait on ZIMRA).
      if (canFiscalise({ ...doc, status })) handleFiscalise({ ...doc, status }, { quiet: true })
    } catch (err) {
      toast.error(err.message || 'Failed to update status')
    }
  }

  const handlePDF = async (doc) => {
    await generateDocumentPDF(doc, {
      name: receiptConfig.storeName || tenant?.name,
      address: receiptConfig.storeAddress,
      contacts: receiptConfig.storeContacts,
      tin: receiptConfig.tin,
      vatNumber: receiptConfig.vatNumber,
      logoUrl: receiptConfig.logoUrl,
      bankDetails: receiptConfig.bankDetails,
    }, tenant?.currency, tenant?.whitelabel?.enabled ? tenant.whitelabel.primary_color : null)
  }

  const { subtotal: formSubtotal, vatAmount: formVat, total: formTotal } = computeTotals(
    form.items.filter((i) => i.description.trim() && i.qty > 0),
    form.vatEnabled,
  )

  // Invoicing/Quotations themselves are a core POS feature, free for every
  // tenant, no add-on gate. Partial-payment tracking (Record Payment /
  // Statements) is the advanced, bookkeeping-tier layer on top of this same
  // page, gated behind Accounting & ERP: basic tenants get a plain manual
  // status flip (including 'paid'), subscribers get real payment tracking.
  const accountingErpActive = tenant?.features?.accounting_erp === true

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">{standalone ? 'Quotations & Invoices' : 'Invoicing'}</h1>
          <p className="text-sm text-slate-500">{standalone ? 'Estimate a job before work, then invoice it when it\'s done' : 'Quotations and invoices for your customers'}</p>
        </div>
        <div className="flex gap-2">
          <button onClick={loadDocuments} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <Button onClick={openCreate}>
            <Plus className="h-4 w-4" /> New {docType === 'invoice' ? 'Invoice' : 'Quotation'}
          </Button>
        </div>
      </div>

      {/* Nudge to add a logo right here, instead of only inside Settings >
          Receipts Config -- most vendors setting up their first quote never
          think to look there first. */}
      {role === 'vendor' && !receiptConfig.logoUrl && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-dashed border-brand-300 bg-brand-50 px-4 py-3 dark:border-brand-700/50 dark:bg-brand-950/20">
          <p className="text-sm text-brand-800 dark:text-brand-300">
            <b>Add your logo</b>, it'll print on every quote and invoice you send.
          </p>
          <label className="inline-flex flex-shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">
            {uploadingLogo ? 'Uploading…' : 'Upload Logo'}
            <input type="file" accept="image/*" onChange={handleQuickLogoUpload} disabled={uploadingLogo} className="hidden" />
          </label>
        </div>
      )}

      {/* Type tabs, standalone (Workshop) mode shows these too: job cards
          can now produce real invoices (JobCards.jsx -> "Invoice"), which
          need somewhere to be viewed/printed/paid. */}
      <div className="mb-4 inline-flex overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
        <button
          onClick={() => setDocType('quotation')}
          className={`flex items-center gap-1.5 px-4 py-2 text-sm font-semibold transition-colors ${docType === 'quotation' ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-400 dark:hover:bg-slate-800'}`}
        >
          <FileText className="h-4 w-4" /> Quotations
        </button>
        <button
          onClick={() => setDocType('invoice')}
          className={`flex items-center gap-1.5 px-4 py-2 text-sm font-semibold transition-colors ${docType === 'invoice' ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-400 dark:hover:bg-slate-800'}`}
        >
          <Receipt className="h-4 w-4" /> Invoices
        </button>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-sm text-slate-400">
            <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            No {docType === 'invoice' ? 'invoices' : 'quotations'} yet, click "New {docType === 'invoice' ? 'Invoice' : 'Quotation'}" to create one.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
                  {['No.', 'Customer', 'Date', 'Total', 'Status', 'Actions'].map((h) => (
                    <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase text-slate-500">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((doc) => (
                  <motion.tr key={doc.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="border-b border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50">
                    <td className="px-4 py-3 text-sm font-medium text-slate-900 dark:text-white">
                      {doc.doc_number}
                      {doc.converted_to_id && <span className="ml-1.5 text-xs text-slate-400">→ invoiced</span>}
                      {doc.fiscalised_at && (
                        <span className="ml-1.5 rounded-full bg-green-100 px-1.5 py-0.5 text-[10px] font-bold text-green-700 dark:bg-green-900/40 dark:text-green-400" title={`ZIMRA receipt #${doc.fdms_receipt_global_no ?? '—'}`}>
                          fiscal
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{doc.customer_name}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 dark:text-slate-400">{formatDate(doc.created_at)}</td>
                    <td className="px-4 py-3 text-sm font-semibold text-slate-900 dark:text-white">{fmt(doc.total)}</td>
                    <td className="px-4 py-3">
                      {accountingErpActive && doc.doc_type === 'invoice' && doc.status === 'paid' ? (
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_COLORS.paid}`}>paid</span>
                      ) : (
                        <select
                          value={doc.status}
                          onChange={(e) => handleStatusChange(doc, e.target.value)}
                          className={`rounded-full border-0 px-2.5 py-0.5 text-xs font-bold ${STATUS_COLORS[doc.status] || STATUS_COLORS.draft}`}
                        >
                          {(doc.doc_type === 'invoice'
                            ? (accountingErpActive ? ['draft', 'sent', 'cancelled'] : ['draft', 'sent', 'paid', 'cancelled'])
                            : ['draft', 'sent', 'accepted', 'cancelled']
                          ).map((s) => (
                            <option key={s} value={s}>{s}</option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        {accountingErpActive && doc.doc_type === 'invoice' && doc.status !== 'cancelled' && (
                          <button onClick={() => setPayingDoc(doc)} className="rounded-lg p-1.5 text-green-600 hover:bg-green-50 dark:text-green-400 dark:hover:bg-green-950/40" title="Record / view payments">
                            <DollarSign className="h-4 w-4" />
                          </button>
                        )}
                        {canFiscalise(doc) && (
                          <button onClick={() => handleFiscalise(doc)} className="rounded-lg p-1.5 text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/40" title="Fiscalise with ZIMRA">
                            <Landmark className="h-4 w-4" />
                          </button>
                        )}
                        <button onClick={() => openEdit(doc)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800" title="Edit">
                          <FileText className="h-4 w-4" />
                        </button>
                        <button onClick={() => handlePDF(doc)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800" title="Download PDF">
                          <Download className="h-4 w-4" />
                        </button>
                        {doc.doc_type === 'quotation' && !doc.converted_to_id && (
                          <button onClick={() => handleConvert(doc)} className="rounded-lg p-1.5 text-brand-500 hover:bg-brand-50 dark:hover:bg-brand-950" title="Convert to Invoice">
                            <ArrowRightLeft className="h-4 w-4" />
                          </button>
                        )}
                        {standalone && doc.doc_type === 'quotation' && doc.status === 'accepted' && (
                          <button
                            onClick={() => navigate('/app/job-cards', { state: { fromQuotation: doc } })}
                            className="rounded-lg p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950"
                            title="Create Job Card from this quotation"
                          >
                            <Wrench className="h-4 w-4" />
                          </button>
                        )}
                        <button onClick={() => handleDelete(doc)} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950" title="Delete">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </motion.tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create/Edit Modal */}
      <Modal isOpen={showForm} onClose={() => setShowForm(false)} title={`${editing ? 'Edit' : 'New'} ${docType === 'invoice' ? 'Invoice' : 'Quotation'}`}>
        <form onSubmit={handleSave} className="space-y-4">
          {customers.length > 0 && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Saved Customer</label>
              <select
                value={selectedCustomerId}
                onChange={(e) => selectCustomer(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                <option value="">Type new customer details below…</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` ${c.phone}` : ''}</option>)}
              </select>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Customer Name *</label>
              <input type="text" value={form.customerName} onChange={(e) => setForm((f) => ({ ...f, customerName: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" required />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Email</label>
              <input type="email" value={form.customerEmail} onChange={(e) => setForm((f) => ({ ...f, customerEmail: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Phone</label>
              <input type="text" value={form.customerPhone} onChange={(e) => setForm((f) => ({ ...f, customerPhone: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">{docType === 'invoice' ? 'Due Date' : 'Valid Until'}</label>
              <DateInput
                value={docType === 'invoice' ? form.dueDate : form.validUntil}
                onChange={(e) => setForm((f) => ({ ...f, [docType === 'invoice' ? 'dueDate' : 'validUntil']: e.target.value }))}
              />
              {docType === 'invoice' && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {CREDIT_TERMS.map((t) => (
                    <button
                      type="button"
                      key={t.label}
                      onClick={() => setForm((f) => ({ ...f, dueDate: addDaysISO(t.days) }))}
                      className="rounded-full border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-500 transition-colors hover:border-brand-300 hover:text-brand-600 dark:border-slate-700 dark:text-slate-400 dark:hover:border-brand-700 dark:hover:text-brand-400"
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Address</label>
            <input type="text" value={form.customerAddress} onChange={(e) => setForm((f) => ({ ...f, customerAddress: e.target.value }))} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-sm font-medium text-slate-700 dark:text-slate-300">Line Items</label>
              <button type="button" onClick={addItem} className="text-xs font-semibold text-brand-600 hover:underline">+ Add Item</button>
            </div>
            <div className="mb-1 hidden grid-cols-12 gap-2 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400 sm:grid">
              <span className="col-span-3">Description</span>
              <span className="col-span-2">Qty</span>
              <span className="col-span-2">Unit Price</span>
              <span className="col-span-2">Disc %</span>
              <span className="col-span-2">Total</span>
            </div>
            <div className="space-y-2">
              {form.items.map((item, i) => {
                const lineTotal = (Number(item.qty) || 0) * (Number(item.unit_price) || 0) * (1 - (item.discount_pct || 0) / 100)
                return (
                <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-12 sm:items-start">
                  <div className="relative col-span-2 sm:col-span-3">
                    <input
                      type="text" placeholder="Description, type an SKU or product name" value={item.description}
                      onChange={(e) => { updateItem(i, 'description', e.target.value); setAutocompleteRow(i) }}
                      onFocus={() => setAutocompleteRow(i)}
                      onBlur={() => setTimeout(() => setAutocompleteRow((r) => (r === i ? null : r)), 150)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    />
                    {autocompleteRow === i && productMatches(item.description).length > 0 && (
                      <div className="absolute left-0 right-0 top-full z-10 mt-1 max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800">
                        {productMatches(item.description).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onMouseDown={() => pickProduct(i, p)}
                            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-700"
                          >
                            <span className="truncate text-slate-700 dark:text-slate-200">{p.name}{p.sku ? ` (${p.sku})` : ''}</span>
                            <span className="flex-shrink-0 font-semibold text-slate-500">{fmt(p.price)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="col-span-1 flex flex-col gap-0.5 sm:col-span-2">
                    {item.is_service ? (
                      <span className="flex h-[38px] items-center justify-center text-[10px] font-semibold uppercase text-slate-400" title="Service line, quantity doesn't apply">Service</span>
                    ) : (
                      // type="text" + inputMode="decimal": type="number"
                      // renders up/down spinner arrows (which also fight
                      // manual typing in cramped fields); the numeric
                      // keyboard still appears on phones/tablets.
                      <input
                        type="text" inputMode="decimal" placeholder="Qty" value={item.qty}
                        onChange={(e) => { const v = e.target.value; if (/^\d*\.?\d*$/.test(v)) updateItem(i, 'qty', v) }}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                      />
                    )}
                    <label className="flex items-center justify-center gap-1 text-[9px] text-slate-400">
                      <input type="checkbox" checked={item.is_service} onChange={() => toggleService(i)} className="h-3 w-3 rounded border-slate-300" /> Service
                    </label>
                  </div>
                  <input
                    type="text" inputMode="decimal" placeholder="Price" value={item.unit_price}
                    onChange={(e) => { const v = e.target.value; if (/^\d*\.?\d*$/.test(v)) updateItem(i, 'unit_price', v) }}
                    className="col-span-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white sm:col-span-2"
                  />
                  <input
                    type="text" inputMode="decimal" placeholder="Disc %" value={item.discount_pct}
                    onChange={(e) => { const v = e.target.value; if (/^\d*\.?\d*$/.test(v) && Number(v) <= 100) updateItem(i, 'discount_pct', v) }}
                    className="col-span-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white sm:col-span-2"
                  />
                  <div className="col-span-1 flex items-center rounded-lg bg-slate-50 px-2 py-1.5 text-sm font-semibold text-slate-700 dark:bg-slate-800/60 dark:text-slate-300 sm:col-span-2">
                    {fmt(lineTotal)}
                  </div>
                  <button type="button" onClick={() => removeItem(i)} className="col-span-2 flex items-center justify-center gap-1.5 rounded-lg py-1 text-xs font-medium text-slate-400 hover:text-red-500 sm:col-span-1 sm:py-0">
                    <X className="h-4 w-4" /> <span className="sm:hidden">Remove line</span>
                  </button>
                </div>
                )
              })}
            </div>
          </div>

          <div className="space-y-1 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
            {vatActive && (
              <label className="mb-1 flex items-center gap-2 text-xs font-semibold text-slate-500">
                <input
                  type="checkbox"
                  checked={form.vatEnabled}
                  onChange={(e) => setForm((f) => ({ ...f, vatEnabled: e.target.checked }))}
                  className="h-3.5 w-3.5 rounded border-slate-300"
                />
                Charge VAT on this {docType === 'invoice' ? 'invoice' : 'quotation'}
              </label>
            )}
            <div className="flex justify-between text-slate-500"><span>Subtotal{form.vatEnabled ? ' (ex VAT)' : ''}</span><span>{fmt(formSubtotal)}</span></div>
            {form.vatEnabled && <div className="flex justify-between text-slate-500"><span>VAT {vatRate}%</span><span>{fmt(formVat)}</span></div>}
            <div className="flex justify-between border-t border-slate-200 pt-1 font-bold text-slate-900 dark:border-slate-700 dark:text-white"><span>Total</span><span>{fmt(formTotal)}</span></div>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Notes</label>
            <textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} rows={2} className="w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" type="button" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save Changes' : 'Create'}</Button>
          </div>
        </form>
      </Modal>

      {payingDoc && (
        <RecordPaymentModal
          doc={payingDoc}
          currency={tenant?.currency}
          onClose={() => setPayingDoc(null)}
          onPaid={loadDocuments}
        />
      )}
    </div>
  )
}
