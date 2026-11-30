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

it('asks for 1,000-row pages', async () => {
  const rows = Array.from({ length: 1500 }, (_, id) => ({ id }))
  const range = vi.fn(async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }))
  const result = await fetchAllRows(() => ({ range }))
  expect(result.data).toEqual(rows)
  expect(range.mock.calls[0]).toEqual([0, 999])
  expect(range.mock.calls[1]).toEqual([1000, 1999])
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

it('starts every batch before waiting for any of them, and keeps rows in slice order', async () => {
  const ids = Array.from({ length: 250 }, (_, index) => `id-${index}`)
  const started: string[][] = []
  const resolvers: (() => void)[] = []
  const runBatch = vi.fn((batch: string[]) => new Promise<{ data: { id: string }[]; error: null }>((resolve) => {
    started.push(batch)
    resolvers.push(() => resolve({ data: batch.map((id) => ({ id })), error: null }))
  }))
  const pending = queryInBatches(ids, runBatch)
  await Promise.resolve()
  expect(started.map((batch) => batch.length)).toEqual([100, 100, 50])
  expect(resolvers).toHaveLength(3)
  // Resolve out of order: the last slice first.
  resolvers[2]()
  resolvers[0]()
  resolvers[1]()
  const result = await pending
  expect(result.data?.map((row) => row.id)).toEqual(ids)
  expect(result.error).toBeNull()
  expect(result.count).toBeNull()
})
