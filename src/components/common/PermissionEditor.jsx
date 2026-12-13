import { useMemo, useState } from 'react'
import Modal from '@/components/common/Modal'
import Button from '@/components/common/Button'
import toast from 'react-hot-toast'

/**
 * Shared granular-permission picker. `groups` is PERMISSION_GROUPS or
 * ADMIN_PERMISSION_GROUPS from @/lib/permissions; `defaults` is the set
 * of permission keys implied by the member's current role (used when no
 * custom set is stored yet); `value` is the stored custom array or null.
 *
 * Toggling anything switches the member from "role defaults" to a custom
 * set — "Reset to role defaults" puts it back to NULL.
 */
export default function PermissionEditor({ member, groups, defaults, value, onSave, onClose }) {
  const initial = useMemo(
    () => new Set(Array.isArray(value) ? value : defaults),
    [value, defaults],
  )
  const [selected, setSelected] = useState(initial)
  const [saving, setSaving] = useState(false)
  const isCustom = Array.isArray(value)

  const toggle = (key) => setSelected((prev) => {
    const next = new Set(prev)
    next.has(key) ? next.delete(key) : next.add(key)
    return next
  })

  const toggleGroup = (perms) => {
    const allOn = perms.every((p) => selected.has(p.key))
    setSelected((prev) => {
      const next = new Set(prev)
      perms.forEach((p) => (allOn ? next.delete(p.key) : next.add(p.key)))
      return next
    })
  }

  const save = async (keysOrNull) => {
    setSaving(true)
    try {
      await onSave(keysOrNull === null ? null : Array.from(keysOrNull))
      toast.success(`Permissions saved for ${member.name}`)
      onClose()
    } catch (err) {
      toast.error(err.message || 'Failed to save permissions')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal isOpen={!!member} onClose={onClose} title={`Permissions — ${member?.name}`} size="lg">
      <p className="mb-4 text-sm text-slate-500">
        {isCustom
          ? 'Custom permissions are active for this account, the role default no longer applies.'
          : 'Currently using the role defaults below — ticking any box switches this account to a custom permission set.'}
      </p>
      <div className="mb-4 flex gap-2">
        <button
          type="button"
          onClick={() => save(null)}
          disabled={saving || !isCustom}
          className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          Reset to role defaults
        </button>
      </div>
      <div className="max-h-[60vh] space-y-5 overflow-y-auto pr-1">
        {groups.map((g) => (
          <div key={g.group}>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-widest text-slate-400">{g.group}</p>
              <button
                type="button"
                onClick={() => toggleGroup(g.perms)}
                className="text-xs font-semibold text-brand-600 hover:underline"
              >
                {g.perms.every((p) => selected.has(p.key)) ? 'Clear all' : 'Select all'}
              </button>
            </div>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {g.perms.map((p) => (
                <label
                  key={p.key}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/60"
                >
                  <input
                    type="checkbox"
                    checked={selected.has(p.key)}
                    onChange={() => toggle(p.key)}
                    className="h-4 w-4 rounded border-slate-300 text-brand-600"
                  />
                  <span className="text-slate-700 dark:text-slate-300">{p.label}</span>
                  {p.nav && (
                    <span className="ml-auto rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-slate-400 dark:bg-slate-800">
                      page
                    </span>
                  )}
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
        <p className="text-xs text-slate-400">{selected.size} permissions selected</p>
        <Button onClick={() => save(selected)} disabled={saving} variant="primary">
          {saving ? 'Saving…' : 'Save Permissions'}
        </Button>
      </div>
    </Modal>
  )
}
