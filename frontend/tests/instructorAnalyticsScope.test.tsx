import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import InstructorAnalytics from '../src/pages/InstructorAnalytics'
import { StatCard } from '../src/components/ui'

type Row = Record<string, unknown>
type Filter = { method: string; column: string; value: unknown }
const backend = vi.hoisted(() => ({
  centreId: 'a' as string | null, loading: false, brand: 'robothink', isAllCentres: false,
  tables: {} as Record<string, Row[]>, calls: [] as { table: string; filters: Filter[] }[],
  delayedStudents: null as Promise<{ data: Row[]; error: null }> | null,
  failTable: null as string | null,
}))
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ role: 'admin', profile: { name: 'Test Staff' } }) }))
vi.mock('../src/lib/brand', () => ({ useBrand: () => ({ activeBrand: backend.brand }) }))
vi.mock('../src/lib/centres', () => ({ useCentres: () => ({ selectedCentreId: backend.centreId, selectedCentre: { name: `Centre ${backend.centreId}` }, isAllCentres: backend.isAllCentres, loading: backend.loading, error: null, refresh: vi.fn() }) }))
vi.mock('../src/lib/dates', async (original) => ({ ...await original<typeof import('../src/lib/dates')>(), todayISO: () => '2026-10-29' }))
vi.mock('../src/lib/supabaseClient', () => ({ supabase: {
  from: (table: string) => {
  const filters: Filter[] = []; let limit = Infinity; let head = false
  let offset = 0
  const delayed = table === 'students' ? backend.delayedStudents : null
  if (table === 'students') backend.delayedStudents = null
  const query: Record<string, unknown> = {
    select: (_columns: string, options?: { head?: boolean }) => { head = !!options?.head; return query },
    order: () => query,
    range: (from: number, to: number) => {
      offset = from
      limit = to - from + 1
      return query
    },
    limit: (value: number) => { limit = value; return query },
    then: async (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
      backend.calls.push({ table, filters: [...filters] })
      try {
        if (backend.failTable === table) return resolve({ data: null, count: null, error: { message: 'Failed to fetch' } })
        const result = delayed ? await delayed : { data: backend.tables[table] ?? [], error: null }
        let data = result.data.filter((row) => filters.every(({ method, column, value }) => {
          if (method === 'eq') return row[column] === value
          if (method === 'neq') return row[column] !== value
          if (method === 'in') return (value as unknown[]).includes(row[column])
          if (method === 'gte') return String(row[column]) >= String(value)
          return String(row[column]) <= String(value)
        })).slice(offset, offset + limit)
        return resolve({ data: head ? null : data, count: data.length, error: result.error })
      } catch (error) { return reject(error) }
    },
  }
  for (const method of ['eq', 'neq', 'in', 'gte', 'lte']) query[method] = (column: string, value: unknown) => { filters.push({ method, column, value }); return query }
  return query
} } }))

let renderer: ReactTestRenderer
const page = () => <MemoryRouter><InstructorAnalytics /></MemoryRouter>
async function mount() { await act(async () => { renderer = create(page()) }) }
const statistic = (label: string) => renderer.root.findAllByType(StatCard).find((card) => card.props.label === label)!.props.value
const studentOptions = () => renderer.root.findByType('select').findAllByType('option').map((option) => option.children.join(''))
const totalActive = () => {
  const label = renderer.root.findAllByType('dt').find((node) => node.children.join('') === 'Total active students')!
  return label.parent!.findByType('dd').children.join('')
}
const callsFor = (table: string) => backend.calls.filter((call) => call.table === table)
beforeEach(() => {
  backend.centreId = 'a'; backend.brand = 'robothink'; backend.isAllCentres = false; backend.loading = false; backend.calls = []; backend.delayedStudents = null; backend.failTable = null
  const students = ['a', 'b', 'c'].map((id) => ({ id, full_name: `Student ${id.toUpperCase()}`, centre_id: id, brand: id === 'c' ? 'creative_iq' : 'robothink', active: true, preferred_day: 'Thursday', preferred_time: '16:00', current_lesson_id: 'lesson', date_joined: '2026-10-01', student_schedules: [] }))
  backend.tables = {
    students,
    attendance: students.map((s) => ({ id: `att-${s.id}`, student_id: s.id, centre_id: s.centre_id, date: '2026-10-29', status: s.id === 'b' ? 'Absent' : 'Arrived', session_type: 'regular' })),
    student_progress: students.map((s) => ({ student_id: s.id, full_name: s.full_name, level_name: 'JT1' })),
  }
})
afterEach(async () => { if (renderer) await act(async () => renderer.unmount()) })

describe('analytics working-centre scope', () => {
  it('scopes students, progress and attendance to the selected centre', async () => {
    await mount()
    expect(statistic('Expected today')).toBe(1)
    expect(studentOptions()).toEqual(['— Choose a student —', 'Student A'])
    expect(totalActive()).toBe('1')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Student B')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Student C')
    expect(JSON.stringify(renderer.toJSON())).toContain('Centre a')
    expect(callsFor('students')[0].filters).toContainEqual({ method: 'eq', column: 'brand', value: 'robothink' })
    expect(callsFor('students')[0].filters).toContainEqual({ method: 'eq', column: 'centre_id', value: 'a' })
    expect(callsFor('student_progress')[0].filters).toContainEqual({ method: 'in', column: 'student_id', value: ['a'] })
    expect(callsFor('attendance')[0].filters).toContainEqual({ method: 'in', column: 'student_id', value: ['a'] })
    expect(callsFor('attendance')[0].filters).toContainEqual({ method: 'eq', column: 'centre_id', value: 'a' })
  })
  it('shows progression stages, the stuck list and the per-programme rate', async () => {
    backend.tables.students = ['a', 'b'].map((id) => ({
      id,
      full_name: `Student ${id.toUpperCase()}`,
      centre_id: 'a',
      brand: 'robothink',
      active: true,
      preferred_day: 'Thursday',
      preferred_time: '16:00',
      current_lesson_id: 'lesson',
      date_joined: '2026-10-01',
      student_schedules: [],
    }))
    backend.tables.attendance = [
      { id: 'att-a', student_id: 'a', centre_id: 'a', date: '2026-10-29', status: 'Arrived', session_type: 'regular' },
      { id: 'att-b', student_id: 'b', centre_id: 'a', date: '2026-10-29', status: 'Arrived', session_type: 'regular' },
      { id: 'att-b-old', student_id: 'b', centre_id: 'a', date: '2026-10-22', status: 'Absent', session_type: 'regular' },
    ]
    backend.tables.student_progress = [
      { student_id: 'a', full_name: 'Student A', level_name: 'Engineer - Term 1', current_kind: 'assessment', current_lesson_number: 12 },
      { student_id: 'b', full_name: 'Student B', level_name: 'Engineer - Term 1', current_kind: 'normal', current_lesson_number: 5 },
    ]
    backend.tables.attended_sessions = [
      { id: 's-b', student_id: 'b', date: '2026-10-28', outcome: 'completed' },
    ]
    await mount()
    expect(statistic('At assessment')).toBe(1)
    expect(statistic('In lessons')).toBe(1)
    // Two attended of three marked sessions in the Engineer programme.
    expect(JSON.stringify(renderer.toJSON())).toContain('67% attendance')
    const stuckHeading = renderer.root.findAllByType('h3').find((node) => node.children.join('').startsWith('Stuck'))!
    expect(stuckHeading.parent!.findAllByType('a').map((link) => link.children.join(''))).toContain('Student A')
    expect(stuckHeading.parent!.findAllByType('a').map((link) => link.children.join(''))).not.toContain('Student B')
  })
  it('combines centres in the active brand for All centres without mixing brands', async () => {
    backend.centreId = null; backend.isAllCentres = true
    await mount()
    expect(statistic('Expected today')).toBe(2)
    expect(studentOptions()).toEqual(['— Choose a student —', 'Student A', 'Student B'])
    expect(totalActive()).toBe('2')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Student C')
    expect(JSON.stringify(renderer.toJSON())).toContain('All centres')
    expect(callsFor('students')[0].filters).toContainEqual({ method: 'eq', column: 'brand', value: 'robothink' })
    expect(callsFor('students')[0].filters).not.toContainEqual(expect.objectContaining({ column: 'centre_id' }))
    expect(callsFor('student_progress')[0].filters).toContainEqual({ method: 'in', column: 'student_id', value: ['a', 'b'] })
    expect(callsFor('attendance')[0].filters).toContainEqual({ method: 'in', column: 'student_id', value: ['a', 'b'] })
  })
  it('switches the entire scope with the active organisation', async () => {
    await mount()
    backend.centreId = 'c'; backend.brand = 'creative_iq'
    await act(async () => renderer.update(page()))
    expect(statistic('Expected today')).toBe(1)
    expect(studentOptions()).toEqual(['— Choose a student —', 'Student C'])
    expect(JSON.stringify(renderer.toJSON())).toContain('Student C')
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Student A')
  })
  it('does not treat an unassigned instructor as All centres', async () => {
    backend.centreId = null
    await mount()
    expect(backend.calls).toHaveLength(0)
    expect(renderer.root.findAllByType(StatCard)).toHaveLength(0)
    expect(JSON.stringify(renderer.toJSON())).toContain('No working centre available')
  })
  it('does not issue unfiltered student-owned reads for an empty centre', async () => {
    backend.centreId = 'empty'
    await mount()
    expect(statistic('Expected today')).toBe(0)
    expect(totalActive()).toBe('0')
    expect(backend.calls.every((call) => call.table === 'students')).toBe(true)
  })
  it('waits for centre assignments before fetching figures', async () => {
    backend.loading = true
    await mount()
    expect(backend.calls).toHaveLength(0)
    backend.loading = false
    await act(async () => renderer.update(page()))
    expect(statistic('Expected today')).toBe(1)
  })
  it('ignores late results from the previous centre', async () => {
    let resolve!: (value: { data: Row[]; error: null }) => void
    backend.delayedStudents = new Promise((done) => { resolve = done })
    await mount()
    backend.centreId = 'b'
    await act(async () => renderer.update(page()))
    expect(statistic('Expected today')).toBe(1)
    expect(studentOptions()).toEqual(['— Choose a student —', 'Student B'])
    await act(async () => resolve({ data: backend.tables.students, error: null }))
    expect(statistic('Expected today')).toBe(1)
    expect(studentOptions()).toEqual(['— Choose a student —', 'Student B'])
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Student A')
  })
  it('shows a retryable error rather than treating a failed students read as zero', async () => {
    backend.failTable = 'students'
    await mount()
    expect(renderer.root.findAllByType(StatCard)).toHaveLength(0)
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(1)
    backend.failTable = null
    await act(async () => renderer.root.findAllByType('button').find((button) => button.children.includes('Try again'))!.props.onClick())
    expect(statistic('Expected today')).toBe(1)
  })
})
