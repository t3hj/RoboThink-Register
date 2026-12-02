import type { Attendance, CreativeWeek, CreativeWeekLevel, CreativeWeekNote, CreativeWeekWinner, Student } from '../types'
import { addDays } from './dates'
import { CREATIVE_WEEK_LEVEL_LABELS } from './creativeWeek'

export interface CreativeWeekSummaryInput {
  week: Pick<CreativeWeek, 'start_date' | 'end_date'>
  /** Creative Week attendance marks (Arrived/Completed) for the centre. */
  marks: Pick<Attendance, 'student_id' | 'date' | 'status'>[]
  /** Active students at the centre — the pool who could take part. */
  centreStudents: Pick<Student, 'id'>[]
  notes: Pick<CreativeWeekNote, 'student_id'>[]
  winners: Pick<CreativeWeekWinner, 'date' | 'level'>[]
  today: string
}

export interface CreativeWeekSummary {
  perDay: { date: string; participants: number }[]
  participantsTotal: number
  expected: number
  /** Share of active students who took part at least once — null before
   *  the week starts, when nobody could have taken part yet. */
  participationRate: number | null
  notesWritten: number
  winnersByLevel: { level: CreativeWeekLevel; label: string; daysFinalised: number; daysElapsed: number }[]
}

/**
 * The week in numbers: who took part each day and overall, notes written,
 * and winners finalised per level. Pure — the page supplies already-loaded
 * rows plus one bounded attendance read.
 */
export function creativeWeekSummary(input: CreativeWeekSummaryInput): CreativeWeekSummary {
  const { week, marks, centreStudents, notes, winners, today } = input
  const dates = Array.from({ length: 7 }, (_, index) => addDays(week.start_date, index))
  const daysElapsed = dates.filter((date) => date <= today).length
  const attended = marks.filter((mark) => mark.status === 'Arrived' || mark.status === 'Completed')
  const perDay = dates.map((date) => ({
    date,
    participants: new Set(attended.filter((mark) => mark.date === date).map((mark) => mark.student_id)).size,
  }))
  const participantsTotal = new Set(attended.map((mark) => mark.student_id)).size
  const expected = centreStudents.length
  const participationRate = daysElapsed === 0 || expected === 0 ? null : Math.round((participantsTotal / expected) * 100)
  const finalisedByLevel = new Map<CreativeWeekLevel, Set<string>>()
  for (const winner of winners) {
    if (winner.date < week.start_date || winner.date > week.end_date || winner.date > today) continue
    const days = finalisedByLevel.get(winner.level) ?? new Set<string>()
    days.add(winner.date)
    finalisedByLevel.set(winner.level, days)
  }
  const winnersByLevel = (Object.keys(CREATIVE_WEEK_LEVEL_LABELS) as CreativeWeekLevel[]).map((level) => ({
    level,
    label: CREATIVE_WEEK_LEVEL_LABELS[level],
    daysFinalised: finalisedByLevel.get(level)?.size ?? 0,
    daysElapsed,
  }))
  return { perDay, participantsTotal, expected, participationRate, notesWritten: notes.length, winnersByLevel }
}
