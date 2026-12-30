import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const net = vi.hoisted(() => ({ fetch: null }))
vi.mock('@/lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  return {
    supabase: createClient('http://till.test', 'anon-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (...args) => net.fetch(...args) },
    }),
  }
})

import { saveCheckout } from './db'
import { isNetworkError } from './authRetry'

const sale = {
  tenantId: 't1', cartItems: [{ id: 'p1', name: 'Bread', price: 1, quantity: 1 }],
  subtotal: 1, tax: 0, total: 1, clientRef: 'ref-1', receiptNo: 'R1',
}
const failure = () => saveCheckout(sale).then(() => null, (err) => err)
const rejectWith = (body) => async () => new Response(JSON.stringify(body), { status: 400, headers: { 'Content-Type': 'application/json' } })

// POS.jsx saves a sale to the offline queue only when isNetworkError(err) is
// true, so these pin which checkout failures count as "the internet dropped".
describe('checkout when the connection fails', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it.each(['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'])(
    'queues the sale when the browser reports "%s"', async (message) => {
      net.fetch = async () => { throw new TypeError(message) }
      expect(isNetworkError(await failure())).toBe(true)
    })

  it('queues the sale when the connection hangs without ever failing', async () => {
    vi.useFakeTimers()
    net.fetch = () => new Promise(() => {})
    const pending = failure()
    await vi.advanceTimersByTimeAsync(20000)
    expect(isNetworkError(await pending)).toBe(true)
  })

  it('does not queue a sale the server rejected', async () => {
    net.fetch = rejectWith({ code: 'P0001', message: 'Insufficient stock for Bread' })
    const err = await failure()
    expect(err.message).toMatch(/Insufficient stock/)
    expect(isNetworkError(err)).toBe(false)
  })

  it('still hides internal server errors from the cashier', async () => {
    net.fetch = rejectWith({ code: 'PGRST202', message: 'Could not find the function public.process_checkout' })
    const err = await failure()
    expect(err.message).toMatch(/^Checkout failed/)
    expect(isNetworkError(err)).toBe(false)
  })
})
