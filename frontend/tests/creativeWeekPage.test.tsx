import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CreativeWeekPage from '../src/pages/CreativeWeek'

type Vote = { id: string; creative_week_id: string; date: string; centre_id: string; level: string; student_id: string; voter_id: string; round: 1 | 2; created_at: string }
const backend = vi.hoisted(() => ({
  role: 'instructor' as 'admin' | 'instructor',
  votes: [] as Vote[],
  winners: [] as unknown[],
  roster: [] as { student: { id: string; full_name: string }; levelName: string }[],
  centreStudents: [] as { id: string; full_name: string }[],
  marks: [] as { student_id: string; date: string; status: string }[],
  castVote: vi.fn(),
  finalise: vi.fn(),
  notify: vi.fn(),
}))
vi.mock('../src/lib/creativeWeekData', () => ({
  loadCreativeWeeks: async () => ({
    weeks: [{ id: 'cw-1', start_date: '2026-11-30', end_date: '2026-12-06', theme: 'Big Bad Beast', created_by: 'admin', created_at: '2026-11-29' }],
    error: null,
  }),
  loadCreativeWeekVotes: async () => ({ votes: backend.votes, error: null }),
  loadCreativeWeekWinners: async () => ({ winners: backend.winners, error: null }),
  loadCreativeWeekDayRoster: async () => ({ students: backend.roster, error: null }),
  loadCreativeWeekNotes: async () => ({ notes: [], error: null }),
  loadCreativeWeekCentreStudents: async () => ({ students: backend.centreStudents, error: null }),
  loadCreativeWeekAttendance: async () => ({ marks: backend.marks, error: null }),
  castCreativeWeekVote: async (...args: unknown[]) => { backend.castVote(...args); return { error: null } },
  finaliseCreativeWeekWinners: async (...args: unknown[]) => { backend.finalise(...args); return { error: null } },
  saveCreativeWeekNote: async () => ({ error: null }),
  createCreativeWeek: async () => ({ week: null, error: null }),
}))
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ role: backend.role, profile: { id: 'instructor-1' } }) }))
vi.mock('../src/lib/brand', () => ({ useBrand: () => ({ activeBrand: 'robothink' }) }))
vi.mock('../src/lib/centres', () => ({
  useCentres: () => ({
    selectedCentreId: 'centre-a',
    selectedCentre: { name: 'Centre A' },
    isAllCentres: false,
    centres: [{ id: 'centre-a', name: 'Centre A' }],
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}))
vi.mock('../src/components/Toast', () => ({ useToast: () => ({ notify: backend.notify }) }))
vi.mock('../src/lib/dates', async (original) => ({
  ...(await original<typeof import('../src/lib/dates')>()),
  todayISO: () => '2026-12-02',
}))

const vote = (id: string, level: string, studentId: string, voterId: string, round: 1 | 2 = 1): Vote => ({
  id, creative_week_id: 'cw-1', date: '2026-12-02', centre_id: 'centre-a', level, student_id: studentId, voter_id: voterId, round, created_at: `2026-12-02T10:00:00.${id}`,
})
const roster = [
  { student: { id: 's-jr-a', full_name: 'Junior A' }, levelName: 'Junior Engineer - Term 1' },
  { student: { id: 's-jr-b', full_name: 'Junior B' }, levelName: 'Junior Engineer - Term 2' },
  { student: { id: 's-eng-a', full_name: 'Engineer A' }, levelName: 'Engineer - Term 1' },
  { student: { id: 's-adv-a', full_name: 'Advanced A' }, levelName: 'Advanced Engineer - Term 1' },
]
const centreStudents = roster.map((entry) => entry.student)

let renderer: ReactTestRenderer
async function renderPage() {
  await act(async () => { renderer = create(<MemoryRouter><CreativeWeekPage /></MemoryRouter>) })
}
afterEach(async () => { if (renderer) await act(async () => renderer.unmount()) })
beforeEach(() => {
  backend.role = 'instructor'
  backend.votes = []
  backend.winners = []
  backend.roster = roster
  backend.centreStudents = centreStudents
  backend.marks = []
  backend.castVote.mockClear()
  backend.finalise.mockClear()
})
const text = () => collectText(renderer.toJSON())
// The test renderer splits a sentence across child nodes, so flatten the
// tree to plain text before matching on copy.
function collectText(node: unknown): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (node && typeof node === 'object') return collectText((node as { children?: unknown }).children)
  return ''
}
const button = (name: string) => renderer.root.findAllByType('button').find((element) => element.children.includes(name))

describe('Creative Week page — voting stays anonymous until finalised', () => {
  it('shows only your own vote, never the tally, and blocks finalising on a tie', async () => {
    backend.votes = [
      vote('v1', 'jr', 's-jr-a', 'instructor-1'),
      vote('v2', 'jr', 's-jr-b', 'instructor-2'),
      vote('v3', 'eng', 's-eng-a', 'instructor-1'),
      vote('v4', 'adv', 's-adv-a', 'instructor-1'),
    ]
    await renderPage()
    expect(text()).toContain('Your vote: Junior A')
    expect(text()).not.toContain('1 vote')
    expect(text()).not.toContain('Leading')
    expect(text()).toContain('Tie between Junior A and Junior B')
    expect(text()).toContain('revote amongst the tied students')
    expect(button('Finalise winners')!.props.disabled).toBe(true)
  })

  it('casts a round-1 vote for the student tapped', async () => {
    await renderPage()
    await act(async () => button('Junior A')!.props.onClick())
    expect(backend.castVote).toHaveBeenCalledWith('cw-1', '2026-12-02', 'centre-a', 'jr', 's-jr-a', 'instructor-1', 1)
  })

  it('a revote offers only the tied candidates, as round 2', async () => {
    backend.votes = [
      vote('v1', 'jr', 's-jr-a', 'instructor-1'),
      vote('v2', 'jr', 's-jr-b', 'instructor-2'),
      vote('v3', 'eng', 's-eng-a', 'instructor-1'),
      vote('v4', 'adv', 's-adv-a', 'instructor-1'),
    ]
    await renderPage()
    await act(async () => button('Junior B')!.props.onClick())
    expect(backend.castVote).toHaveBeenCalledWith('cw-1', '2026-12-02', 'centre-a', 'jr', 's-jr-b', 'instructor-1', 2)
  })

  it('finalises once every level with students present has a winner', async () => {
    backend.votes = [
      vote('v1', 'jr', 's-jr-a', 'instructor-1'),
      vote('v2', 'jr', 's-jr-a', 'instructor-2'),
      vote('v3', 'eng', 's-eng-a', 'instructor-1'),
      vote('v4', 'adv', 's-adv-a', 'instructor-1'),
    ]
    await renderPage()
    expect(button('Finalise winners')!.props.disabled).toBe(false)
    await act(async () => button('Finalise winners')!.props.onClick())
    expect(backend.finalise).toHaveBeenCalledWith('cw-1', '2026-12-02', 'centre-a', [
      { level: 'jr', studentId: 's-jr-a', decidedBy: 'vote' },
      { level: 'eng', studentId: 's-eng-a', decidedBy: 'vote' },
      { level: 'adv', studentId: 's-adv-a', decidedBy: 'vote' },
    ])
  })

  it('the admin decides when the revote also ties, and the decision is recorded as admin', async () => {
    backend.role = 'admin'
    backend.votes = [
      vote('v1', 'jr', 's-jr-a', 'instructor-1'),
      vote('v2', 'jr', 's-jr-b', 'instructor-2'),
      vote('v3', 'jr', 's-jr-a', 'instructor-1', 2),
      vote('v4', 'jr', 's-jr-b', 'instructor-2', 2),
      vote('v5', 'eng', 's-eng-a', 'instructor-1'),
      vote('v6', 'adv', 's-adv-a', 'instructor-1'),
    ]
    await renderPage()
    expect(text()).toContain('The revote also tied between Junior A and Junior B')
    expect(text()).not.toContain('Waiting for the admin to decide')
    await act(async () => button('Junior B')!.props.onClick())
    expect(text()).toContain('Admin pick: Junior B')
    expect(button('Finalise winners')!.props.disabled).toBe(false)
    await act(async () => button('Finalise winners')!.props.onClick())
    expect(backend.finalise).toHaveBeenCalledWith('cw-1', '2026-12-02', 'centre-a', expect.arrayContaining([
      { level: 'jr', studentId: 's-jr-b', decidedBy: 'admin' },
    ]))
  })

  it('a level with no students present has no winner and does not block finalising', async () => {
    backend.votes = [
      vote('v1', 'jr', 's-jr-a', 'instructor-1'),
      vote('v2', 'eng', 's-eng-a', 'instructor-1'),
      vote('v3', 'adv', 's-adv-a', 'instructor-1'),
    ]
    await renderPage()
    expect(text()).toContain('No Coding students were present today')
    expect(button('Finalise winners')!.props.disabled).toBe(false)
  })

  it('shows the week in numbers from attendance, notes and finalised winners', async () => {
    backend.marks = [
      { student_id: 's-jr-a', date: '2026-11-30', status: 'Arrived' },
      { student_id: 's-jr-b', date: '2026-11-30', status: 'Completed' },
      { student_id: 's-jr-a', date: '2026-12-01', status: 'Arrived' },
    ]
    backend.winners = [
      { id: 'w1', creative_week_id: 'cw-1', date: '2026-11-30', centre_id: 'centre-a', level: 'jr', student_id: 's-jr-a', decided_by: 'vote', finalised_at: '2026-11-30T12:00:00' },
    ]
    await renderPage()
    expect(text()).toContain('Creative Week in numbers')
    expect(text()).toContain('2 of 4 active students at this centre took part')
    expect(text()).toContain('50%')
    expect(text()).toContain('Junior Engineers')
    expect(text()).toContain('1 of 3 days')
  })
})
