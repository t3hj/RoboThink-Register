import { describe, expect, it } from 'vitest'
import { instructorProgression, type InstructorProgressionInput } from '../src/lib/instructorAnalytics'
import type { Attendance, AttendedSession, Student, StudentProgress } from '../src/types'

const today = '2026-11-17'
const student = (id = 'a', extra: Partial<Student> = {}) =>
  ({
    id,
    full_name: `Student ${id}`,
    active: true,
    brand: 'robothink',
    centre_id: 'centre',
    preferred_day: 'Monday',
    date_joined: '2026-01-01',
    ...extra,
  }) as Student
const prog = (id: string, kind: StudentProgress['current_kind'], extra: Partial<StudentProgress> = {}) =>
  ({
    student_id: id,
    full_name: `Student ${id}`,
    current_level_id: 1,
    level_name: 'Engineer - Term 1',
    current_lesson_id: 'lesson-1',
    current_lesson_number: 5,
    current_lesson_title: 'Gears',
    current_kind: kind,
    lessons_completed: 4,
    lessons_required: 12,
    total_lessons: 12,
    next_lesson_number: 6,
    ...extra,
  }) as StudentProgress
const mark = (id: string, date: string, status: Attendance['status'] = 'Completed') =>
  ({ id: `${id}-${date}`, student_id: id, date, status, session_type: 'regular' }) as Attendance
const session = (id: string, date: string, outcome: AttendedSession['outcome'] = 'completed') =>
  ({ id: `s-${id}-${date}`, student_id: id, date, outcome }) as Pick<AttendedSession, 'id' | 'student_id' | 'date' | 'outcome'>
const base = (extra: Partial<InstructorProgressionInput> = {}): InstructorProgressionInput => ({
  students: [student()],
  progress: [prog('a', 'normal')],
  attendance: [],
  sessions: [],
  from: '2026-08-31',
  today,
  ...extra,
})

describe('instructor progression', () => {
  it('counts active students by progression stage', () => {
    const result = instructorProgression(
      base({
        students: [student('a'), student('b'), student('c', { active: false }), student('d')],
        progress: [prog('a', 'normal'), prog('b', 'remediation'), prog('c', 'complete')],
      }),
    )
    expect(result.byKind).toEqual([
      { kind: 'normal', count: 1 },
      { kind: 'remediation', count: 1 },
    ])
  })
  it('lists students at assessment or in remediation with their lesson', () => {
    const result = instructorProgression(
      base({
        students: [student('a'), student('b'), student('c')],
        progress: [
          prog('a', 'assessment', { current_lesson_number: 12, current_lesson_title: 'Assessment' }),
          prog('b', 'normal'),
          prog('c', 'remediation', { level_name: 'Junior Engineer - Term 2', current_lesson_number: 3 }),
        ],
      }),
    )
    expect(result.inReview.map((entry) => entry.student.id)).toEqual(['a', 'c'])
    expect(result.inReview[0]).toMatchObject({ kind: 'assessment', lessonNumber: 12 })
    expect(result.inReview[1]).toMatchObject({ kind: 'remediation', levelName: 'Junior Engineer - Term 2', lessonNumber: 3 })
  })
  it('flags attending students with no completed session in four weeks as stuck', () => {
    const result = instructorProgression(
      base({
        students: [student('a'), student('b'), student('c'), student('d')],
        progress: [prog('a', 'normal'), prog('b', 'normal'), prog('c', 'normal'), prog('d', 'normal')],
        attendance: [
          mark('a', '2026-11-16'),
          mark('b', '2026-11-16'),
          mark('c', '2026-10-20'),
          mark('d', '2026-10-21'),
        ],
        sessions: [
          session('b', '2026-11-10'),
          session('d', '2026-10-22', 'not_finished'),
        ],
      }),
    )
    // a attended recently and finished nothing; b finished a lesson; c last
    // attended 28 days ago (outside the window); d's session was not finished.
    expect(result.stuck.map((entry) => entry.student.id)).toEqual(['a', 'd'])
    expect(result.stuck[0].lastAttended).toBe('2026-11-16')
  })
  it('rates attendance per programme over the loaded window', () => {
    const result = instructorProgression(
      base({
        students: [student('a'), student('b')],
        progress: [
          prog('a', 'normal', { level_name: 'Engineer - Term 1' }),
          prog('b', 'normal', { level_name: 'Junior Engineer - Term 1' }),
        ],
        attendance: [
          mark('a', '2026-11-16'),
          mark('a', '2026-11-09', 'Absent'),
          mark('b', '2026-11-16'),
          mark('b', '2026-11-09'),
        ],
      }),
    )
    expect(result.byProgramme).toEqual([
      { programme: 'Engineer', rate: 50 },
      { programme: 'Junior Engineer', rate: 100 },
    ])
  })
  it('reports no rate for a programme with no marked attendance', () => {
    const result = instructorProgression(base({ attendance: [] }))
    expect(result.byProgramme).toEqual([{ programme: 'Engineer', rate: null }])
    expect(result.stuck).toEqual([])
    expect(result.inReview).toEqual([])
  })
})
