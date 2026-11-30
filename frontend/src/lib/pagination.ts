/** Read every page, including when the server caps pages below our request.
 * Callers must supply a stable, unique order (normally order('id')).
 * Discard partial results on failure so callers cannot mistake them for complete data.
 */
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
      const { data, error } = await makeQuery().range(rows.length, rows.length + 499)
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
 * concatenating the rows. Keeps any single request under the URL-length /
 * oversized-request limits that silently truncate unbatched `.in()` filters
 * on large centres. Returns the first error (with no partial data) and the
 * summed exact count when the query asked for one. Issues no queries for an
 * empty id list. */
export async function queryInBatches<T>(
  ids: string[],
  runBatch: (batch: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null; count?: number | null }>,
): Promise<BatchResult<T>> {
  const rows: T[] = []
  let totalCount: number | null = null
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const batch = ids.slice(offset, offset + BATCH_SIZE)
    const { data, error, count } = await runBatch(batch)
    if (error) return { data: null, error, count: null }
    rows.push(...(data ?? []))
    if (typeof count === 'number') totalCount = (totalCount ?? 0) + count
  }
  return { data: rows, error: null, count: totalCount }
}
