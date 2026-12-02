import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'
import { fetchAllRows, queryInBatches } from '../lib/pagination'
import { invalidateDashboardCache } from '../lib/dashboardCache'
import { PageHeader, LoadingPanel, ErrorPanel, EmptyState, SubscriptionBadge } from '../components/ui'
import { RobotBadge } from '../components/RobotArt'
import LessonsToday from '../components/LessonsToday'
import { isRemediationDue } from '../lib/assessment'
import FeedbackControl from '../components/FeedbackControl'
import AddToRegister from '../components/AddToRegister'
import AssessmentPanel from '../components/AssessmentPanel'
import SessionEntryRow from '../components/SessionEntryRow'
import BulkActionBar from '../components/BulkActionBar'
import BulkAttendanceModal from '../components/BulkAttendanceModal'
import BulkSessionModal from '../components/BulkSessionModal'
import BulkFeedbackModal from '../components/BulkFeedbackModal'
import CollapsiblePanel from '../components/CollapsiblePanel'
import { todayISO, dayName, formatDisplayDate, addDays, formatTime12h, formatShortDate } from '../lib/dates'
import { levelLabel } from '../lib/curriculum'
import { loadCurriculum } from '../lib/curriculumData'
import { findOutstandingFeedback, FEEDBACK_SHORT } from '../lib/feedback'
import { isExpectedOnDate, slotOnDate } from '../lib/attendanceStats'
import { closureName } from '../lib/ukHolidays'
import { attendanceState, registerCompleteness, needsLeftAsideReminder } from '../lib/attendedSessionsUi'
import { resolveFeedbackTarget } from '../lib/bulkActions'
import { useCentres } from '../lib/centres'
import { useBrand } from '../lib/brand'
import {
  buildProgressionAttempts,
  completedLessonDates,
  resolveExpectedLesson,
  type ProgressionOverrideCheckpoint,
  type ProgressionAttempt,
} from '../lib/expectedLesson'
import { weekForDate } from '../lib/creativeWeek'
import { loadCreativeWeeks } from '../lib/creativeWeekData'
import type {
  Attendance,
  AttendedSession,
  CreativeWeek,
  FeedbackSheet,
  Lesson,
  Level,
  LessonRecord,
  RemediationPlan,
  Student,
  StudentProgress,
  StudentProject,
} from '../types'

/** Initial-avatar tints cycle through the four brand colours so the
 *  register reads as a set of distinct students, not a blue grid.
 *  Decorative only — never a status signal. */
const AVATAR_TINTS = [
  { bg: 'var(--rt-blue-tint)', fg: 'var(--rt-link)' },
  { bg: 'var(--rt-green-tint)', fg: 'var(--rt-green)' },
  { bg: 'var(--rt-yellow-tint)', fg: '#8a6d00' },
  { bg: 'var(--rt-red-tint)', fg: 'var(--rt-red)' },
] as const

interface RosterEntry extends Student {
  attendance: Attendance | null
  progress: StudentProgress | null
  plan: RemediationPlan | null
  feedback: FeedbackSheet | null
  sessionsToday: AttendedSession[]
  mostRecentSession: AttendedSession | null
  /** All attempts from the session ledger and unlinked legacy lesson records. */
  lessonRecords: LessonRecord[]
  sessionHistory: AttendedSession[]
  progressionOverrides: ProgressionOverrideCheckpoint[]
  projects: StudentProject[]
}

export default function Register() {
  const { selectedCentreId, selectedCentre, isAllCentres } = useCentres()
  const { activeBrand } = useBrand()
  const [searchParams] = useSearchParams()
  const requestedDate = searchParams.get('date')
  // ?date=YYYY-MM-DD lets other pages (e.g. the dashboard's "unmarked
  // sessions" list) open the register straight on the right day.
  const [date, setDate] = useState(requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : todayISO())
  const [offWeek, setOffWeek] = useState<Pick<Student, 'id' | 'full_name'>[]>([])
  const [roster, setRoster] = useState<RosterEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadedScope, setLoadedScope] = useState<string | null>(null)
  const requestId = useRef(0)
  const scope = JSON.stringify([date, selectedCentreId])
  const hasLoadedScope = loadedScope === scope
  const activeScope = useRef(scope)
  activeScope.current = scope
  const [error, setError] = useState<string | null>(null)
  const [levels, setLevels] = useState<Level[]>([])
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [curriculumLoading, setCurriculumLoading] = useState(true)
  const [curriculumError, setCurriculumError] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [feedbackByStudent, setFeedbackByStudent] = useState<Map<string, FeedbackSheet[]>>(new Map())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [bulkModal, setBulkModal] = useState<'attended' | 'absent' | 'lesson_outcome' | 'not_finished' | 'feedback' | null>(null)
  // The Creative Week covering the selected date, if one is set up.
  // Loaded once per brand — weeks are global, not per centre or date.
  const [weeks, setWeeks] = useState<CreativeWeek[]>([])
  useEffect(() => {
    if (activeBrand !== 'robothink') {
      setWeeks([])
      return
    }
    let cancelled = false
    void loadCreativeWeeks().then(({ weeks, error }) => {
      if (cancelled || error) return
      setWeeks(weeks)
    })
    return () => { cancelled = true }
  }, [activeBrand])
  const activeWeek = activeBrand === 'robothink' ? weekForDate(weeks, date) : null

  const refreshCurriculum = useCallback(async () => {
    setCurriculumLoading(true)
    setCurriculumError(null)
    try {
      const { levels: lv, lessons: le } = await loadCurriculum()
      setLevels(lv)
      setLessons(le)
    } catch (failure) {
      setCurriculumError(failure && typeof failure === 'object' && 'message' in failure ? String(failure.message) : 'Unable to load curriculum')
    } finally {
      setCurriculumLoading(false)
    }
  }, [])

  useEffect(() => { void refreshCurriculum() }, [refreshCurriculum])

  const loadRoster = useCallback(async (forDate: string) => {
    const requestedScope = JSON.stringify([forDate, selectedCentreId])
    if (activeScope.current !== requestedScope) return
    const request = ++requestId.current
    const isCurrent = () => request === requestId.current && activeScope.current === requestedScope
    setLoading(true)
    setError(null)
    try {
      const dow = dayName(forDate)

      // Active students only — inactive students never appear in the normal
      // Register or its completeness counts.
      // A student can have several weekly sessions, so find everyone with a
      // session today from their schedule rows, plus anyone whose single
      // preferred day is today (students without schedule rows).
      const { data: slotRows, error: slotsError } = await fetchAllRows(() => supabase.from('student_schedules').select('student_id').eq('day_of_week', dow).eq('active', true).order('id'))
      if (!isCurrent()) return
      if (slotsError) throw slotsError
      const slotIds = [...new Set((slotRows ?? []).map((r) => r.student_id as string))]
      let scheduledQuery = supabase
        .from('students')
        .select('*, levels(name), subscriptions(name), student_schedules(day_of_week,start_time,active)')
        .eq('active', true)
      scheduledQuery = slotIds.length > 0 ? scheduledQuery.or(`preferred_day.eq.${dow},id.in.(${slotIds.join(',')})`) : scheduledQuery.eq('preferred_day', dow)
      if (selectedCentreId) scheduledQuery = scheduledQuery.eq('centre_id', selectedCentreId)
      scheduledQuery = scheduledQuery.order('id')
      let attendanceQuery = supabase.from('attendance').select('*').eq('date', forDate)
      if (selectedCentreId) attendanceQuery = attendanceQuery.eq('centre_id', selectedCentreId)
      attendanceQuery = attendanceQuery.order('id')
      const [scheduledRows, attendanceRows] = await Promise.all([
        fetchAllRows(() => scheduledQuery),
        fetchAllRows(() => attendanceQuery),
      ])
      if (!isCurrent()) return
      if (scheduledRows.error) throw scheduledRows.error
      if (attendanceRows.error) throw attendanceRows.error
      const scheduled = scheduledRows.data
      const att = attendanceRows.data
      const attendance = (att ?? []) as Attendance[]
      // Fortnightly students only appear in their "on" weeks. Off-week students
      // who nevertheless have an attendance row today are picked up as extras.
      // Show each student at the time of TODAY's session, not their first one.
      const scheduledAll = ((scheduled ?? []) as Student[])
        .map((s) => ({ ...s, preferred_day: dow, preferred_time: slotOnDate(s, forDate)?.time ?? s.preferred_time }))
        .sort((a, b) => (a.preferred_time ?? '').localeCompare(b.preferred_time ?? '') || a.full_name.localeCompare(b.full_name))
      const expectedToday = scheduledAll.filter((s) => isExpectedOnDate(s, forDate))
      const attendedIds = new Set(attendance.map((a) => a.student_id))
      const offWeekEntries = scheduledAll.filter((s) => !isExpectedOnDate(s, forDate) && !attendedIds.has(s.id)).map((s) => ({ id: s.id, full_name: s.full_name }))
      const scheduledIds = new Set(expectedToday.map((s) => s.id))
      // Catch-up/special students: anyone with an attendance row for this
      // date who wasn't already in the normal scheduled list. Restricted to
      // active students, same as the scheduled query.
      const extraIds = [...new Set(attendance.map((a) => a.student_id))].filter((id) => !scheduledIds.has(id))
      let extras: Student[] = []
      if (extraIds.length) {
        let extrasQuery = supabase
          .from('students')
          .select('*, levels(name), subscriptions(name)')
          .in('id', extraIds)
          .eq('active', true)
        if (selectedCentreId) extrasQuery = extrasQuery.eq('centre_id', selectedCentreId)
        extrasQuery = extrasQuery.order('id')
        const { data: extraData, error: extraErr } = await fetchAllRows(() => extrasQuery)
        if (!isCurrent()) return
        if (extraErr) {
          setError(extraErr.message)
          setLoading(false)
          return
        }
        extras = (extraData ?? []) as Student[]
      }

      const everyone = [...expectedToday, ...extras]
      const ids = everyone.map((s) => s.id)

      let progress: StudentProgress[] = []
      let plans: RemediationPlan[] = []
      let feedbackSheets: FeedbackSheet[] = []
      let sessionsForDate: AttendedSession[] = []
      let recentSessions: AttendedSession[] = []
      let lessonRecords: LessonRecord[] = []
      let progressionOverrides: (ProgressionOverrideCheckpoint & { student_id: string })[] = []
      let projects: StudentProject[] = []

      if (ids.length) {
        const [progRes, planRes, feedbackRes, sessionsRes, recentRes, lessonRecordsRes, overridesRes, projectsRes] = await Promise.all([
          queryInBatches(ids, (batch) => fetchAllRows(() => supabase.from('student_progress').select('*').in('student_id', batch).order('student_id'))),
          queryInBatches(ids, (batch) => fetchAllRows(() => supabase
            .from('remediation_plans')
            .select('*, assessment:assessments!remediation_plans_assessment_id_fkey(notes)')
            .in('student_id', batch)
            .in('status', ['required', 'in_progress', 'ready_for_reassessment', 'intervention_required']).order('id'))),
          // Outstanding feedback, by student_id only — deliberately NOT
          // filtered by date/schedule, so it follows the student to
          // whatever session they next appear at (normal day, catch-up, or
          // any other day).
          queryInBatches(ids, (batch) => fetchAllRows(() => supabase.from('feedback_sheets').select('*').in('student_id', batch).neq('status', 'given').order('id'))),
          // Existing sessions for THIS date — loading/reloading the
          // register must reflect what's already saved, never create new
          // ones just by opening the page.
          queryInBatches(ids, (batch) => fetchAllRows(() => supabase.from('attended_sessions').select('*, assessment_records:assessments(result)').eq('date', forDate).in('student_id', batch).order('id'))),
          // All sessions, across all dates, are the per-occurrence progression
          // ledger. The selected Register date must never limit lesson history.
          // Only the columns the progression derivation reads — the history
          // stays full, the payload gets smaller.
          queryInBatches(ids, (batch) => fetchAllRows(() => supabase
            .from('attended_sessions')
            .select('id,student_id,date,session_number,actual_lesson_id,outcome,lesson_record_id,created_at,left_aside,left_aside_identifier')
            .in('student_id', batch)
            .order('date', { ascending: false })
            .order('session_number', { ascending: false }).order('id'))),
          // lesson_records is unique per student/level/lesson, not an attempt
          // ledger. Load both statuses for legacy SQL-backfilled attempts which
          // have no corresponding attended_sessions row.
          queryInBatches(ids, (batch) => fetchAllRows(() => supabase.from('lesson_records').select('id,student_id,level_id,lesson_number,date,status,created_at').in('student_id', batch).order('id'))),
          // Explicit staff progression changes are history checkpoints.
          queryInBatches(ids, (batch) => fetchAllRows(() => supabase
            .from('progress_overrides')
            .select('student_id,new_level_id,new_lesson,created_at')
            .in('student_id', batch)
            .order('created_at', { ascending: false }).order('id'))),
          queryInBatches(ids, (batch) => fetchAllRows(() => supabase.from('student_project_durations').select('*').in('student_id', batch).order('start_date', { ascending: false }).order('id'))),
        ])
        if (!isCurrent()) return
        const rosterError = progRes.error ?? planRes.error ?? feedbackRes.error ?? sessionsRes.error ?? recentRes.error ?? lessonRecordsRes.error ?? overridesRes.error ?? projectsRes.error
        if (rosterError) throw rosterError
        progress = (progRes.data ?? []) as StudentProgress[]
        plans = (planRes.data ?? []) as RemediationPlan[]
        feedbackSheets = (feedbackRes.data ?? []) as FeedbackSheet[]
        sessionsForDate = (sessionsRes.data ?? []) as AttendedSession[]
        recentSessions = (recentRes.data ?? []) as AttendedSession[]
        lessonRecords = (lessonRecordsRes.data ?? []) as LessonRecord[]
        progressionOverrides = (overridesRes.data ?? []) as (ProgressionOverrideCheckpoint & { student_id: string })[]
        projects = (projectsRes.data ?? []) as StudentProject[]
      }

      const progMap = new Map(progress.map((p) => [p.student_id, p]))
      const planMap = new Map(plans.map((p) => [p.student_id, p]))
      const attMap = new Map(attendance.map((a) => [a.student_id, a]))
      const feedbackByStudentMap = new Map<string, FeedbackSheet[]>()
      for (const f of feedbackSheets) {
        feedbackByStudentMap.set(f.student_id, [...(feedbackByStudentMap.get(f.student_id) ?? []), f])
      }
      const sessionsByStudent = new Map<string, AttendedSession[]>()
      for (const s of sessionsForDate) {
        sessionsByStudent.set(s.student_id, [...(sessionsByStudent.get(s.student_id) ?? []), s].sort((a, b) => a.session_number - b.session_number))
      }
      const mostRecentByStudent = new Map<string, AttendedSession>()
      for (const s of recentSessions) {
        if (!mostRecentByStudent.has(s.student_id)) mostRecentByStudent.set(s.student_id, s)
      }
      const lessonRecordsByStudent = new Map<string, LessonRecord[]>()
      for (const lr of lessonRecords) {
        lessonRecordsByStudent.set(lr.student_id, [...(lessonRecordsByStudent.get(lr.student_id) ?? []), lr])
      }
      const overridesByStudent = new Map<string, ProgressionOverrideCheckpoint[]>()
      for (const override of progressionOverrides) {
        overridesByStudent.set(override.student_id, [
          ...(overridesByStudent.get(override.student_id) ?? []),
          { new_level_id: override.new_level_id, new_lesson: override.new_lesson, created_at: override.created_at },
        ])
      }

      const entries: RosterEntry[] = everyone.map((s) => ({
        ...s,
        attendance: attMap.get(s.id) ?? null,
        progress: progMap.get(s.id) ?? null,
        plan: planMap.get(s.id) ?? null,
        feedback: findOutstandingFeedback(feedbackByStudentMap.get(s.id) ?? []),
        sessionsToday: sessionsByStudent.get(s.id) ?? [],
        mostRecentSession: mostRecentByStudent.get(s.id) ?? null,
        lessonRecords: lessonRecordsByStudent.get(s.id) ?? [],
        sessionHistory: recentSessions.filter((session) => session.student_id === s.id),
        progressionOverrides: overridesByStudent.get(s.id) ?? [],
        projects: projects.filter((project) => project.student_id === s.id),
      }))

      entries.sort((a, b) => {
        const aSched = isExpectedOnDate(a, forDate) ? 0 : 1
        const bSched = isExpectedOnDate(b, forDate) ? 0 : 1
        if (aSched !== bSched) return aSched - bSched
        return (a.preferred_time ?? '').localeCompare(b.preferred_time ?? '')
      })
      setOffWeek(offWeekEntries)
      setFeedbackByStudent(feedbackByStudentMap)
      setLoadedScope(JSON.stringify([forDate, selectedCentreId]))
      setRoster(entries)
      setLoading(false)
    } catch (failure) {
      if (!isCurrent()) return
      setError(failure && typeof failure === 'object' && 'message' in failure ? String(failure.message) : 'Unable to load register')
      setLoading(false)
    }
  }, [selectedCentreId])

  // Every save on this page changes what the dashboard shows, so drop its
  // cached payload at the same time as reloading this roster.
  const handleRosterChanged = useCallback(() => {
    invalidateDashboardCache()
    void loadRoster(date)
  }, [date, loadRoster])

  useEffect(() => {
    void loadRoster(date)
    return () => { requestId.current++ }
  }, [date, loadRoster])

  useEffect(() => {
    setSelected(new Set())
  }, [date, selectedCentreId, query, statusFilter])

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const visibleRoster = useMemo(() => {
    const search = query.trim().toLowerCase()
    return roster.filter((student) => {
      if (search && !student.full_name.toLowerCase().includes(search)) return false
      const state = attendanceState(student.attendance?.status)
      return statusFilter === 'all' || state === statusFilter ||
        // A Creative Week session needs no session details: the attendance
        // mark is the whole record.
        (statusFilter === 'missing_details' && state === 'attended' && student.attendance?.session_type !== 'creative_week' && student.sessionsToday.length === 0)
    })
  }, [roster, query, statusFilter])
  const visibleIds = useMemo(() => new Set(visibleRoster.map((student) => student.id)), [visibleRoster])
  const selectedRoster = useMemo(() => visibleRoster.filter((s) => selected.has(s.id)), [visibleRoster, selected])

  // Derive one recommendation from the full dated attempt history, independent
  // of the selected Register date, then pass that same value to the summary and
  // session row. History replaces the stored pointer for normal progression;
  // all other states use that same stored pointer in both sections.
  const progressionAttemptsByStudent = useMemo(() => {
    const byStudent = new Map<string, ProgressionAttempt[]>()
    for (const s of roster) {
      byStudent.set(s.id, buildProgressionAttempts(s.sessionHistory, s.lessonRecords, lessons))
    }
    return byStudent
  }, [roster, lessons])

  const previouslyCompletedByStudent = useMemo(() => {
    const byStudent = new Map<string, Map<number, Map<number, string>>>()
    for (const [studentId, attempts] of progressionAttemptsByStudent) {
      byStudent.set(studentId, completedLessonDates(attempts))
    }
    return byStudent
  }, [progressionAttemptsByStudent])

  const expectedLessons = useMemo(() => {
    const byStudent = new Map<string, Lesson | null>()
    const lessonById = new Map(lessons.map((lesson) => [lesson.id, lesson]))
    for (const s of roster) {
      const resolution = resolveExpectedLesson(
        {
          currentLevelId: s.current_level_id,
          currentKind: s.progress?.current_kind ?? null,
          overrideNextLesson: s.override_next_lesson,
          attempts: progressionAttemptsByStudent.get(s.id) ?? [],
          progressionOverrides: s.progressionOverrides,
        },
        levels,
        lessons,
      )
      const storedLesson = s.current_lesson_id ? lessonById.get(s.current_lesson_id) ?? null : null
      byStudent.set(s.id, resolution.source === 'history' ? resolution.lesson : storedLesson)
    }
    return byStudent
  }, [roster, levels, lessons, progressionAttemptsByStudent])

  const attendanceCandidates = useMemo(
    () => selectedRoster.map((s) => ({ id: s.id, full_name: s.full_name, status: s.attendance?.status, sessionCount: s.sessionsToday.length })),
    [selectedRoster],
  )
  const sessionCandidates = useMemo(
    () =>
      selectedRoster.map((s) => ({
        id: s.id,
        full_name: s.full_name,
        status: s.attendance?.status,
        sessionCount: s.sessionsToday.length,
        currentLessonId: expectedLessons.has(s.id) ? expectedLessons.get(s.id)?.id ?? null : s.current_lesson_id,
        currentLevelId: expectedLessons.has(s.id) ? expectedLessons.get(s.id)?.level_id ?? s.current_level_id : s.current_level_id,
      })),
    [selectedRoster, expectedLessons],
  )
  const feedbackCandidates = useMemo(
    () =>
      selectedRoster.map((s) => {
        const { targetSessionNumber, feedbackId } = resolveFeedbackTarget(s.sessionsToday, feedbackByStudent.get(s.id) ?? [])
        return {
          id: s.id,
          full_name: s.full_name,
          status: s.attendance?.status,
          sessionCount: s.sessionsToday.length,
          targetSessionNumber,
          feedbackId,
        }
      }),
    [selectedRoster, feedbackByStudent],
  )

  const feedbackOutstanding = useMemo(() => roster.filter((s) => s.feedback != null), [roster])
  const buildReminders = useMemo(() => roster.filter((s) => needsLeftAsideReminder(s.mostRecentSession)), [roster])
  const isHistorical = date < todayISO()
  const isFuture = date > todayISO()
  const completeness = useMemo(() => registerCompleteness(roster.map((s) => ({ status: s.attendance?.status }))), [roster])

  const timeGroups = useMemo(() => {
    const groups = new Map<string, RosterEntry[]>()
    for (const s of roster) {
      const key = s.preferred_time ?? ''
      groups.set(key, [...(groups.get(key) ?? []), s])
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [roster])

  if (curriculumLoading) return <LoadingPanel label="Loading lesson choices…" />
  if (curriculumError) return <ErrorPanel message={curriculumError} onRetry={() => void refreshCurriculum()} />

  // Keep same-scope session rows mounted: they own unsaved student drafts.
  // Switching date or centre must instead load a fresh roster.
  if (!hasLoadedScope && !error) return <LoadingPanel label="Loading register…" />
  if (!hasLoadedScope && error) return <ErrorPanel message={error} onRetry={() => void loadRoster(date)} />

  return (
    <div>
      <PageHeader
        title="Register"
        subtitle={`${formatDisplayDate(date)} · ${isAllCentres ? 'All centres' : selectedCentre?.name ?? 'Centre unavailable'}${isHistorical ? ' · Historical' : isFuture ? ' · Upcoming' : ''}`}
        accent="green"
        eyebrow="Daily register"
        mascot={<RobotBadge className="w-12 h-12 sm:w-16 sm:h-16" />}
        actions={<button className="btn-primary" onClick={() => setShowAdd(true)}>+ Add to register</button>}
      />

      <section className="register-toolbar sticky top-0 z-20 card p-3 mb-4 shadow-sm" aria-label="Register controls">
        <div className="register-toolbar-date">
          <button className="btn-ghost" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day">
            <span aria-hidden>←</span><span className="sr-only sm:not-sr-only"> Prev</span>
          </button>
          <input
            type="date"
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className="min-w-0 w-full p-2 border border-slate-200 rounded-lg text-sm"
            aria-label="Select register date"
          />
          <button className="btn-ghost" onClick={() => setDate(addDays(date, 1))} aria-label="Next day">
            <span className="sr-only sm:not-sr-only">Next </span><span aria-hidden>→</span>
          </button>
          {date !== todayISO() && (
            <button className="btn-ghost register-toolbar-today" onClick={() => setDate(todayISO())}>
              Today
            </button>
          )}
        </div>
        <div className="register-toolbar-filters">
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a student…" aria-label="Search register students" className="min-w-0 w-full p-2 border border-slate-200 rounded-lg text-sm" />
          <div className="register-toolbar-filter-options">
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter register by attendance" className="min-w-0 flex-1 p-2 border border-slate-200 rounded-lg text-sm">
            <option value="all">All students</option>
            <option value="not_entered">Not entered</option>
            <option value="attended">Attended</option>
            <option value="absent">Absent</option>
            <option value="missing_details">Missing session details</option>
          </select>
          {(query || statusFilter !== 'all') && <button className="btn-ghost" onClick={() => { setQuery(''); setStatusFilter('all') }}>Clear filters</button>}
          </div>
          <span className="register-toolbar-count text-xs text-slate-600" role="status">Showing {visibleRoster.length} of {roster.length}</span>
        </div>
      </section>

      {loading && <p className="mb-3 text-sm text-slate-600" role="status">Updating register… Your unfinished entries are kept.</p>}
      {error && (
        <div className="mb-4">
          <p className="mb-2 text-sm text-slate-600">The register could not refresh. Your unfinished entries are still here; retry to see the latest saved records.</p>
          <ErrorPanel message={error} onRetry={() => void loadRoster(date)} />
        </div>
      )}

      {activeWeek && (
        <p className="mb-4 rounded-lg bg-[color:var(--rt-blue-tint)] px-3 py-2 text-sm">
          <span className="font-semibold">Creative Week — {activeWeek.theme}.</span> Mark sessions as Creative Week
          instead of a normal lesson; the next lesson stays put unless a build also completes one.
          {' '}<Link to="/creative-week" className="font-medium hover:underline">Voting &amp; notes →</Link>
        </p>
      )}

      {closureName(date) && (
        <p className="mb-4 rounded-lg bg-[color:var(--rt-yellow-tint)] px-3 py-2 text-sm">
          <span className="font-semibold">{closureName(date)}.</span> Centres are normally closed, so nobody is expected today.
          If a session did run, use “+ Add to register” for the students who came.
        </p>
      )}

      {offWeek.length > 0 && (
        <details className="mb-4 text-sm text-slate-600 card px-3 py-2">
          <summary className="cursor-pointer select-none">
            {offWeek.length} fortnightly student{offWeek.length === 1 ? ' is' : 's are'} off this week
          </summary>
          <p className="mt-2 text-slate-600">
            {offWeek.map((s) => s.full_name).join(', ')}. They are not counted as absent. If one turns up anyway, use
            “+ Add to register”.
          </p>
        </details>
      )}

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <span className="badge bg-[color:var(--rt-blue-tint)] text-[color:var(--rt-link)]" aria-label="Register completeness">
          {completeness.recorded} / {completeness.total} recorded
        </span>
        {completeness.notEntered > 0 && (
          <span className="badge badge-assess">{completeness.notEntered} not entered yet</span>
        )}
      </div>

      {selectedRoster.length > 0 && (
        <BulkActionBar
          count={selectedRoster.length}
          onSelectAll={() => setSelected(new Set(visibleRoster.map((s) => s.id)))}
          onClear={() => setSelected(new Set())}
          onMarkAttended={() => setBulkModal('attended')}
          onMarkAbsent={() => setBulkModal('absent')}
          onLessonOutcome={() => setBulkModal('lesson_outcome')}
          onNotFinished={() => setBulkModal('not_finished')}
          onFeedback={() => setBulkModal('feedback')}
        />
      )}

      {buildReminders.length > 0 && (
        <CollapsiblePanel title="Builds left aside" countLabel={`${buildReminders.length} to collect`} accent="yellow">
          <ul className="flex flex-col gap-1">
            {buildReminders.map((s) => (
              <li key={s.id} className="text-sm">
                <Link to={`/students/${s.id}`} className="font-medium hover:underline">{s.full_name}</Link>
                {' — use build '}
                <strong>{s.mostRecentSession?.left_aside_identifier}</strong>
                {' to finish the lesson'}
                {s.mostRecentSession?.date && <span className="text-slate-600"> (left {formatShortDate(s.mostRecentSession.date)})</span>}
              </li>
            ))}
          </ul>
        </CollapsiblePanel>
      )}

      {feedbackOutstanding.length > 0 && (
        <CollapsiblePanel title="Feedback reminders" countLabel={`${feedbackOutstanding.length} outstanding`} accent="red">
          <ul className="flex flex-col gap-1.5">
            {feedbackOutstanding.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 text-sm">
                <span>
                  <Link to={`/students/${s.id}`} className="font-medium hover:underline">{s.full_name}</Link>
                  {' — '}
                  {FEEDBACK_SHORT[s.feedback!.status]}
                </span>
                <FeedbackControl
                  feedbackId={s.feedback!.id}
                  status={s.feedback!.status}
                  studentName={s.full_name}
                  onChanged={handleRosterChanged}
                  variant="full"
                />
              </li>
            ))}
          </ul>
        </CollapsiblePanel>
      )}

      {visibleRoster.length > 0 && (
        <div className="flex items-center gap-2 mb-3 px-1">
          <label className="flex items-center gap-1.5 text-sm text-slate-600">
            <input
              type="checkbox"
              aria-label="Select all visible students"
              checked={selectedRoster.length === visibleRoster.length}
              onChange={(e) => setSelected(e.target.checked ? new Set(visibleRoster.map((s) => s.id)) : new Set())}
            />
            Select all shown
          </label>
        </div>
      )}

      <LessonsToday roster={visibleRoster.map((s) => ({ ...s, expectedLesson: expectedLessons.get(s.id) }))} levels={levels} />

      {roster.length > 0 && visibleRoster.length === 0 && <EmptyState title="No students match" hint="Clear the search or attendance filter to show everyone again." />}

      {roster.length === 0 ? (
        <EmptyState
          title="No students scheduled or attending"
          hint={`Nobody active has ${dayName(date)} as their preferred day and there are no attendance records for this date.`}
          robot
        />
      ) : (
        <div className="flex flex-col gap-4">
          {timeGroups.map(([time, entries]) => (
            <div key={time || 'no-time'} className={entries.some((student) => visibleIds.has(student.id)) ? '' : 'hidden'}>
              <div className="section-head mb-2 px-1">
                <h3 className="font-display font-extrabold text-lg text-slate-700">{formatTime12h(time)}</h3>
                <span className="badge">{entries.filter((student) => visibleIds.has(student.id)).length} shown</span>
              </div>
              <div className="card divide-y divide-slate-100">
                {entries.map((s, index) => {
                  const avatarTint = AVATAR_TINTS[index % AVATAR_TINTS.length]
                  const sessionFeedbackMap = new Map(
                    (feedbackByStudent.get(s.id) ?? [])
                      .filter((f) => f.attended_session_id)
                      .map((f) => [f.attended_session_id as string, f]),
                  )
                  const expected = expectedLessons.get(s.id)
                  return (
                    <div key={s.id} className={visibleIds.has(s.id) ? "row-hover p-3 sm:p-4 flex flex-col gap-3" : "hidden"}>
                      <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                          <input
                            type="checkbox"
                            className="w-5 h-5 shrink-0"
                            checked={selected.has(s.id)}
                            onChange={() => toggleSelected(s.id)}
                            aria-label={`Select ${s.full_name}`}
                          />
                          <div className="w-10 h-10 rounded-xl flex items-center justify-center text-sm font-bold shrink-0 shadow-sm" style={{ background: avatarTint.bg, color: avatarTint.fg }}>
                            {s.full_name.split(' ').map((n) => n[0]).slice(0, 2).join('')}
                          </div>
                          <div className="min-w-0">
                            <div className="font-semibold flex items-center gap-2 flex-wrap">
                              <Link to={`/students/${s.id}`} className="hover:underline">{s.full_name}</Link>
                              {s.attendance?.session_type === 'catch_up' && <span className="badge">Catch-up</span>}
                              {s.attendance?.session_type === 'special' && <span className="badge">Special session</span>}
                              {s.attendance?.session_type === 'creative_week' && <span className="badge">Creative Week</span>}
                              {!s.attendance && !isExpectedOnDate(s, date) && <span className="badge">Catch-up</span>}
                              {!expected && !s.current_lesson_id && !isRemediationDue(s.plan) && (
                                <Link to={`/students/${s.id}`} className="badge badge-assess hover:underline">No lesson set · choose</Link>
                              )}
                            </div>
                            <p className="mt-0.5 text-sm text-slate-700 break-words">
                            {isRemediationDue(s.plan)
                              ? `Remediation lesson ${s.plan.lessons_completed + 1} of ${s.plan.lessons_required} due`
                              : expected ? `Lesson ${expected.lesson_number} — ${expected.title}` : 'No recommended lesson set'}
                          </p>
                            <div className="mt-1 text-xs text-slate-600 flex items-center flex-wrap gap-x-2 gap-y-1">
                              <span>{levelLabel({ name: levels.find((level) => level.id === expected?.level_id)?.name ?? s.progress?.level_name ?? s.levels?.name ?? '—' })}</span>
                              <SubscriptionBadge subscriptionId={s.subscription_id} />
                            </div>
                          </div>
                        </div>
                      </div>

                      <SessionEntryRow
                        student={s}
                        date={date}
                        dayLabel={dayName(date)}
                        levels={levels}
                        lessons={lessons}
                        attendance={s.attendance}
                        sessionsToday={s.sessionsToday}
                        projects={s.projects}
                        plan={s.plan}
                        feedbackBySessionId={sessionFeedbackMap}
                        expectedLesson={expected}
                        previouslyCompleted={previouslyCompletedByStudent.get(s.id) ?? new Map()}
                        creativeWeek={activeWeek}
                        onChanged={handleRosterChanged}
                      />

                      {(s.plan || s.pending_assessment_point_id != null || (s.progress && s.progress.current_kind !== 'normal' && s.progress.current_kind !== 'complete')) && (
                        <AssessmentPanel
                          studentId={s.id}
                          pendingAssessmentPointId={s.pending_assessment_point_id}
                          focusTopic={s.progress?.focus_topic ?? null}
                          plan={s.plan}
                          date={date}
                          attended={s.attendance?.status === 'Arrived' || s.attendance?.status === 'Completed'}
                          onDone={handleRosterChanged}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {showAdd && (
        <AddToRegister
          date={date}
          dayLabel={dayName(date)}
          excludeIds={new Set(roster.map((r) => r.id))}
          creativeWeek={activeWeek}
          onAdded={() => {
            setShowAdd(false)
            handleRosterChanged()
          }}
          onClose={() => setShowAdd(false)}
        />
      )}

      {(bulkModal === 'attended' || bulkModal === 'absent') && (
        <BulkAttendanceModal
          target={bulkModal === 'attended' ? 'Arrived' : 'Absent'}
          candidates={attendanceCandidates}
          date={date}
          dayLabel={dayName(date)}
          onDone={() => {
            setBulkModal(null)
            setSelected(new Set())
            handleRosterChanged()
          }}
          onClose={() => setBulkModal(null)}
        />
      )}

      {(bulkModal === 'lesson_outcome' || bulkModal === 'not_finished') && (
        <BulkSessionModal
          mode={bulkModal}
          candidates={sessionCandidates}
          date={date}
          levels={levels}
          lessons={lessons}
          onDone={() => {
            setBulkModal(null)
            setSelected(new Set())
            handleRosterChanged()
          }}
          onClose={() => setBulkModal(null)}
        />
      )}

      {bulkModal === 'feedback' && (
        <BulkFeedbackModal
          candidates={feedbackCandidates}
          onDone={() => {
            setBulkModal(null)
            setSelected(new Set())
            handleRosterChanged()
          }}
          onClose={() => setBulkModal(null)}
        />
      )}
    </div>
  )
}

