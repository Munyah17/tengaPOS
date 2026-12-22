// PostgREST caps every response at max_rows (1000 on this project) and
// silently drops the rest: no error, no flag. Any read whose rows get summed
// or exported has to page through, or a busy tenant's figures come out
// plausible but far too low (live incident, Dec 2026).
// Must not exceed the project's max_rows, or a capped page would look like
// the last one.
export const PAGE_SIZE = 1000

// Reads every row matched by buildQuery(), which must return a fresh,
// unordered query that selects `id`. Pages by id rather than by offset so a
// sale landing mid-read can't shift rows into being skipped or counted twice.
export async function fetchAllRows(buildQuery) {
  const rows = []
  let lastId = null
  for (;;) {
    let q = buildQuery().order('id').limit(PAGE_SIZE)
    if (lastId !== null) q = q.gt('id', lastId)
    const { data, error } = await q
    if (error) throw error
    for (const row of data) rows.push(row)
    if (data.length < PAGE_SIZE) return rows
    lastId = data[data.length - 1].id
  }
}
