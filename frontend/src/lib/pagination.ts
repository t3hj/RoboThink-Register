/** Read every page, including when the server caps pages below our request.
 * Callers must supply a stable, unique order (normally order('id')).
 * Discard partial results on failure so callers cannot mistake them for complete data.
 */
/** Rows per page. PostgREST's default cap is 1,000 rows; asking for that many
 * halves the round trips of a full-history scan (Reports, Register) versus
 * the old 500. The next offset always comes from the rows actually received,
 * so a server that caps below this still returns every row, just in more
 * pages — the "caps pages below our request" test covers exactly that. */
const PAGE_SIZE = 1000
interface PageResult<T> {
  data: T[] | null
  error: { message: string } | null
}
interface PageQuery<T> {
  range: (from: number, to: number) => PromiseLike<PageResult<T>>
}
export async function fetchAllRows<T>(makeQuery: () => PageQuery<T>): Promise<PageResult<T>> {
  const rows: T[] = []
  try {
    for (;;) {
      const { data, error } = await makeQuery().range(rows.length, rows.length + PAGE_SIZE - 1)
      if (error) return { data: null, error }
      if (!data?.length) return { data: rows, error: null }
      rows.push(...data)
    }
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : 'Unable to load all records' } }
  }
}

const BATCH_SIZE = 100

interface BatchResult<T> {
  data: T[] | null
  error: { message: string } | null
  count: number | null
}

/** Split a large id list into 100-id slices and run one query per slice,
 * concatenating the rows in slice order. Keeps any single request under the
 * URL-length / oversized-request limits that silently truncate unbatched
 * `.in()` filters on large centres. The slices are independent reads, so
 * they all start at once instead of waiting on each other; the returned
 * rows still follow slice order, and the first error (in slice order) is
 * returned with no partial data. Issues no queries for an empty id list. */
export async function queryInBatches<T>(
  ids: string[],
  runBatch: (batch: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null; count?: number | null }>,
): Promise<BatchResult<T>> {
  const batches: string[][] = []
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    batches.push(ids.slice(offset, offset + BATCH_SIZE))
  }
  if (batches.length === 0) return { data: [], error: null, count: null }
  const results = await Promise.all(batches.map((batch) => runBatch(batch)))
  for (const result of results) {
    if (result.error) return { data: null, error: result.error, count: null }
  }
  const rows: T[] = []
  let totalCount: number | null = null
  for (const result of results) {
    rows.push(...(result.data ?? []))
    if (typeof result.count === 'number') totalCount = (totalCount ?? 0) + result.count
  }
  return { data: rows, error: null, count: totalCount }
}
