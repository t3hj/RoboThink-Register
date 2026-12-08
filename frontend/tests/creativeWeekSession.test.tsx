import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SessionEntryRow from '../src/components/SessionEntryRow'
import AddToRegister from '../src/components/AddToRegister'
import type { Attendance, CreativeWeek, Lesson, RemediationPlan, Student } from '../src/types'

const backend = vi.hoisted(() => ({ rpc: vi.fn(), upsert: vi.fn(), students: [] as Student[] }))
vi.mock('../src/lib/supabaseClient', () => ({
  supabase: {
    rpc: backend.rpc,
    from: (table: string) => {
      if (table === 'students') {
        const query: Record<string, unknown> = {
          select: () => query,
          eq: () => query,
          order: () => query,
          then: (resolve: (value: unknown) => void) => resolve({ data: backend.students, error: null }),
        }
        return query
      }
      return { upsert: backend.upsert }
    },
  },
}))
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ profile: { id: 'staff' } }) }))
vi.mock('../src/lib/centres', () => ({ useCentres: () => ({ selectedCentreId: 'centre-a' }) }))
vi.mock('../src/components/Toast', () => ({ useToast: () => ({ notify: vi.fn() }) }))
// ModalOverlay portals to document.body, which does not exist in the node
// test environment — render its children inline instead.
vi.mock('../src/components/ui', async (original) => ({
  ...(await original<typeof import('../src/components/ui')>()),
  ModalOverlay: ({ children }: { children: React.ReactNode }) => children,
}))

const lesson = { id: 'lesson-1', level_id: 1, lesson_number: 1, title: 'Sensor build', lesson_kind: 'normal' } as Lesson
const student = { id: 'student', full_name: 'Test Student', current_lesson_id: 'lesson-1', current_level_id: 1 } as Student
const creativeWeek = { id: 'cw-1', start_date: '2026-11-30', end_date: '2026-12-06', theme: 'Big Bad Beast', created_by: 'admin', created_at: '2026-11-29' } as CreativeWeek
const base = {
  student,
  date: '2026-12-01',
  dayLabel: 'Tuesday',
  levels: [],
  lessons: [lesson],
  sessionsToday: [],
  projects: [],
  plan: null,
  previouslyCompleted: new Map(),
  onChanged: vi.fn(),
  creativeWeek,
}
let renderer: ReactTestRenderer
beforeEach(() => {
  backend.upsert.mockResolvedValue({ error: null })
  backend.rpc.mockResolvedValue({ data: null, error: null })
  backend.students = [student]
  base.onChanged.mockClear()
})
afterEach(async () => { if (renderer) await act(async () => renderer.unmount()) })
const button = (name: string) => renderer.root.findAllByType('button').find((element) => element.children.includes(name))
const buttonsNamed = (name: string) => renderer.root.findAllByType('button').filter((element) => element.children.includes(name))

describe('marking a session as Creative Week', () => {
  it('offers Creative Week on an attended session and marks it with one tap', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} attendance={{ status: 'Arrived', session_type: 'regular' } as Attendance} />) })
    const toggle = button('Creative Week')
    expect(toggle).toBeDefined()
    expect(toggle!.props['aria-pressed']).toBe(false)
    await act(async () => toggle!.props.onClick())
    expect(backend.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ student_id: 'student', date: '2026-12-01', status: 'Arrived', session_type: 'creative_week' }),
      { onConflict: 'student_id,date' },
    )
    expect(base.onChanged).toHaveBeenCalledTimes(1)
  })

  it('a Creative Week session shows as marked and explains the next lesson stays put', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} attendance={{ status: 'Arrived', session_type: 'creative_week' } as Attendance} />) })
    expect(button('✓ Creative Week')!.props['aria-pressed']).toBe(true)
    expect(JSON.stringify(renderer.toJSON())).toContain('No lesson is recorded for this session')
  })

  it('the lesson form does not auto-open for a Creative Week session', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} attendance={{ status: 'Arrived', session_type: 'creative_week' } as Attendance} />) })
    expect(button('Save')).toBeUndefined()
    expect(button('This build also completed a lesson')).toBeDefined()
  })

  it('the optional lesson link opens the lesson form when a build also completed a lesson', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} attendance={{ status: 'Arrived', session_type: 'creative_week' } as Attendance} />) })
    await act(async () => button('This build also completed a lesson')!.props.onClick())
    expect(button('Save')).toBeDefined()
  })

  it('a Creative Week session with no recorded lesson reads as recorded, not "Needs recording"', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} attendance={{ status: 'Arrived', session_type: 'creative_week' } as Attendance} />) })
    const rendered = JSON.stringify(renderer.toJSON())
    expect(rendered).not.toContain('Needs recording')
    // The badge carries the plain style, not the amber "attention" one.
    expect(rendered).not.toContain('badge-assess')
  })

  it('a regular attended session with no recorded lesson still says "Needs recording"', async () => {
    // A remediation-due plan stops the blank form auto-opening, so the
    // badge itself is what renders.
    await act(async () => { renderer = create(<SessionEntryRow {...base} plan={{ status: 'required' } as RemediationPlan} attendance={{ status: 'Arrived', session_type: 'regular' } as Attendance} />) })
    expect(JSON.stringify(renderer.toJSON())).toContain('Needs recording')
  })

  it('unmarking a Creative Week session returns it to a regular session', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} attendance={{ status: 'Arrived', session_type: 'creative_week' } as Attendance} />) })
    await act(async () => button('✓ Creative Week')!.props.onClick())
    expect(backend.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ session_type: 'regular', status: 'Arrived' }),
      { onConflict: 'student_id,date' },
    )
    expect(base.onChanged).toHaveBeenCalledTimes(1)
  })

  it('shows no Creative Week button when no week covers the date', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} creativeWeek={null} attendance={{ status: 'Arrived', session_type: 'regular' } as Attendance} />) })
    expect(buttonsNamed('Creative Week')).toHaveLength(0)
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Creative Week')
  })
})

describe('camp sessions in the register row', () => {
  it('the lesson form does not auto-open for a camp session', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} attendance={{ status: 'Arrived', session_type: 'camp_half' } as Attendance} />) })
    expect(button('Save')).toBeUndefined()
  })

  it('a camp session with no recorded lesson reads as camp, not "Needs recording"', async () => {
    await act(async () => { renderer = create(<SessionEntryRow {...base} attendance={{ status: 'Arrived', session_type: 'camp_full' } as Attendance} />) })
    const rendered = JSON.stringify(renderer.toJSON())
    expect(rendered).toContain('Camp — full day')
    expect(rendered).not.toContain('Needs recording')
    // The badge carries the plain style, not the amber "attention" one.
    expect(rendered).not.toContain('badge-assess')
  })
})

describe('AddToRegister — Creative Week reason', () => {
  const addProps = { date: '2026-12-01', dayLabel: 'Tuesday', excludeIds: new Set<string>(), creativeWeek, onAdded: vi.fn(), onClose: vi.fn() }

  it('offers Creative Week as a reason and records it on the new row', async () => {
    await act(async () => { renderer = create(<AddToRegister {...addProps} />) })
    await act(async () => button('Test Student')!.props.onClick())
    expect(JSON.stringify(renderer.toJSON())).toContain('Part of Creative Week — Big Bad Beast')
    const radios = renderer.root.findAllByType('input').filter((input) => input.props.type === 'radio')
    expect(radios).toHaveLength(6)
    await act(async () => radios[5].props.onChange())
    await act(async () => button('Add to register')!.props.onClick())
    expect(backend.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ student_id: 'student', date: '2026-12-01', status: 'Not Arrived', session_type: 'creative_week' }),
      { onConflict: 'student_id,date' },
    )
    expect(addProps.onAdded).toHaveBeenCalledTimes(1)
  })

  it('offers camp full and half day as reasons and records the chosen one on the new row', async () => {
    await act(async () => { renderer = create(<AddToRegister {...addProps} creativeWeek={null} />) })
    await act(async () => button('Test Student')!.props.onClick())
    expect(JSON.stringify(renderer.toJSON())).toContain('Camp — full day')
    expect(JSON.stringify(renderer.toJSON())).toContain('Camp — half day')
    const radios = renderer.root.findAllByType('input').filter((input) => input.props.type === 'radio')
    expect(radios).toHaveLength(5)
    await act(async () => radios[3].props.onChange())
    await act(async () => button('Add to register')!.props.onClick())
    expect(backend.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ student_id: 'student', date: '2026-12-01', status: 'Not Arrived', session_type: 'camp_full' }),
      { onConflict: 'student_id,date' },
    )
    expect(addProps.onAdded).toHaveBeenCalledTimes(1)
  })

  it('does not offer Creative Week when no week covers the date', async () => {
    await act(async () => { renderer = create(<AddToRegister {...addProps} creativeWeek={null} />) })
    await act(async () => button('Test Student')!.props.onClick())
    const radios = renderer.root.findAllByType('input').filter((input) => input.props.type === 'radio')
    expect(radios).toHaveLength(5)
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Creative Week')
  })
})
