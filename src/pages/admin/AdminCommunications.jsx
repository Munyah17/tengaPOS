import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Mail, Send, Inbox, Settings, RefreshCw, CheckCircle, XCircle, Loader,
  MessageSquare, Smartphone, Eye, EyeOff, Trash2, Reply, Radio,
} from 'lucide-react'
import Modal from '@/components/common/Modal'
import Button from '@/components/common/Button'
import { supabase } from '@/lib/supabase'
import toast from 'react-hot-toast'

// ─── Secret fields the Communications hub manages in platform_secrets ───
// Values are write-only from the browser (set_platform_secret RPC);
// configured state comes back as names only.
const EMAIL_FIELDS = [
  { name: 'smtp_host', label: 'SMTP host (sending)', placeholder: 'mail.tengapos.co.zw' },
  { name: 'smtp_port', label: 'SMTP port', placeholder: '587' },
  { name: 'smtp_user', label: 'SMTP user', placeholder: 'noreply@tengapos.co.zw' },
  { name: 'smtp_pass', label: 'SMTP password', secret: true },
  { name: 'smtp_from', label: 'From address', placeholder: 'noreply@tengapos.co.zw' },
  { name: 'smtp_security', label: 'SMTP security', placeholder: 'auto', hint: "auto = SSL on 465, STARTTLS otherwise · 'ssl' forces implicit TLS · 'starttls' forces the upgrade path" },
  { name: 'imap_host', label: 'IMAP host (receiving)', placeholder: 'mail.tengapos.co.zw' },
  { name: 'imap_port', label: 'IMAP port', placeholder: '993' },
  { name: 'imap_user', label: 'IMAP user', placeholder: 'support@tengapos.co.zw' },
  { name: 'imap_pass', label: 'IMAP password', secret: true },
  { name: 'pop3_host', label: 'POP3 host (receiving, optional)', placeholder: 'mail.tengapos.co.zw', hint: 'Used INSTEAD of IMAP when set, for POP3-only mailboxes. User/pass fall back to the IMAP ones when left blank.' },
  { name: 'pop3_port', label: 'POP3 port', placeholder: '995' },
  { name: 'pop3_user', label: 'POP3 user (optional)', placeholder: 'support@tengapos.co.zw' },
  { name: 'pop3_pass', label: 'POP3 password (optional)', secret: true },
  { name: 'inbound_email_secret', label: 'Webhook secret', secret: true, hint: 'For push providers: .../inbound-email?key=<secret>' },
]
const WA_FIELDS = [
  { name: 'whatsapp_access_token', label: 'Access token', secret: true },
  { name: 'whatsapp_phone_number_id', label: 'Phone number ID', placeholder: '1234567890' },
  { name: 'whatsapp_template_support_ticket_admin', label: 'Ticket alert template', placeholder: 'support_ticket_admin' },
  { name: 'whatsapp_template_trial_reminder', label: 'Trial reminder template', placeholder: 'trial_reminder' },
]
const SMS_FIELDS = [
  { name: 'sms_api_url', label: 'API URL', placeholder: 'https://sms.provider.com/send' },
  { name: 'sms_api_key', label: 'API key', secret: true },
  { name: 'sms_sender_id', label: 'Sender ID', placeholder: 'tengaPOS' },
]

const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : '—')

function SecretField({ field, configured, onSave, onDelete }) {
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [show, setShow] = useState(false)
  return (
    <div>
      <label className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
        <span>{field.label}</span>
        {configured && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">configured</span>}
      </label>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <input
            type={field.secret && !show ? 'password' : 'text'}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={configured ? '••••••••' : field.placeholder || ''}
            className="input w-full pr-9"
          />
          {field.secret && (
            <button type="button" onClick={() => setShow(!show)} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
              {show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          )}
        </div>
        <Button
          size="sm"
          disabled={!value.trim() || saving}
          onClick={async () => {
            setSaving(true)
            try {
              await onSave(field.name, value.trim())
              setValue('')
            } finally {
              setSaving(false)
            }
          }}
        >
          {saving ? <Loader size={14} className="animate-spin" /> : 'Save'}
        </Button>
        {configured && (
          <button
            type="button"
            title="Remove secret"
            onClick={() => onDelete(field.name)}
            className="rounded-lg border border-red-200 p-2 text-red-500 hover:bg-red-50 dark:border-red-900/40 dark:hover:bg-red-900/20"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
      {field.hint && <p className="mt-1 text-[11px] text-slate-400">{field.hint}</p>}
    </div>
  )
}

function ConfigCard({ icon: Icon, title, desc, fields, secretNames, onSave, onDelete, extra }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
      <div className="mb-4 flex items-start gap-3">
        <div className="rounded-xl bg-indigo-100 p-2.5 text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-300">
          <Icon size={20} />
        </div>
        <div>
          <h3 className="font-bold text-slate-900 dark:text-white">{title}</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">{desc}</p>
        </div>
      </div>
      <div className="space-y-3">
        {fields.map((f) => (
          <SecretField key={f.name} field={f} configured={secretNames.has(f.name)} onSave={onSave} onDelete={onDelete} />
        ))}
      </div>
      {extra}
    </div>
  )
}

export default function AdminCommunications() {
  const [tab, setTab] = useState('inbox')
  const [secretNames, setSecretNames] = useState(new Set())
  const [opsNotify, setOpsNotify] = useState({ whatsapp: '', sms: '' })

  // Inbox
  const [inbox, setInbox] = useState([])
  const [inboxLoading, setInboxLoading] = useState(true)
  const [imapSyncing, setImapSyncing] = useState(false)
  const [activeMail, setActiveMail] = useState(null)

  // Compose
  const [compose, setCompose] = useState({ to: '', subject: '', body: '' })
  const [sending, setSending] = useState(false)

  // Outbox
  const [outbox, setOutbox] = useState([])

  const loadSecrets = useCallback(async () => {
    const { data } = await supabase.rpc('platform_secret_names')
    setSecretNames(new Set(data || []))
  }, [])

  const loadInbox = useCallback(async () => {
    setInboxLoading(true)
    const { data } = await supabase.from('inbound_emails').select('*').order('received_at', { ascending: false }).limit(100)
    setInbox(data || [])
    setInboxLoading(false)
  }, [])

  const loadOutbox = useCallback(async () => {
    const { data } = await supabase.from('email_outbox').select('*').order('created_at', { ascending: false }).limit(100)
    setOutbox(data || [])
  }, [])

  const loadOps = useCallback(async () => {
    const { data } = await supabase.from('platform_settings').select('value').eq('key', 'ops_notify').maybeSingle()
    if (data?.value) setOpsNotify({ whatsapp: data.value.whatsapp || '', sms: data.value.sms || '' })
  }, [])

  useEffect(() => {
    const t = setTimeout(() => {
      loadSecrets()
      loadInbox()
      loadOutbox()
      loadOps()
    }, 0)
    return () => clearTimeout(t)
  }, [loadSecrets, loadInbox, loadOutbox, loadOps])

  const saveSecret = async (name, value) => {
    const { error } = await supabase.rpc('set_platform_secret', { p_name: name, p_value: value })
    if (error) return toast.error(error.message)
    toast.success('Saved — takes effect immediately, no redeploy')
    loadSecrets()
  }

  const deleteSecret = async (name) => {
    const { error } = await supabase.rpc('delete_platform_secret', { p_name: name })
    if (error) return toast.error(error.message)
    toast.success('Removed')
    loadSecrets()
  }

  const saveOpsNotify = async () => {
    const { error } = await supabase.from('platform_settings').upsert({
      key: 'ops_notify',
      value: { whatsapp: opsNotify.whatsapp.trim() || null, sms: opsNotify.sms.trim() || null },
    })
    if (error) return toast.error(error.message)
    toast.success('Ops notification numbers saved')
  }

  // ─── Inbox actions ───
  const syncImap = async () => {
    setImapSyncing(true)
    const { data, error } = await supabase.functions.invoke('email-inbox', { body: { action: 'list', limit: 50 } })
    setImapSyncing(false)
    if (error) return toast.error(error.message)
    if (data?.skipped) return toast.error(`${data.reason || 'Inbox not configured'} — set it under Channels`)
    if (data?.error) return toast.error(data.error)
    toast.success(`${data.messages?.length || 0} message(s) synced via ${(data.provider || 'imap').toUpperCase()}`)
    loadInbox()
  }

  const testImap = async () => {
    const { data, error } = await supabase.functions.invoke('email-inbox', { body: { action: 'test', protocol: 'imap' } })
    if (error) return toast.error(error.message)
    if (data?.ok) return toast.success('IMAP connection works')
    toast.error(data?.error || data?.reason || 'IMAP test failed')
  }

  const testPop3 = async () => {
    const { data, error } = await supabase.functions.invoke('email-inbox', { body: { action: 'test', protocol: 'pop3' } })
    if (error) return toast.error(error.message)
    if (data?.ok) return toast.success('POP3 connection works')
    toast.error(data?.error || data?.reason || 'POP3 test failed')
  }

  const openMail = async (mail) => {
    setActiveMail(mail)
    if (!mail.read_at) {
      await supabase.from('inbound_emails').update({ read_at: new Date().toISOString() }).eq('id', mail.id)
      loadInbox()
    }
    const fetchId = mail.message_id?.startsWith('uid:') ? mail.message_id.slice(4)
      : mail.message_id?.startsWith('pop3:') ? mail.message_id.slice(5)
      : null
    if (!mail.body_text && fetchId && (mail.provider === 'imap' || mail.provider === 'pop3')) {
      const { data } = await supabase.functions.invoke('email-inbox', { body: { action: 'read', uid: fetchId } })
      if (data?.body) {
        await supabase.from('inbound_emails').update({ body_text: data.body }).eq('id', mail.id)
        setActiveMail((m) => ({ ...m, body_text: data.body }))
      }
    }
  }

  // ─── Compose ───
  const sendMail = async () => {
    if (!compose.to || !compose.subject || !compose.body) return toast.error('Fill in to, subject and message')
    setSending(true)
    const { data, error } = await supabase.functions.invoke('send-tenant-email', {
      body: { mode: 'direct', ...compose },
    })
    setSending(false)
    if (error || !data?.sent) return toast.error(data?.error || error?.message || 'Send failed')
    toast.success(`Sent to ${compose.to}`)
    setCompose({ to: '', subject: '', body: '' })
    loadOutbox()
  }

  const testSmtp = async () => {
    const { data, error } = await supabase.functions.invoke('send-tenant-email', { body: { mode: 'smtp_test' } })
    if (error) return toast.error(error.message)
    if (data?.ok) return toast.success(`Test email sent to ${data.to}`)
    toast.error(data?.error || 'SMTP test failed')
  }

  const unread = useMemo(() => inbox.filter((m) => !m.read_at).length, [inbox])

  const TABS = [
    { key: 'inbox', label: `Inbox${unread ? ` (${unread})` : ''}`, icon: Inbox },
    { key: 'compose', label: 'Compose', icon: Send },
    { key: 'outbox', label: 'Sent log', icon: Mail },
    { key: 'channels', label: 'Channels', icon: Settings },
  ]

  return (
    <div className="p-6">
      <div className="mb-6 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Communications</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Email in and out, WhatsApp and SMS channel config — plug in credentials and it works, no redeploys.
          </p>
        </div>
        <Button variant="secondary" onClick={syncImap} disabled={imapSyncing}>
          {imapSyncing ? <Loader size={15} className="animate-spin" /> : <RefreshCw size={15} />}
          Sync inbox
        </Button>
      </div>

      <div className="mb-5 flex gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
              tab === t.key
                ? 'bg-white text-indigo-600 shadow-sm dark:bg-slate-700 dark:text-indigo-300'
                : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
            }`}
          >
            <t.icon size={15} />
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'inbox' && (
        <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          {inboxLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-slate-400"><Loader className="animate-spin" size={18} /> Loading…</div>
          ) : inbox.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-400">
              No received mail yet. Hit <b>Sync inbox</b> (IMAP) or point a mail provider's inbound route at the
              <code className="mx-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-700">inbound-email</code> webhook.
            </div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-400 dark:border-slate-700">
                  <th className="px-4 py-3">From</th>
                  <th className="px-4 py-3">Subject</th>
                  <th className="px-4 py-3">Received</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {inbox.map((m) => (
                  <tr
                    key={m.id}
                    onClick={() => openMail(m)}
                    className={`cursor-pointer border-b border-slate-100 hover:bg-slate-50 dark:border-slate-700/50 dark:hover:bg-slate-700/30 ${
                      !m.read_at ? 'font-semibold' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <td className="px-4 py-3 text-slate-800 dark:text-slate-200">{m.from_addr || '—'}</td>
                    <td className="px-4 py-3 text-slate-800 dark:text-slate-200">{m.subject || '(no subject)'}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{fmt(m.received_at)}</td>
                    <td className="px-4 py-3">
                      {!m.read_at && <span className="inline-block h-2 w-2 rounded-full bg-indigo-500" />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'compose' && (
        <div className="max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
          <div className="space-y-3">
            <input className="input w-full" placeholder="To" value={compose.to} onChange={(e) => setCompose({ ...compose, to: e.target.value })} />
            <input className="input w-full" placeholder="Subject" value={compose.subject} onChange={(e) => setCompose({ ...compose, subject: e.target.value })} />
            <textarea className="input w-full" rows={10} placeholder="Message…" value={compose.body} onChange={(e) => setCompose({ ...compose, body: e.target.value })} />
            <div className="flex justify-end">
              <Button onClick={sendMail} disabled={sending}>
                {sending ? <Loader size={15} className="animate-spin" /> : <Send size={15} />} Send
              </Button>
            </div>
          </div>
        </div>
      )}

      {tab === 'outbox' && (
        <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          {outbox.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-400">No email sends logged yet.</div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-400 dark:border-slate-700">
                  <th className="px-4 py-3">Queued</th>
                  <th className="px-4 py-3">Template</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Sent</th>
                  <th className="px-4 py-3">Error</th>
                </tr>
              </thead>
              <tbody>
                {outbox.map((r) => (
                  <tr key={r.id} className="border-b border-slate-100 dark:border-slate-700/50">
                    <td className="px-4 py-3 whitespace-nowrap text-slate-500 dark:text-slate-400">{fmt(r.created_at)}</td>
                    <td className="px-4 py-3 font-medium text-slate-800 dark:text-slate-200">{r.template}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${
                        r.status === 'sent' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                        : r.status === 'dead' ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                        : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                      }`}>
                        {r.status === 'sent' ? <CheckCircle size={11} /> : r.status === 'dead' ? <XCircle size={11} /> : <Loader size={11} />}
                        {r.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-500 dark:text-slate-400">{fmt(r.sent_at)}</td>
                    <td className="max-w-[220px] truncate px-4 py-3 text-xs text-red-500" title={r.last_error || ''}>{r.last_error || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'channels' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <ConfigCard
              icon={Mail}
              title="Email (SMTP + IMAP / POP3)"
              desc="Outbound + inbound mail on your own mailbox. Values typed here override server env config and take effect immediately. Test sends to the ops mailbox."
              fields={EMAIL_FIELDS}
              secretNames={secretNames}
              onSave={saveSecret}
              onDelete={deleteSecret}
              extra={
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" onClick={testSmtp}><Radio size={14} /> Test SMTP</Button>
                  <Button size="sm" variant="secondary" onClick={testImap}><Radio size={14} /> Test IMAP</Button>
                  <Button size="sm" variant="secondary" onClick={testPop3}><Radio size={14} /> Test POP3</Button>
                </div>
              }
            />
            <div className="space-y-6">
              <ConfigCard
                icon={MessageSquare}
                title="WhatsApp"
                desc="Meta Cloud API. Template names go live when Meta approves them."
                fields={WA_FIELDS}
                secretNames={secretNames}
                onSave={saveSecret}
                onDelete={deleteSecret}
              />
              <ConfigCard
                icon={Smartphone}
                title="SMS"
                desc="Generic JSON gateway: POST {to, from, message} with Bearer key."
                fields={SMS_FIELDS}
                secretNames={secretNames}
                onSave={saveSecret}
                onDelete={deleteSecret}
              />
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
            <h3 className="mb-1 font-bold text-slate-900 dark:text-white">Ops notification numbers</h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Where support-ticket alerts land on WhatsApp/SMS (email always goes to the ops mailbox).
            </p>
            <div className="grid max-w-xl grid-cols-1 gap-3 sm:grid-cols-2">
              <input className="input" placeholder="WhatsApp number (+263…)" value={opsNotify.whatsapp} onChange={(e) => setOpsNotify({ ...opsNotify, whatsapp: e.target.value })} />
              <input className="input" placeholder="SMS number (+263…)" value={opsNotify.sms} onChange={(e) => setOpsNotify({ ...opsNotify, sms: e.target.value })} />
            </div>
            <Button size="sm" className="mt-3" onClick={saveOpsNotify}>Save numbers</Button>
          </div>
        </div>
      )}

      {activeMail && (
        <Modal onClose={() => setActiveMail(null)} size="lg">
          <div className="mb-3 flex items-start justify-between gap-3">
            <div>
              <h3 className="font-bold text-slate-900 dark:text-white">{activeMail.subject || '(no subject)'}</h3>
              <p className="text-xs text-slate-500">
                From {activeMail.from_addr} · {fmt(activeMail.received_at)}
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setCompose({ to: activeMail.from_addr.match(/<(.+)>/)?.[1] || activeMail.from_addr, subject: `Re: ${activeMail.subject}`, body: '' })
                setActiveMail(null)
                setTab('compose')
              }}
            >
              <Reply size={14} /> Reply
            </Button>
          </div>
          <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-xl bg-slate-50 p-4 text-sm text-slate-700 dark:bg-slate-900 dark:text-slate-300">
            {activeMail.body_text || '(body not fetched — IMAP messages load on open)'}
          </pre>
        </Modal>
      )}
    </div>
  )
}
