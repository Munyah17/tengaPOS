import { describe, it, expect } from 'vitest'
import { fetchAllRows, PAGE_SIZE } from './pagedRead'

// Stand-in for a supabase-js query over an in-memory table, enforcing the
// same silent row cap PostgREST does.
function fakeTable(rows, { onRead, failOnRead } = {}) {
  let reads = 0
  return () => {
    let after = null, limit = Infinity
    const q = {
      order: () => q,
      limit: (n) => { limit = n; return q },
      gt: (_col, v) => { after = v; return q },
      then: (resolve) => {
        reads += 1
        if (reads === failOnRead) return resolve({ data: null, error: new Error('boom') })
        const data = rows.filter((r) => after === null || r.id > after)
          .sort((a, b) => a.id - b.id).slice(0, Math.min(limit, 1000))
        onRead?.(reads)
        return resolve({ data, error: null })
      },
    }
    return q
  }
}
const table = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, amount: 1 }))

describe('fetchAllRows', () => {
  it.each([0, 1, PAGE_SIZE - 1, PAGE_SIZE, PAGE_SIZE + 1, 4460])('returns all %i rows exactly once', async (n) => {
    const rows = await fetchAllRows(fakeTable(table(n)))
    expect(rows.length).toBe(n)
    expect(new Set(rows.map((r) => r.id)).size).toBe(n)
  })

  it('neither skips nor repeats rows when one is inserted mid-read', async () => {
    const rows = table(2500)
    const got = await fetchAllRows(fakeTable(rows, { onRead: (n) => { if (n === 1) rows.push({ id: 0.5, amount: 1 }) } }))
    expect(got.map((r) => r.id)).toEqual(table(2500).map((r) => r.id))
  })

  it('fails loudly instead of returning a partial result', async () => {
    await expect(fetchAllRows(fakeTable(table(2500), { failOnRead: 2 }))).rejects.toThrow('boom')
  })
})
