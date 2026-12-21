import { useState, useEffect } from 'react'
import { useAuthStore } from '@/stores/authStore'
import { loadWithOfflineCache } from '@/lib/offlineCache'
import toast from 'react-hot-toast'

export const inp = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white'

export const STATUS_CLS = {
  active:    'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  available: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  pass:      'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  credited:  'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  resolved:  'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  delivered: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  completed: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  attention: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',
  claimed:   'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  in_service:'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  in_use:    'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  staged:    'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  loaded:    'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  dispatched:'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  fail:      'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  downed:    'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  damaged:   'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  cancelled: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
  retired:   'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
  inactive:  'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
  draft:     'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
  recorded:  'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
  with_customer: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
}

export const theadCls = 'border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-900/50'
export const cardCls  = 'rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
export const rowCls   = 'border-b border-slate-100 dark:border-slate-800'

// Shared load/reload for warehouse registers -- same offline-cache
// pattern every other page uses.
export function useWhTable(key, fetchFn) {
  const { tenant } = useAuthStore()
  const [rows, setRows]       = useState([])
  const [loading, setLoading] = useState(false)

  const load = () => {
    if (!tenant?.id) return
    loadWithOfflineCache(key, () => fetchFn(tenant.id), {
      onData: setRows,
      onError: () => toast.error('Failed to load'),
      onLoadingChange: setLoading,
    })
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [tenant?.id])
  return { rows, loading, reload: load, setRows }
}
