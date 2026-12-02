import type { Attendance, AttendedSession, ProgressKind, Student, StudentProgress } from '../types'
import { parseLevelName } from './curriculum'
import { rateFromSummary, summariseRange } from './attendanceStats'
import { addDays } from './dates'

/** How far back "recently" reaches for the stuck check: four weeks. */
export const STUCK_WINDOW_DAYS = 27

export interface InstructorProgressionInput {
  /** Active students in the working centre — the page only loads those. */
  students: Student[]
  progress: StudentProgress[]
  /** Attendance marks for the 12-week window the page loads. */
  attendance: Attendance[]
  /** Attended sessions in the stuck window (last 28 days), centre-scoped. */
  sessions: Pick<AttendedSession, 'id' | 'student_id' | 'date' | 'outcome'>[]
  /** First date of the attendance window, for the per-programme rates. */
  from: string
  today: string
}

export interface InstructorProgression {
  byKind: { kind: ProgressKind; count: number }[]
  inReview: {
    student: Student
    kind: 'assessment' | 'remediation'
    levelName: string | null
    lessonNumber: number | null
    lessonTitle: string | null
  }[]
  stuck: { student: Student; lastAttended: string | null }[]
  byProgramme: { programme: string; rate: number | null }[]
}

/**
 * The instructor's operational progression view: who is at which stage,
 * who is in assessment or remediation, who is stuck (attending but no
 * lesson finished in four weeks), and the attendance rate per programme
 * for this centre. Pure — the page supplies already-loaded rows.
 */
export function instructorProgression(input: InstructorProgressionInput): InstructorProgression {
  const { students, progress, attendance, sessions, from, today } = input
  const stuckStart = addDays(today, -STUCK_WINDOW_DAYS)
  const active = students.filter((student) => student.active)
  const progressByStudent = new Map(progress.map((row) => [row.student_id, row]))
  const programmeOf = (student: Student) =>
    parseLevelName(progressByStudent.get(student.id)?.level_name ?? student.levels?.name ?? 'Unknown').programme

  const kindCounts = new Map<ProgressKind, number>()
  for (const student of active) {
    const prog = progressByStudent.get(student.id)
    if (prog) kindCounts.set(prog.current_kind, (kindCounts.get(prog.current_kind) ?? 0) + 1)
  }
  const byKind = (['normal', 'assessment', 'remediation', 'complete'] as ProgressKind[])
    .filter((kind) => kindCounts.has(kind))
    .map((kind) => ({ kind, count: kindCounts.get(kind)! }))

  const inReview = active
    .map((student) => ({ student, prog: progressByStudent.get(student.id) }))
    .filter(
      (entry): entry is { student: Student; prog: StudentProgress } =>
        entry.prog != null &&
        (entry.prog.current_kind === 'assessment' || entry.prog.current_kind === 'remediation'),
    )
    .map(({ student, prog }) => ({
      student,
      kind: prog.current_kind as 'assessment' | 'remediation',
      levelName: prog.level_name,
      lessonNumber: prog.current_lesson_number,
      lessonTitle: prog.current_lesson_title,
    }))
    .sort((a, b) => a.student.full_name.localeCompare(b.student.full_name))

  const attendedRecently = new Set<string>()
  const lastAttended = new Map<string, string>()
  for (const row of attendance) {
    if (row.date < stuckStart || (row.status !== 'Arrived' && row.status !== 'Completed')) continue
    attendedRecently.add(row.student_id)
    const previous = lastAttended.get(row.student_id)
    if (!previous || row.date > previous) lastAttended.set(row.student_id, row.date)
  }
  const completedRecently = new Set<string>()
  for (const row of sessions) {
    if (row.outcome === 'completed' && row.date >= stuckStart) completedRecently.add(row.student_id)
  }
  const stuck = active
    .filter((student) => attendedRecently.has(student.id) && !completedRecently.has(student.id))
    .map((student) => ({ student, lastAttended: lastAttended.get(student.id) ?? null }))
    .sort((a, b) => a.student.full_name.localeCompare(b.student.full_name))

  const idsByProgramme = new Map<string, string[]>()
  for (const student of active) {
    const programme = programmeOf(student)
    idsByProgramme.set(programme, [...(idsByProgramme.get(programme) ?? []), student.id])
  }
  const byProgramme = [...idsByProgramme.entries()]
    .map(([programme, ids]) => {
      const rows = attendance.filter((row) => ids.includes(row.student_id))
      return { programme, rate: rateFromSummary(summariseRange(rows, from, today)) }
    })
    .sort((a, b) => a.programme.localeCompare(b.programme))

  return { byKind, inReview, stuck, byProgramme }
}
