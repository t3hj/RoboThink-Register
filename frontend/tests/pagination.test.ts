import { expect, it, vi } from 'vitest'
import { fetchAllRows, queryInBatches } from '../src/lib/pagination'

it('loads beyond 2,000 rows even when the server caps pages below the requested size', async () => {
  const rows = Array.from({ length: 2151 }, (_, id) => ({ id }))
  const range = vi.fn(async (from: number, to: number) => ({ data: rows.slice(from, Math.min(to + 1, from + 100)), error: null }))
  const result = await fetchAllRows(() => ({ range }))
  expect(result.data).toEqual(rows)
  expect(result.error).toBeNull()
  expect(range.mock.calls[1][0]).toBe(100)
})
it('discards partial data when a later page fails', async () => {
  const range = vi.fn().mockResolvedValueOnce({ data: [{ id: 1 }], error: null })
    .mockResolvedValueOnce({ data: null, error: { message: 'Connection lost' } })
  expect(await fetchAllRows(() => ({ range })))
    .toEqual({ data: null, error: { message: 'Connection lost' } })
})
it('turns a network exception into a recoverable read error', async () => {
  expect(await fetchAllRows(() => ({ range: () => Promise.reject(new Error('Offline')) })))
    .toEqual({ data: null, error: { message: 'Offline' } })
})

it('issues no queries for an empty id list', async () => {
  const runBatch = vi.fn(async (_batch: string[]) => ({ data: [{ id: 1 }], error: null }))
  expect(await queryInBatches([], runBatch)).toEqual({ data: [], error: null, count: null })
  expect(runBatch).not.toHaveBeenCalled()
})

it('splits large id lists into batches of 100 and concatenates the rows', async () => {
  const ids = Array.from({ length: 250 }, (_, index) => `id-${index}`)
  const runBatch = vi.fn(async (batch: string[]) => ({ data: batch.map((id) => ({ id })), error: null, count: batch.length }))
  const result = await queryInBatches(ids, runBatch)
  expect(runBatch.mock.calls.map((call) => (call[0] as string[]).length)).toEqual([100, 100, 50])
  expect(result.data).toHaveLength(250)
  expect(result.error).toBeNull()
  expect(result.count).toBe(250)
})

it('returns the first error without partial data', async () => {
  const ids = Array.from({ length: 150 }, (_, index) => `id-${index}`)
  const runBatch = vi.fn()
    .mockResolvedValueOnce({ data: [{ id: 'id-0' }], error: null })
    .mockResolvedValueOnce({ data: null, error: { message: 'Batch failed' } })
  expect(await queryInBatches(ids, runBatch)).toEqual({ data: null, error: { message: 'Batch failed' }, count: null })
  expect(runBatch).toHaveBeenCalledTimes(2)
})
