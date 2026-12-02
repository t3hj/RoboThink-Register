import { describe, expect, it } from 'vitest'
import { creativeWeekSummary, type CreativeWeekSummaryInput } from '../src/lib/creativeWeekSummary'

const week = { start_date: '2026-11-30', end_date: '2026-12-06' }
const base = (extra: Partial<CreativeWeekSummaryInput> = {}): CreativeWeekSummaryInput => ({
  week,
  marks: [],
  centreStudents: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
  notes: [],
  winners: [],
  today: '2026-12-02',
  ...extra,
})

describe('creative week summary', () => {
  it('counts distinct participants per day and overall', () => {
    const result = creativeWeekSummary(
      base({
        marks: [
          { student_id: 'a', date: '2026-11-30', status: 'Arrived' },
          { student_id: 'a', date: '2026-11-30', status: 'Completed' },
          { student_id: 'b', date: '2026-11-30', status: 'Completed' },
          { student_id: 'a', date: '2026-12-01', status: 'Arrived' },
          { student_id: 'c', date: '2026-12-01', status: 'Absent' },
        ],
      }),
    )
    expect(result.perDay[0]).toEqual({ date: '2026-11-30', participants: 2 })
    expect(result.perDay[1]).toEqual({ date: '2026-12-01', participants: 1 })
    expect(result.perDay.slice(2).every((day) => day.participants === 0)).toBe(true)
    expect(result.participantsTotal).toBe(2)
    expect(result.participationRate).toBe(50)
  })
  it('counts notes and winners finalised per level against elapsed days', () => {
    const result = creativeWeekSummary(
      base({
        notes: [{ student_id: 'a' }, { student_id: 'b' }],
        winners: [
          { date: '2026-11-30', level: 'jr' },
          { date: '2026-12-01', level: 'jr' },
          { date: '2026-11-30', level: 'eng' },
          { date: '2026-12-05', level: 'adv' },
        ],
      }),
    )
    expect(result.notesWritten).toBe(2)
    // Today is Wednesday: Monday–Wednesday have elapsed; the Saturday
    // winner is not counted yet.
    expect(result.winnersByLevel).toEqual([
      { level: 'jr', label: 'Junior Engineers', daysFinalised: 2, daysElapsed: 3 },
      { level: 'eng', label: 'Engineers', daysFinalised: 1, daysElapsed: 3 },
      { level: 'adv', label: 'Advanced Engineers', daysFinalised: 0, daysElapsed: 3 },
      { level: 'coding', label: 'Coding', daysFinalised: 0, daysElapsed: 3 },
    ])
  })
  it('reports no participation rate before the week starts', () => {
    const result = creativeWeekSummary(base({ today: '2026-11-29' }))
    expect(result.participationRate).toBe(null)
    expect(result.winnersByLevel.every((entry) => entry.daysElapsed === 0)).toBe(true)
  })
})
