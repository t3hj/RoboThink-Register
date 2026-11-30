import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CentreProvider, useCentres } from '../src/lib/centres'

type Row = Record<string, unknown>
type Filter = { method: string; column: string; value: unknown }
const backend = vi.hoisted(() => ({
  user: { id: 'user-1' } as { id: string } | null,
  profile: null as { id: string; role: string } | null,
  brand: 'robothink' as string,
  centres: [
    { id: 'a', name: 'Centre A', brand: 'robothink', active: true },
    { id: 'b', name: 'Centre B', brand: 'robothink', active: true },
    { id: 'c', name: 'Centre C', brand: 'creative_iq', active: true },
  ] as Row[],
  assignments: [{ staff_id: 'profile-1', centre_id: 'a', created_at: '2026-01-01' }] as Row[],
  calls: [] as { table: string; filters: Filter[] }[],
}))

vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ user: backend.user, profile: backend.profile, role: backend.profile?.role ?? null }) }))
vi.mock('../src/lib/brand', () => ({ useBrand: () => ({ activeBrand: backend.brand }) }))
vi.mock('../src/lib/supabaseClient', () => ({ supabase: { from: (table: string) => {
  const filters: Filter[] = []
  const query: Record<string, unknown> = {
    select: () => query,
    order: () => query,
    eq: (column: string, value: unknown) => { filters.push({ method: 'eq', column, value }); return query },
    then: async (resolve: (value: unknown) => unknown) => {
      backend.calls.push({ table, filters: [...filters] })
      const rows = table === 'centres' ? backend.centres : backend.assignments
      const data = rows.filter((row) => filters.every(({ column, value }) => row[column] === value))
      return resolve({ data, error: null })
    },
  }
  return query
} } }))

let seen: ReturnType<typeof useCentres> | null = null
function Consumer() { seen = useCentres(); return null }

let renderer: ReactTestRenderer
async function mount() { await act(async () => { renderer = create(<CentreProvider><Consumer /></CentreProvider>) }) }
async function rerender() { await act(async () => { renderer.update(<CentreProvider><Consumer /></CentreProvider>) }) }

beforeEach(() => {
  backend.user = { id: 'user-1' }
  backend.profile = null
  backend.brand = 'robothink'
  backend.calls = []
  seen = null
})
afterEach(async () => { if (renderer) await act(async () => renderer.unmount()) })

const callsTo = (table: string) => backend.calls.filter((call) => call.table === table)

describe('centre boot order', () => {
  it('loads the centres list before the profile arrives, and waits for the profile for assignments', async () => {
    await mount()
    expect(callsTo('centres')).toHaveLength(1)
    expect(callsTo('centres')[0].filters).toContainEqual({ method: 'eq', column: 'brand', value: 'robothink' })
    expect(callsTo('staff_centres')).toHaveLength(0)
    expect(seen!.centres).toHaveLength(2)
    expect(seen!.assignedCentres).toHaveLength(0)
  })

  it('fetches assignments once the profile arrives without refetching the centres list', async () => {
    await mount()
    backend.profile = { id: 'profile-1', role: 'instructor' }
    await rerender()
    expect(callsTo('staff_centres')).toHaveLength(1)
    expect(callsTo('staff_centres')[0].filters).toContainEqual({ method: 'eq', column: 'staff_id', value: 'profile-1' })
    expect(callsTo('centres')).toHaveLength(1)
    expect(seen!.loading).toBe(false)
    expect(seen!.error).toBeNull()
    expect(seen!.selectedCentreId).toBe('a')
  })

  it('refetches only the centres list when the brand changes', async () => {
    await mount()
    backend.profile = { id: 'profile-1', role: 'instructor' }
    await rerender()
    backend.brand = 'creative_iq'
    await rerender()
    expect(callsTo('centres')).toHaveLength(2)
    expect(callsTo('centres')[1].filters).toContainEqual({ method: 'eq', column: 'brand', value: 'creative_iq' })
    expect(callsTo('staff_centres')).toHaveLength(1)
    expect(seen!.centres).toHaveLength(1)
    expect(seen!.centres[0].id).toBe('c')
    expect(seen!.selectedCentreId).toBeNull()
  })

  it('clears everything on sign-out without issuing new reads', async () => {
    await mount()
    backend.profile = { id: 'profile-1', role: 'instructor' }
    await rerender()
    const callCount = backend.calls.length
    backend.user = null
    backend.profile = null
    await rerender()
    expect(backend.calls.length).toBe(callCount)
    expect(seen!.centres).toHaveLength(0)
    expect(seen!.assignedCentres).toHaveLength(0)
    expect(seen!.loading).toBe(false)
  })
})
