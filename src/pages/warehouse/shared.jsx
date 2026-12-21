import { STATUS_CLS } from './helpers'

export function StatusBadge({ value }) {
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${STATUS_CLS[value] || 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'}`}>
      {(value || '').replace(/_/g, ' ')}
    </span>
  )
}

export function Th({ children, right }) {
  return <th className={`px-4 py-3 ${right ? 'text-right' : 'text-left'}`}>{children}</th>
}

export function EmptyRow({ cols, icon: Icon, title, hint }) {
  return (
    <tr><td colSpan={cols} className="py-16 text-center">
      {Icon && <Icon className="mx-auto mb-3 h-10 w-10 text-slate-300 dark:text-slate-700" />}
      <p className="text-sm font-medium text-slate-500">{title}</p>
      {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
    </td></tr>
  )
}
