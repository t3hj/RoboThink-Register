// Supabase reads and writes for Creative Week: the weeks themselves, the
// per-student notes, the daily winner votes and the finalised winners.
// Everything here is centre-scoped through the tables' RLS (see
// db/migrations_pending_2026-12-01/003_creative_week.sql) — callers pass the
// working centre and never see another centre's rows.
import { supabase } from './supabaseClient'
import { addDays } from './dates'
import type { Attendance, CreativeWeek, CreativeWeekLevel, CreativeWeekNote, CreativeWeekVote, CreativeWeekWinner, CreativeWeekWinnerDecision, Student, StudentProgress } from '../types'
import { fetchAllRows, queryInBatches } from './pagination'

export async function loadCreativeWeeks(): Promise<{ weeks: CreativeWeek[]; error: string | null }> {
  const { data, error } = await supabase.from('creative_weeks').select('*').order('start_date', { ascending: false })
  if (error) return { weeks: [], error: error.message }
  return { weeks: (data ?? []) as CreativeWeek[], error: null }
}

/** Create a week: Monday to Sunday, theme set by the admin. The end date
 *  is always start + 6 days, so a week can never be the wrong length. */
export async function createCreativeWeek(
  startDate: string,
  theme: string,
  createdBy: string | null,
): Promise<{ week: CreativeWeek | null; error: string | null }> {
  const { data, error } = await supabase
    .from('creative_weeks')
    .insert({ start_date: startDate, end_date: addDays(startDate, 6), theme: theme.trim(), created_by: createdBy })
    .select('*')
    .single()
  if (error) return { week: null, error: error.message }
  return { week: data as CreativeWeek, error: null }
}

export async function loadCreativeWeekNotes(weekId: string): Promise<{ notes: CreativeWeekNote[]; error: string | null }> {
  const { data, error } = await supabase.from('creative_week_notes').select('*').eq('creative_week_id', weekId)
  if (error) return { notes: [], error: error.message }
  return { notes: (data ?? []) as CreativeWeekNote[], error: null }
}

/** One note per student per week — saving again updates the same row. */
export async function saveCreativeWeekNote(
  weekId: string,
  studentId: string,
  note: string,
  updatedBy: string | null,
): Promise<{ error: string | null }> {
  const { error } = await supabase.from('creative_week_notes').upsert(
    { creative_week_id: weekId, student_id: studentId, note: note.trim(), updated_by: updatedBy },
    { onConflict: 'creative_week_id,student_id' },
  )
  return { error: error?.message ?? null }
}

export async function loadCreativeWeekVotes(
  weekId: string,
  centreId: string,
  date: string,
): Promise<{ votes: CreativeWeekVote[]; error: string | null }> {
  const { data, error } = await supabase
    .from('creative_week_votes')
    .select('*')
    .eq('creative_week_id', weekId)
    .eq('centre_id', centreId)
    .eq('date', date)
    .order('created_at')
  if (error) return { votes: [], error: error.message }
  return { votes: (data ?? []) as CreativeWeekVote[], error: null }
}

/** Cast (or change) one instructor's vote for one level on one day. The
 *  one-vote-per-instructor rule lives in the database UNIQUE constraint,
 *  so a changed vote updates the same row instead of adding a second one. */
export async function castCreativeWeekVote(
  weekId: string,
  date: string,
  centreId: string,
  level: CreativeWeekLevel,
  studentId: string,
  voterId: string,
  round: 1 | 2,
): Promise<{ error: string | null }> {
  const { error } = await supabase.from('creative_week_votes').upsert(
    { creative_week_id: weekId, date, centre_id: centreId, level, student_id: studentId, voter_id: voterId, round },
    { onConflict: 'creative_week_id,date,centre_id,level,voter_id,round' },
  )
  return { error: error?.message ?? null }
}

export async function loadCreativeWeekWinners(
  weekId: string,
  centreId: string,
  date?: string,
): Promise<{ winners: CreativeWeekWinner[]; error: string | null }> {
  let query = supabase
    .from('creative_week_winners')
    .select('*')
    .eq('creative_week_id', weekId)
    .eq('centre_id', centreId)
  if (date) query = query.eq('date', date)
  const { data, error } = await query.order('date', { ascending: false }).order('level')
  if (error) return { winners: [], error: error.message }
  return { winners: (data ?? []) as CreativeWeekWinner[], error: null }
}

export interface FinaliseWinnerInput {
  level: CreativeWeekLevel
  studentId: string
  decidedBy: CreativeWeekWinnerDecision
}

/** Write the day's finalised winners — one row per level. Re-finalising
 *  after new votes updates the same rows. */
export async function finaliseCreativeWeekWinners(
  weekId: string,
  date: string,
  centreId: string,
  winners: FinaliseWinnerInput[],
): Promise<{ error: string | null }> {
  const { error } = await supabase.from('creative_week_winners').upsert(
    winners.map((winner) => ({
      creative_week_id: weekId,
      date,
      centre_id: centreId,
      level: winner.level,
      student_id: winner.studentId,
      decided_by: winner.decidedBy,
    })),
    { onConflict: 'creative_week_id,date,centre_id,level' },
  )
  return { error: error?.message ?? null }
}

export interface DayRosterStudent {
  student: Student
  /** The programme the student is currently on, for the winner group. */
  levelName: string | null
}

/** The students who were present at a centre on a date, with the level
 *  each one is on — the pool the day's votes are cast from. */
export async function loadCreativeWeekDayRoster(
  centreId: string,
  date: string,
): Promise<{ students: DayRosterStudent[]; error: string | null }> {
  const { data: marks, error: marksError } = await supabase
    .from('attendance')
    .select('student_id')
    .eq('centre_id', centreId)
    .eq('date', date)
    .in('status', ['Arrived', 'Completed'])
  if (marksError) return { students: [], error: marksError.message }
  const ids = [...new Set((marks ?? []).map((mark) => mark.student_id as string))]
  if (ids.length === 0) return { students: [], error: null }
  const [studentsRes, progressRes] = await Promise.all([
    queryInBatches(ids, (batch) =>
      fetchAllRows(() => supabase.from('students').select('id,full_name,centre_id,brand,active').in('id', batch).eq('active', true)),
    ),
    queryInBatches(ids, (batch) => fetchAllRows(() => supabase.from('student_progress').select('student_id,level_name').in('student_id', batch))),
  ])
  const error = studentsRes.error ?? progressRes.error
  if (error) return { students: [], error: error.message }
  const levelByStudent = new Map(((progressRes.data ?? []) as StudentProgress[]).map((p) => [p.student_id, p.level_name]))
  const students = ((studentsRes.data ?? []) as Student[])
    .map((student) => ({ student, levelName: levelByStudent.get(student.id) ?? student.levels?.name ?? null }))
    .sort((a, b) => a.student.full_name.localeCompare(b.student.full_name))
  return { students, error: null }
}

/** Every active RoboThink student at a centre — the list notes are written
 *  for. Notes are per week, not per day, so this is not limited to who
 *  attended on any one date. */
export async function loadCreativeWeekCentreStudents(
  centreId: string,
): Promise<{ students: Student[]; error: string | null }> {
  const { data, error } = await fetchAllRows(() =>
    supabase.from('students').select('id,full_name,centre_id,brand,active').eq('centre_id', centreId).eq('brand', 'robothink').eq('active', true).order('full_name'),
  )
  if (error) return { students: [], error: error.message }
  return { students: (data ?? []) as Student[], error: null }
}

/** Creative Week attendance marks for a centre across a week — the
 *  numbers behind the weekly summary. Bounded to the seven days. */
export async function loadCreativeWeekAttendance(
  centreId: string,
  startDate: string,
  endDate: string,
): Promise<{ marks: Pick<Attendance, 'student_id' | 'date' | 'status'>[]; error: string | null }> {
  const { data, error } = await supabase
    .from('attendance')
    .select('student_id,date,status')
    .eq('centre_id', centreId)
    .eq('session_type', 'creative_week')
    .gte('date', startDate)
    .lte('date', endDate)
    .in('status', ['Arrived', 'Completed'])
  if (error) return { marks: [], error: error.message }
  return { marks: (data ?? []) as Pick<Attendance, 'student_id' | 'date' | 'status'>[], error: null }
}
