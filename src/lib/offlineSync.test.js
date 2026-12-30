import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ queue: [], receiveStock: null, saveCheckout: null }))
vi.mock('@/db', () => ({
  db: { syncQueue: { update: async (id, patch) => Object.assign(h.queue.find((i) => i.id === id), patch) } },
  addToSyncQueue: vi.fn(),
  getSyncQueueItems: async () => h.queue.filter((i) => !i.failed),
  removeSyncQueueItem: async (id) => { h.queue = h.queue.filter((i) => i.id !== id) },
  markSyncItemFailed: async (id) => { h.queue.find((i) => i.id === id).failed = 1 },
}))
vi.mock('@/lib/db', () => ({
  receiveStock: (...a) => h.receiveStock(...a), saveCheckout: (...a) => h.saveCheckout(...a),
  fetchProducts: vi.fn(), insertProduct: vi.fn(), updateProduct: vi.fn(), adjustStockByDelta: vi.fn(), transferStock: vi.fn(),
  requestStockTransfer: vi.fn(), requestVoid: vi.fn(), requestReturn: vi.fn(), recordStockTakeCount: vi.fn(),
}))

import { processSyncQueue } from './offlineSync'

describe('processSyncQueue', () => {
  beforeEach(() => { h.queue = [] })

  it('never posts the same item twice when drains overlap', async () => {
    h.queue = [{ id: 1, table_name: 'receive_stock', data: { qty: 5 } }]
    h.receiveStock = vi.fn(() => new Promise((r) => setTimeout(r, 20)))
    await Promise.all([processSyncQueue(), processSyncQueue()])
    expect(h.receiveStock).toHaveBeenCalledTimes(1)
    expect(h.queue).toEqual([])
  })

  it('keeps every sale queued while offline, then syncs them all', async () => {
    h.queue = [1, 2, 3, 4, 5].map((id) => ({ id, table_name: 'checkout', data: {} }))
    h.saveCheckout = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    await processSyncQueue()
    expect(h.saveCheckout).toHaveBeenCalledTimes(3)
    expect(h.queue).toHaveLength(5)
    h.saveCheckout = vi.fn(async () => ({}))
    expect((await processSyncQueue()).synced).toBe(5)
    expect(h.queue).toEqual([])
  })

  it('does not let one sale that always times out block the ones behind it', async () => {
    h.queue = [1, 2].map((id) => ({ id, table_name: 'checkout', data: { id } }))
    h.saveCheckout = async ({ id }) => { if (id === 1) throw new Error('Checkout timed out') }
    expect(await processSyncQueue()).toMatchObject({ synced: 1, retried: 1 })
    expect(h.queue.map((i) => i.id)).toEqual([1])
  })

  it('does not let one rejected sale block the ones behind it', async () => {
    h.queue = [1, 2].map((id) => ({ id, table_name: 'checkout', data: { id } }))
    h.saveCheckout = async ({ id }) => { if (id === 1) throw new Error('Insufficient stock for Bread') }
    expect(await processSyncQueue()).toMatchObject({ synced: 1, permanentlyFailed: 1 })
  })
})
