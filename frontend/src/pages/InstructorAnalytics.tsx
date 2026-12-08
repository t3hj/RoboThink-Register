import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchAllRows, queryInBatches } from '../lib/pagination'
import { supabase } from '../lib/supabaseClient'
import { useBrand } from '../lib/brand'
import { useCentres } from '../lib/centres'
import { PageHeader, StatCard, LoadingPanel, ErrorPanel, EmptyState, StatusBadge } from '../components/ui'
import { todayISO, addDays, formatShortDate } from '../lib/dates'
import { parseLevelName } from '../lib/curriculum'
import { attendancePercentage, attendanceFlag, FLAG_LABELS, rateFromSummary, summariseRange, isExpectedOnDate } from '../lib/attendanceStats'
import { instructorProgression, STUCK_WINDOW_DAYS } from '../lib/instructorAnalytics'
import { PROGRESS_KIND_LABELS } from '../lib/managementAnalytics'
import { AttendanceTrendChart, lastTwelveWeekStarts, weeklyAttendancePoints } from '../components/AnalyticsCharts'
import type { Attendance, AttendedSession, Student, StudentProgress } from '../types'

export default function InstructorAnalytics() {
  const { selectedCentreId, selectedCentre, isAllCentres, loading: centresLoading, error: centresError, refresh: refreshCentres } = useCentres()
  const { activeBrand } = useBrand()
  const today = todayISO()
  const scope = JSON.stringify([today, activeBrand, selectedCentreId, isAllCentres, centresLoading, centresError])
  const activeScope = useRef(scope)
  activeScope.current = scope
  const requestId = useRef(0)
  const [students, setStudents] = useState<Student[]>([])
  const [progress, setProgress] = useState<StudentProgress[]>([])
  const [todayAttendance, setTodayAttendance] = useState<Attendance[]>([])
  const [weekAttendance, setWeekAttendance] = useState<Attendance[]>([])
  const [trendAttendance, setTrendAttendance] = useState<Attendance[]>([])
  const [recentSessions, setRecentSessions] = useState<Pick<AttendedSession, 'id' | 'student_id' | 'date' | 'outcome'>[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [selectedStudentId, setSelectedStudentId] = useState('')
  const [studentHistory, setStudentHistory] = useState<Attendance[]>([])
  const [historyError, setHistoryError] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)

  const weekStart = addDays(today, -6)
  const weekStarts = useMemo(() => lastTwelveWeekStarts(today), [today])
  const trendStart = weekStarts[0]
  // Attended sessions for the stuck check: the last four weeks only.
  const stuckStart = addDays(today, -STUCK_WINDOW_DAYS)

  const load = useCallback(async () => {
    if (centresLoading || centresError || (!selectedCentreId && !isAllCentres)) return
    const requestedScope = JSON.stringify([today, activeBrand, selectedCentreId, isAllCentres, centresLoading, centresError])
    const request = ++requestId.current
    const isCurrent = () => request === requestId.current && activeScope.current === requestedScope
    setLoading(true)
    setError(null)
    // First resolve the working centre's students. The student_progress view
    // exposes no centre_id, so its rows are read by student id below.
    const studentsFor = () => {
      let query = supabase.from('students').select('*, student_schedules(day_of_week,start_time,active)').eq('active', true).eq('brand', activeBrand).order('full_name').order('id')
      if (selectedCentreId) query = query.eq('centre_id', selectedCentreId)
      return query
    }
    const studentsRes = await fetchAllRows(studentsFor)
    if (!isCurrent()) return
    if (studentsRes.error) {
      setError(studentsRes.error.message ?? 'Unable to load analytics')
      setLoading(false)
      return
    }
    const students = (studentsRes.data ?? []) as Student[]
    const ids = students.map((student) => student.id)
    // Never fall back to an unfiltered query for an empty centre:
    // queryInBatches issues no reads for an empty id list.
    const attendanceFor = (batch: string[]) => {
      const query = supabase.from('attendance').select('*').in('student_id', batch).gte('date', trendStart).lte('date', today).order('id')
      return selectedCentreId ? query.eq('centre_id', selectedCentreId) : query
    }
    const [progressRes, trendRes, sessionsRes] = await Promise.all([
      queryInBatches(ids, (batch) => supabase.from('student_progress').select('*').in('student_id', batch).order('student_id')),
      queryInBatches(ids, attendanceFor),
      queryInBatches(ids, (batch) =>
        supabase.from('attended_sessions').select('id,student_id,date,outcome').in('student_id', batch).gte('date', stuckStart).order('date'),
      ),
    ])
    if (!isCurrent()) return
    if (progressRes.error || trendRes.error || sessionsRes.error) {
      setError(progressRes.error?.message ?? trendRes.error?.message ?? sessionsRes.error?.message ?? 'Unable to load analytics')
      setLoading(false)
      return
    }
    setStudents(students)
    setProgress((progressRes.data ?? []) as StudentProgress[])
    const marks = (trendRes.data ?? []) as Attendance[]
    setTodayAttendance(marks.filter(row => row.date === today))
    setWeekAttendance(marks.filter(row => row.date >= weekStart))
    setTrendAttendance(marks)
    setRecentSessions((sessionsRes.data ?? []) as Pick<AttendedSession, 'id' | 'student_id' | 'date' | 'outcome'>[])
    setLoading(false)
  }, [today, weekStart, trendStart, stuckStart, activeBrand, selectedCentreId, isAllCentres, centresLoading, centresError])

  useEffect(() => {
    void load()
  }, [load])

  // A student picked in one centre must not linger when the scope changes:
  // the history lookup below would otherwise fetch a student outside it.
  useEffect(() => {
    setSelectedStudentId('')
  }, [selectedCentreId, isAllCentres, activeBrand])

  useEffect(() => {
    if (!selectedStudentId) {
      setStudentHistory([])
      return
    }
    let cancelled = false
    setHistoryLoading(true)
    setHistoryError(false)
    setStudentHistory([])
    supabase
      .from('attendance')
      .select('*')
      .eq('student_id', selectedStudentId)
      .lte('date', today)
      .order('date', { ascending: false })
      .limit(30)
      .then(({ data, error }) => {
        if (cancelled) return
        setHistoryError(Boolean(error))
        if (!error) setStudentHistory((data ?? []) as Attendance[])
        setHistoryLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedStudentId, today])

  const expectedToday = useMemo(() => students.filter((s) => isExpectedOnDate(s, today)), [students, today])
  const expectedIds = useMemo(() => new Set(expectedToday.map((s) => s.id)), [expectedToday])
  const extraToday = useMemo(() => todayAttendance.filter((a) => !expectedIds.has(a.student_id)), [todayAttendance, expectedIds])
  const attMapToday = useMemo(() => new Map(todayAttendance.map((a) => [a.student_id, a])), [todayAttendance])

  const todayStats = useMemo(() => {
    const attended = todayAttendance.filter((a) => a.status === 'Arrived' || a.status === 'Completed').length
    const absent = todayAttendance.filter((a) => a.status === 'Absent').length
    const notArrived = expectedToday.filter((s) => (attMapToday.get(s.id)?.status ?? 'Not Arrived') === 'Not Arrived').length
    const pct = attended + absent ? Math.round((attended / (attended + absent)) * 100) : null
    const catchUp = todayAttendance.filter((a) => a.session_type === 'catch_up').length
    const special = todayAttendance.filter((a) => a.session_type === 'special').length
    const newToday = students.filter((s) => s.date_joined === today).length
    return { attended, absent, notArrived, pct, catchUp, special, newToday, expected: expectedToday.length + extraToday.length }
  }, [todayAttendance, expectedToday, extraToday, attMapToday, students, today])

  const weekStats = useMemo(() => {
    let expected = 0
    for (let i = 0; i < 7; i++) {
      const d = addDays(weekStart, i)
      expected += students.filter((s) => isExpectedOnDate(s, d)).length
    }
    const summary = summariseRange(trendAttendance, weekStart, today)
    const catchUp = weekAttendance.filter((a) => a.session_type === 'catch_up').length
    return { expected, attended: summary.attended + summary.extra, missed: summary.missed, catchUp, pct: rateFromSummary(summary) }
  }, [weekAttendance, trendAttendance, students, weekStart, today])

  const trendPoints = useMemo(() => weeklyAttendancePoints(trendAttendance, weekStarts), [trendAttendance, weekStarts])
  const attendanceFollowups = useMemo(() => {
    const rowsByStudent = new Map<string, Attendance[]>()
    for (const row of trendAttendance) rowsByStudent.set(row.student_id, [...(rowsByStudent.get(row.student_id) ?? []), row])
    const priority = { several_recent_missed: 0, missed_recently: 1, no_attendance_recently: 2 }
    return students
      .map((student) => ({
        student,
        flag: attendanceFlag({ rows: rowsByStudent.get(student.id) ?? [], today, hasSchedule: Boolean(student.preferred_day), frequency: student.attendance_pattern }),
      }))
      .filter((item): item is { student: Student; flag: keyof typeof FLAG_LABELS } => item.flag != null)
      .sort((a, b) => priority[a.flag] - priority[b.flag] || a.student.full_name.localeCompare(b.student.full_name))
  }, [students, trendAttendance, today])

  // Progression for this centre: stages, assessment/remediation, stuck
  // students, and the attendance rate per programme — all from the rows
  // already loaded above, plus the last four weeks of sessions.
  const progression = useMemo(
    () =>
      instructorProgression({
        students,
        progress,
        attendance: trendAttendance,
        sessions: recentSessions,
        from: trendStart,
        today,
      }),
    [students, progress, trendAttendance, recentSessions, trendStart, today],
  )
  const programmeRate = useMemo(
    () => new Map(progression.byProgramme.map((entry) => [entry.programme, entry.rate])),
    [progression],
  )

  const overview = useMemo(() => {
    const byLevel = new Map<string, number>()
    for (const s of students) {
      const prog = progress.find((p) => p.student_id === s.id)
      const programme = parseLevelName(prog?.level_name ?? s.levels?.name ?? 'Unknown').programme
      byLevel.set(programme, (byLevel.get(programme) ?? 0) + 1)
    }
    const bySub = new Map<number, number>()
    for (const s of students) if (s.subscription_id != null) bySub.set(s.subscription_id, (bySub.get(s.subscription_id) ?? 0) + 1)
    const newRecently = students.filter((s) => s.date_joined && s.date_joined >= addDays(today, -30)).length
    const currentlyAttending = todayAttendance.filter((a) => a.status === 'Arrived').length
    return { byLevel: [...byLevel.entries()], bySub, newRecently, currentlyAttending }
  }, [students, progress, today, todayAttendance])

  const selectedStudent = students.find((s) => s.id === selectedStudentId) ?? null
  const selectedPct = attendancePercentage(studentHistory)
  const selectedFlag = selectedStudent
    ? attendanceFlag({ rows: studentHistory, today, hasSchedule: Boolean(selectedStudent.preferred_day), frequency: selectedStudent.attendance_pattern })
    : null

  if (centresLoading) return <LoadingPanel label="Loading working centre…" />
  if (centresError) return <ErrorPanel message={centresError} onRetry={() => void refreshCentres()} />
  if (!selectedCentreId && !isAllCentres) return <EmptyState title="No working centre available" hint="Please contact an administrator to check your centre assignment." />
  if (loading) return <LoadingPanel label="Loading analytics…" />
  if (error) return <ErrorPanel message={error} onRetry={() => void load()} />

  return (
    <div>
      <PageHeader title="Analytics" subtitle={`Instructor view — today, this week, and individual students · ${isAllCentres ? 'All centres' : selectedCentre?.name ?? 'Working centre'}`} accent="green" eyebrow="Insights" />

      <h2 className="text-lg font-semibold mb-3">Attendance and follow-up · Last 12 weeks</h2>
      <div className="grid lg:grid-cols-2 gap-6 mb-6">
        <AttendanceTrendChart points={trendPoints} />
        <section className="card p-4" aria-labelledby="attendance-followup-title">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <h3 id="attendance-followup-title" className="font-semibold">Students to follow up</h3>
              <p className="text-xs text-slate-600 mt-1">Flags repeated recent absences and scheduled students without recent attendance.</p>
            </div>
            <span className="badge badge-assess">{attendanceFollowups.length}</span>
          </div>
          {attendanceFollowups.length === 0 ? (
            <p className="text-sm text-slate-600 py-5">No attendance follow-ups flagged right now.</p>
          ) : (
            <ul className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
              {attendanceFollowups.slice(0, 12).map(({ student, flag }) => (
                <li key={student.id} className="py-2 flex items-center justify-between gap-3 text-sm">
                  <Link to={`/students/${student.id}`} className="font-medium hover:underline truncate">{student.full_name}</Link>
                  <span className="badge badge-assess shrink-0">{FLAG_LABELS[flag]}</span>
                </li>
              ))}
            </ul>
          )}
          {attendanceFollowups.length > 12 && <p className="text-xs text-slate-600 mt-2">Showing 12 of {attendanceFollowups.length}; use the student list to see the rest.</p>}
        </section>
      </div>

      <h2 className="text-lg font-semibold mb-3">Today</h2>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard value={todayStats.expected} label="Expected today" />
        <StatCard value={todayStats.attended} label="Attended" tone="good" />
        <StatCard value={todayStats.notArrived} label="Not arrived" />
        <StatCard value={todayStats.absent} label="Absent" tone={todayStats.absent > 0 ? 'bad' : undefined} />
        <StatCard value={todayStats.pct == null ? '—' : `${todayStats.pct}%`} label="Attendance %" />
        <StatCard value={todayStats.catchUp} label="Catch-up today" />
        <StatCard value={todayStats.special} label="Special sessions today" />
        <StatCard value={todayStats.newToday} label="New students today" />
      </div>

      <h2 className="text-lg font-semibold mb-3">This week ({formatShortDate(weekStart)} – {formatShortDate(today)})</h2>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard value={weekStats.expected} label="Expected sessions" />
        <StatCard value={weekStats.attended} label="Attended" tone="good" />
        <StatCard value={weekStats.missed} label="Missed" tone={weekStats.missed > 0 ? 'bad' : undefined} />
        <StatCard value={weekStats.pct == null ? '—' : `${weekStats.pct}%`} label="Attendance %" />
        <StatCard value={weekStats.catchUp} label="Catch-ups on the register" />
      </div>

      <h2 className="text-lg font-semibold mb-3">Progression</h2>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {progression.byKind.map(({ kind, count }) => (
          <StatCard key={kind} value={count} label={PROGRESS_KIND_LABELS[kind]} />
        ))}
        {progression.byKind.length === 0 && <StatCard value="—" label="No progression on record" />}
      </div>
      <div className="grid md:grid-cols-2 gap-6 mb-6">
        <section className="card p-4">
          <h3 className="font-semibold mb-3">At assessment or in remediation</h3>
          {progression.inReview.length === 0 ? (
            <p className="text-sm text-slate-600">Nobody is at assessment or in remediation right now.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {progression.inReview.map(({ student, kind, levelName, lessonNumber }) => (
                <li key={student.id} className="py-2 text-sm flex items-center justify-between gap-3">
                  <Link to={`/students/${student.id}`} className="font-medium hover:underline truncate">
                    {student.full_name}
                  </Link>
                  <span className="text-slate-600 shrink-0">
                    {levelName ?? 'Unknown level'}
                    {lessonNumber != null ? ` · Lesson ${lessonNumber}` : ''} ·{' '}
                    {kind === 'assessment' ? 'Assessment' : 'Remediation'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card p-4">
          <h3 className="font-semibold mb-3">Stuck — attending, no lesson finished in 4 weeks</h3>
          <p className="text-xs text-slate-600 mb-2">
            Attended in the last 4 weeks but no completed session in that time. Worth a look before the next lesson.
          </p>
          {progression.stuck.length === 0 ? (
            <p className="text-sm text-slate-600">Nobody is stuck right now.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {progression.stuck.map(({ student, lastAttended }) => (
                <li key={student.id} className="py-2 text-sm flex items-center justify-between gap-3">
                  <Link to={`/students/${student.id}`} className="font-medium hover:underline truncate">
                    {student.full_name}
                  </Link>
                  <span className="text-slate-600 shrink-0">
                    {lastAttended ? `last here ${formatShortDate(lastAttended)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="grid md:grid-cols-2 gap-6 mb-6">
        <section className="card p-4">
          <h3 className="font-semibold mb-3">Student overview</h3>
          <dl className="text-sm space-y-1.5">
            <div className="flex justify-between"><dt className="text-slate-600">Total active students</dt><dd className="font-medium">{students.length}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-600">Currently attending (arrived)</dt><dd className="font-medium">{overview.currentlyAttending}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-600">New in last 30 days</dt><dd className="font-medium">{overview.newRecently}</dd></div>
          </dl>
          <div className="mt-3 pt-3 border-t border-slate-100">
            <div className="text-xs uppercase text-slate-600 mb-1.5">By programme</div>
            {overview.byLevel.map(([name, count]) => {
              const rate = programmeRate.get(name)
              return (
                <div key={name} className="flex justify-between text-sm py-0.5">
                  <span>{name}</span>
                  <span className="font-medium">
                    {count}
                    {rate != null ? ` · ${rate}% attendance` : ''}
                  </span>
                </div>
              )
            })}
            <p className="text-xs text-slate-600 mt-2">Attendance % is the last 12 weeks, after make-ups.</p>
          </div>
        </section>

        <section className="card p-4">
          <h3 className="font-semibold mb-3">Look up a student</h3>
          <select
            className="w-full p-2 border border-slate-200 rounded-lg text-sm mb-3"
            value={selectedStudentId}
            onChange={(e) => setSelectedStudentId(e.target.value)}
            aria-label="Select a student"
          >
            <option value="">— Choose a student —</option>
            {students.map((s) => (
              <option key={s.id} value={s.id}>{s.full_name}</option>
            ))}
          </select>
          {historyLoading ? (
            <div className="text-sm text-slate-600">Loading…</div>
          ) : historyError ? (
            <p role="alert">Unable to load this student’s attendance.</p>
          ) : selectedStudent ? (
            <>
              <div className="flex items-center gap-3 mb-3">
                <div className="text-2xl font-bold">{selectedPct == null ? '—' : `${selectedPct}%`}</div>
                <div className="text-sm text-slate-600">attendance ({studentHistory.length} recent register marks)</div>
              </div>
              {selectedFlag && (
                <div className="badge badge-assess mb-3">{FLAG_LABELS[selectedFlag]}</div>
              )}
              <Link to={`/students/${selectedStudent.id}`} className="text-sm text-[color:var(--rt-primary)] hover:underline block mb-2">
                View full profile →
              </Link>
              <ul className="max-h-48 overflow-y-auto divide-y divide-slate-100 text-sm">
                {studentHistory.map((a) => (
                  <li key={a.id} className="py-1.5 flex items-center justify-between">
                    <span>{formatShortDate(a.date)}{a.session_type !== 'regular' && <span className="text-slate-600"> · {a.session_type === 'catch_up' ? 'catch-up' : a.session_type === 'creative_week' ? 'Creative Week' : a.session_type === 'camp_full' ? 'camp (full day)' : a.session_type === 'camp_half' ? 'camp (half day)' : 'special'}</span>}</span>
                    <StatusBadge status={a.status} />
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <EmptyState title="No student selected" hint="Pick a student above to see their attendance history." />
          )}
        </section>
      </div>
    </div>
  )
}
