import { useEffect, useState, useCallback, useRef, type CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../lib/auth'
import { useCentres } from '../lib/centres'
import { useBrand } from '../lib/brand'
import { PageHeader, StatCard, LoadingPanel, ErrorPanel, EmptyState, StatusBadge } from '../components/ui'
import CollapsiblePanel from '../components/CollapsiblePanel'
import { fetchAllRows, queryInBatches } from '../lib/pagination'
import { clearInflightDashboardData, getDashboardData, getInflightDashboardData, setDashboardData, setInflightDashboardData, type DashboardData } from '../lib/dashboardCache'
import { loadMissingOutcomes, computeMissingOutcomes, type MissingOutcomeRow } from '../lib/missingOutcomes'
import { loadDashboardRpc } from '../lib/dashboardRpc'
import { creativeWeekSetupReminder } from '../lib/creativeWeek'
import { loadCreativeWeeks } from '../lib/creativeWeekData'
import { attendanceState } from '../lib/attendedSessionsUi'
import { RobotWave } from '../components/RobotArt'
import { todayISO, formatDisplayDate, formatShortDate, addDays } from '../lib/dates'
import { isExpectedOnDate, findUnmarkedSessions } from '../lib/attendanceStats'
import type { Attendance, CreativeWeek, Student, LessonRecord, StudentProgress, StudentRequiringAction } from '../types'

/** Missing lesson outcomes are only chased for one term when the database
 * does not have the get_missing_outcomes RPC yet. A term-time block is 12
 * sessions, about 12 weeks, so 90 days covers it; registers older than that
 * are closed and a missing outcome that old is no longer actionable. Once
 * the RPC is applied it restores the full history (see loadMissingOutcomes
 * below) and this bound only guards the fallback. Bounding the two fallback
 * scans to this window is what keeps the dashboard inside the statement
 * timeout before the RPC exists. */
const OUTCOME_HISTORY_DAYS = 90

/** The pieces the dashboard needs, whichever way they were loaded — one
 * RPC call or the batched reads. */
interface RawDashboardLoad {
  students: Student[]
  pendingRequests: number
  attendance: Attendance[]
  lessons: LessonRecord[]
  progress: StudentProgress[]
  needsAction: StudentRequiringAction[]
  feedbackOutstanding: number
  recentAttendance: Pick<Attendance, 'student_id' | 'date'>[]
  sessionsToday: DashboardData['sessionsToday']
  missingOutcomes: MissingOutcomeRow[]
  missingOutcomesFullHistory: boolean
}

/** Turn the loaded pieces into the dashboard payload. Shared by the RPC
 * and batched paths so both render exactly the same dashboard. */
function assembleDashboardData(
  raw: RawDashboardLoad,
  today: string,
  lookbackStart: string,
  yesterday: string,
): DashboardData {
  const progressMap = new Map(raw.progress.map((p) => [p.student_id, p]))
  const withProgress: DashboardData['expected'] = raw.students.map((s) => ({ ...s, progress: progressMap.get(s.id) ?? null }))
  // The batched reads return each batch's own top 8, so the global top 8
  // is the re-sorted union of the per-batch top 8s. The RPC already
  // returns the global top 8; the sort and slice are a no-op for it.
  const recentLessons = [...raw.lessons]
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
    .slice(0, 8)
  // The RPC and the fallback scans both return only rows with no
  // recorded outcome, so this just joins them to the student list.
  const byId = new Map(raw.students.map(student => [student.id, student]))
  const missingOutcomes = raw.missingOutcomes.flatMap(row => {
    const student = byId.get(row.student_id)
    return student ? [{ date: row.date, student, reason: 'Lesson outcome missing' }] : []
  })
  return {
    expected: withProgress.filter((s) => s.active && (isExpectedOnDate(s, today) || raw.attendance.some((a) => a.student_id === s.id) || raw.sessionsToday.some((session) => session.student_id === s.id))),
    attendance: raw.attendance,
    sessionsToday: raw.sessionsToday,
    recentLessons,
    totals: { total: raw.students.length, active: raw.students.filter((s) => s.active).length },
    needsAction: raw.needsAction,
    feedbackOutstanding: raw.feedbackOutstanding,
    pendingRequests: raw.pendingRequests,
    needsLesson: raw.students.filter((s) => s.active && !s.current_lesson_id).length,
    missingOutcomesFullHistory: raw.missingOutcomesFullHistory,
    unmarked: [
      ...missingOutcomes,
      ...findUnmarkedSessions(raw.students, raw.recentAttendance as Attendance[], lookbackStart, yesterday)
        .map(row => ({ ...row, reason: 'Attendance missing' })),
    ].sort((a, b) => b.date.localeCompare(a.date) || a.student.full_name.localeCompare(b.student.full_name)),
  }
}

export default function Dashboard() {
  const { profile, role } = useAuth()
  const { selectedCentreId, selectedCentre, isAllCentres, loading: centresLoading, error: centresError, refresh: refreshCentres } = useCentres()
  const { activeBrand } = useBrand()
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [visibleCount, setVisibleCount] = useState(12)
  const today = todayISO()
  // The Creative Week setup reminder is a separate, tiny read — not part of
  // the cached dashboard payload. It only shows once the weeks have loaded
  // successfully, so a missing table (migration not applied yet) never
  // produces a banner that leads nowhere.
  const [weeks, setWeeks] = useState<CreativeWeek[]>([])
  const [weeksLoaded, setWeeksLoaded] = useState(false)
  useEffect(() => {
    if (activeBrand !== 'robothink') {
      setWeeks([])
      setWeeksLoaded(false)
      return
    }
    // Same gate as the main load: no reads before a working centre is
    // known, so the reminder never fires a request for an unassigned
    // instructor or while centres are still loading.
    if (centresLoading || centresError || (!selectedCentreId && !isAllCentres)) {
      setWeeks([])
      setWeeksLoaded(false)
      return
    }
    let cancelled = false
    void loadCreativeWeeks().then(({ weeks, error }) => {
      if (cancelled) return
      if (!error) {
        setWeeks(weeks)
        setWeeksLoaded(true)
      }
    })
    return () => { cancelled = true }
  }, [activeBrand, centresLoading, centresError, selectedCentreId, isAllCentres])
  const setupReminder = weeksLoaded ? creativeWeekSetupReminder(weeks, today) : null
  const scope = JSON.stringify([today, activeBrand, selectedCentreId, isAllCentres, centresLoading, centresError])
  const activeScope = useRef(scope)
  activeScope.current = scope
  const requestId = useRef(0)
  const [loadedScope, setLoadedScope] = useState<string | null>(null)

  const load = useCallback(async (force = false) => {
    if (centresLoading || centresError || (!selectedCentreId && !isAllCentres)) return
    const requestedScope = JSON.stringify([today, activeBrand, selectedCentreId, isAllCentres, centresLoading, centresError])
    const request = ++requestId.current
    const isCurrent = () => request === requestId.current && activeScope.current === requestedScope
    if (!force) {
      const cached = getDashboardData(requestedScope)
      if (cached) {
        setError(null)
        setData(cached)
        setLoadedScope(requestedScope)
        setLoading(false)
        return
      }
      const pending = getInflightDashboardData(requestedScope)
      if (pending) {
        setLoading(true)
        setError(null)
        let loaded = false
        try {
          const data = await pending
          if (isCurrent() && data) {
            setData(data)
            setLoadedScope(requestedScope)
            loaded = true
          }
        } catch {
          // The in-flight load reports its own failure; nothing more to do.
        } finally {
          if (isCurrent() && loaded) setLoading(false)
        }
        if (loaded || !isCurrent()) return
        // The in-flight load was superseded before it could finish, so it
        // resolved with nothing and no other load will fetch this scope.
        // Fall through and start a fresh load instead of spinning forever.
      }
    }
    setLoading(true)
    setError(null)
    // The fetch itself, returning the payload — or null when a newer load
    // superseded it. Errors throw so the caller can show the retry panel.
    const fetchData = async (): Promise<DashboardData | null> => {
      const lookbackStart = addDays(today, -14)
      const yesterday = addDays(today, -1)
      const outcomeHistoryStart = addDays(today, -OUTCOME_HISTORY_DAYS)

      // One call for the whole dashboard when the database has it. Until
      // the get_dashboard_data migration is applied, PostgREST reports the
      // function missing and the batched reads below run instead — the same
      // fallback the missing-outcomes RPC uses.
      const rpc = await loadDashboardRpc(selectedCentreId, activeBrand, today)
      if (rpc.error) throw rpc.error
      if (!isCurrent()) return null
      if (rpc.payload) {
        return assembleDashboardData({
          students: rpc.payload.students,
          pendingRequests: rpc.payload.pending_requests,
          attendance: rpc.payload.attendance,
          lessons: rpc.payload.recent_lessons,
          progress: rpc.payload.progress,
          needsAction: rpc.payload.needs_action,
          feedbackOutstanding: rpc.payload.feedback_outstanding,
          recentAttendance: rpc.payload.recent_attendance,
          sessionsToday: rpc.payload.sessions_today,
          missingOutcomes: rpc.payload.missing_outcomes,
          missingOutcomesFullHistory: true,
        }, today, lookbackStart, yesterday)
      }

      // First resolve the current brand/centre's students. The views and
      // student-owned tables below do not all expose a centre_id column.
      let studentsQuery = supabase.from('students').select('*, student_schedules(day_of_week,start_time,active)').eq('brand', activeBrand).order('full_name')
      let requestsQuery = supabase.from('student_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending').eq('brand', activeBrand)
      if (selectedCentreId) {
        studentsQuery = studentsQuery.eq('centre_id', selectedCentreId)
        requestsQuery = requestsQuery.eq('centre_id', selectedCentreId)
      }
      const [studentsRes, requestsRes] = await Promise.all([studentsQuery, requestsQuery])
      if (!isCurrent()) return null
      if (studentsRes.error || requestsRes.error) throw studentsRes.error ?? requestsRes.error
      const students = (studentsRes.data ?? []) as Student[]
      const ids = students.map((student) => student.id)
      const empty = { data: [], error: null, count: 0 }
      // Build each read fresh per batch: the query builder mutates, so a
      // query built once cannot be reused across batches.
      const attendanceFor = (batch: string[]) => {
        const query = supabase.from('attendance').select('*').in('student_id', batch).eq('date', today)
        return selectedCentreId ? query.eq('centre_id', selectedCentreId) : query
      }
      const sessionsFor = (batch: string[]) => {
        const query = supabase.from('attended_sessions').select('student_id,outcome,actual_lesson_id,project_id').in('student_id', batch).eq('date', today)
        return selectedCentreId ? query.eq('centre_id', selectedCentreId) : query
      }
      // Never fall back to an unfiltered query for an empty centre.
      const [attendanceRes, lessonsRes, progressRes, actionRes, feedbackRes, recentAttRes, sessionsRes, missingRes] = ids.length ? await Promise.all([
        queryInBatches(ids, attendanceFor),
        queryInBatches(ids, (batch) => supabase.from('lesson_records').select('*, profiles(name), levels(name)').in('student_id', batch).eq('status', 'completed').order('created_at', { ascending: false }).limit(8)),
        queryInBatches(ids, (batch) => supabase.from('student_progress').select('*').in('student_id', batch)),
        queryInBatches(ids, (batch) => supabase.from('students_requiring_assessment_action').select('*').in('student_id', batch)),
        queryInBatches(ids, (batch) => supabase.from('feedback_sheets').select('id', { count: 'exact', head: true }).in('student_id', batch).neq('status', 'given')),
        queryInBatches(ids, (batch) => supabase.from('attendance').select('student_id,date').in('student_id', batch).gte('date', lookbackStart).lte('date', yesterday)),
        queryInBatches(ids, sessionsFor),
        // The missing-outcome list used to need two history scans (every
        // present mark + every recorded outcome, joined client-side). The
        // get_missing_outcomes RPC does that join in Postgres and restores
        // the full history the 90-day bound cut off — but only once the
        // function exists live. Until then, fall back to the 90-day scans.
        (async (): Promise<{ data: MissingOutcomeRow[]; error: null; fullHistory: boolean }> => {
          const rpc = await loadMissingOutcomes(ids, selectedCentreId, today)
          if (rpc.rows) return { data: rpc.rows, error: null, fullHistory: true }
          if (rpc.error) throw rpc.error
          const [presentRes, outcomesRes] = await Promise.all([
            queryInBatches(ids, (batch) => fetchAllRows<{ student_id: string; date: string; centre_id: string; session_type: string | null }>(() => {
              const query = supabase.from('attendance').select('student_id,date,centre_id,session_type').in('student_id', batch)
                .in('status', ['Arrived', 'Completed']).gte('date', outcomeHistoryStart).lte('date', today).order('id')
              return selectedCentreId ? query.eq('centre_id', selectedCentreId) : query
            })),
            queryInBatches(ids, (batch) => fetchAllRows<{ student_id: string; date: string; centre_id: string }>(() => {
              const query = supabase.from('attended_sessions').select('student_id,date,centre_id').in('student_id', batch)
                .not('outcome', 'is', null).gte('date', outcomeHistoryStart).lte('date', today).order('id')
              return selectedCentreId ? query.eq('centre_id', selectedCentreId) : query
            })),
          ])
          const fallbackError = presentRes.error ?? outcomesRes.error
          if (fallbackError) throw fallbackError
          return { data: computeMissingOutcomes(presentRes.data ?? [], outcomesRes.data ?? []), error: null, fullHistory: false }
        })(),
      ]) : [empty, empty, empty, empty, empty, empty, empty, { data: [], error: null, fullHistory: false }]
      if (!isCurrent()) return null
      const queryError = attendanceRes.error ?? lessonsRes.error ?? progressRes.error ?? actionRes.error ?? feedbackRes.error ?? recentAttRes.error ?? sessionsRes.error
      if (queryError) throw queryError
      return assembleDashboardData({
        students,
        pendingRequests: requestsRes.count ?? 0,
        attendance: (attendanceRes.data ?? []) as Attendance[],
        lessons: (lessonsRes.data ?? []) as LessonRecord[],
        progress: (progressRes.data ?? []) as StudentProgress[],
        needsAction: (actionRes.data ?? []) as StudentRequiringAction[],
        feedbackOutstanding: feedbackRes.count ?? 0,
        recentAttendance: (recentAttRes.data ?? []) as Pick<Attendance, 'student_id' | 'date'>[],
        sessionsToday: (sessionsRes.data ?? []) as DashboardData['sessionsToday'],
        missingOutcomes: missingRes.data ?? [],
        missingOutcomesFullHistory: missingRes.fullHistory,
      }, today, lookbackStart, yesterday)
    }
    const run = (async (): Promise<DashboardData | null> => {
      const data = await fetchData()
      if (data) setDashboardData(requestedScope, data)
      return data
    })()
    setInflightDashboardData(requestedScope, run)
    try {
      const data = await run
      if (!isCurrent() || !data) return
      setData(data)
      setLoadedScope(requestedScope)
    } catch (failure) {
      if (!isCurrent()) return
      setError(failure && typeof failure === 'object' && 'message' in failure ? String(failure.message) : 'Unable to load dashboard')
      setLoadedScope(requestedScope)
    } finally {
      clearInflightDashboardData(requestedScope)
      if (isCurrent()) setLoading(false)
    }
  }, [today, activeBrand, selectedCentreId, isAllCentres, centresLoading, centresError])

  useEffect(() => {
    void load()
    return () => { requestId.current++ }
  }, [load])

  if (centresLoading) return <LoadingPanel label="Loading working centre…" />
  if (centresError) return <ErrorPanel message={centresError} onRetry={() => void refreshCentres()} />
  if (!selectedCentreId && !isAllCentres) return <EmptyState title="No working centre available" hint="Please contact an administrator to check your centre assignment." />
  if (loading || loadedScope !== scope) return <LoadingPanel label="Loading dashboard…" />
  if (error) return <ErrorPanel message={error} onRetry={() => void load(true)} />
  if (!data) return null

  const attByStatus = (status: Attendance['status']) => data.attendance.filter((a) => a.status === status).length
  const attended = attByStatus('Arrived') + attByStatus('Completed')
  const absent = attByStatus('Absent')
  const attendanceByStudent = new Map(data.attendance.map((row) => [row.student_id, row]))
  const recordedStudents = new Set(data.sessionsToday.map((session) => session.student_id))
  const notMarked = data.expected.filter((student) => attendanceState(attendanceByStudent.get(student.id)?.status) === 'not_entered').length
  const upcoming = data.expected
    .filter((student) => attendanceState(attendanceByStudent.get(student.id)?.status) === 'not_entered' && !recordedStudents.has(student.id))
    .sort((a, b) => (a.preferred_time ?? '').localeCompare(b.preferred_time ?? ''))
  const incompleteEntries = data.expected.flatMap((student) => {
    const state = attendanceState(attendanceByStudent.get(student.id)?.status)
    // A Creative Week session needs no session details: the attendance mark
    // is the whole record, so it must not show up as unfinished.
    const isCreativeWeek = attendanceByStudent.get(student.id)?.session_type === 'creative_week'
    if (state === 'attended' && !isCreativeWeek && !recordedStudents.has(student.id)) return [{ student, reason: 'Session details not recorded' }]
    if (state === 'not_entered' && recordedStudents.has(student.id)) return [{ student, reason: 'Session recorded — attendance mark still needed' }]
    return []
  })

  return (
    <div>
      <PageHeader
        title="Today at a glance"
        subtitle={`${formatDisplayDate(today)} · ${isAllCentres ? 'All centres' : selectedCentre?.name ?? 'Working centre'}`}
        accent="yellow"
        eyebrow="RoboThink Register"
        mascot={<RobotWave className="w-12 h-12 sm:w-20 sm:h-20" />}
        actions={
          <Link to="/register" className="btn-primary">
            Take Register
          </Link>
        }
      />
      <p className="text-sm text-slate-600 -mt-3 mb-4">
        Signed in as <span className="font-medium">{profile?.name ?? 'staff'}</span>
      </p>

      <nav aria-label="Quick actions" className="flex flex-wrap gap-2 mb-6">
        <Link to="/register" className="quick-chip" style={{ '--chip': 'var(--rt-green)' } as CSSProperties}><span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: 'var(--rt-green)' }} />Today's Register</Link>
        <Link to="/students" className="quick-chip" style={{ '--chip': 'var(--rt-blue)' } as CSSProperties}><span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: 'var(--rt-blue)' }} />Students</Link>
        <Link to="/curriculum" className="quick-chip" style={{ '--chip': 'var(--rt-green)' } as CSSProperties}><span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: 'var(--rt-green)' }} />Curriculum</Link>
        <Link to="/reports" className="quick-chip" style={{ '--chip': 'var(--rt-blue)' } as CSSProperties}><span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: 'var(--rt-blue)' }} />Reports</Link>
      </nav>

      {setupReminder && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 mb-6 text-sm flex flex-wrap items-center gap-3" role="status">
          <span>
            <span className="font-semibold">
              Creative Week {setupReminder.started ? 'started' : 'starts'} {formatDisplayDate(setupReminder.monday)}
            </span>
            {role === 'admin'
              ? setupReminder.started
                ? ' and no theme has been set yet — set it up now.'
                : ' — set it up and pick the theme.'
              : setupReminder.started
                ? ' and the theme has not been set yet — ask an admin to set it up.'
                : ' — the theme has not been set yet.'}
          </span>
          <Link to="/creative-week" className="btn-ghost text-xs whitespace-nowrap">
            {role === 'admin' ? 'Set up Creative Week' : 'View Creative Week'}
          </Link>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard value={data.expected.length} label="Expected today" />
        <StatCard value={attended} label="Attended today" tone="good" />
        <StatCard value={absent} label="Absent" tone={absent > 0 ? 'bad' : undefined} />
        <StatCard value={data.feedbackOutstanding} label="Feedback outstanding" tone={data.feedbackOutstanding > 0 ? 'warn' : undefined} />
      </div>

      <div className="grid md:grid-cols-2 gap-6">
        <section className="card p-4" aria-labelledby="upcoming-heading">
          <div className="section-head mb-3">
            <h3 id="upcoming-heading" className="font-display font-bold">Upcoming today</h3>
            <span className="badge">{upcoming.length} not arrived</span>
          </div>
          {upcoming.length === 0 ? (
            <EmptyState title="No arrivals outstanding" hint="Everyone expected has been marked attended or absent, or already has a recorded session." robot />
          ) : (
            <ul className="divide-y divide-slate-100">
              {upcoming.map((s) => {
                const att = data.attendance.find((a) => a.student_id === s.id)
                return (
                  <li key={s.id} className="py-2 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <Link to={`/students/${s.id}`} className="font-medium hover:underline truncate block">
                        {s.full_name}
                      </Link>
                      <div className="text-xs text-slate-600">
                        {s.preferred_time} · Lesson {s.progress?.current_lesson_number ?? '—'}
                      </div>
                    </div>
                    {att ? <StatusBadge status={att.status} /> : <span className="badge">Not Arrived</span>}
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className="card p-4">
          <div className="section-head mb-3">
            <h3 className="font-display font-bold">Recent lesson completions</h3>
          </div>
          {data.recentLessons.length === 0 ? (
            <EmptyState title="No lessons recorded yet" />
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.recentLessons.map((l) => (
                <li key={l.id} className="py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <Link to={`/students/${l.student_id}`} className="font-medium hover:underline truncate block">
                      Lesson {l.lesson_number}
                    </Link>
                    <div className="text-xs text-slate-600">
                      {l.levels?.name ?? `Level ${l.level_id}`} · {l.profiles?.name ?? 'Unassigned'}
                    </div>
                  </div>
                  <span className="text-xs text-slate-600 whitespace-nowrap">{formatShortDate(l.date)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {incompleteEntries.length > 0 && (
        <div className="mt-4">
          <CollapsiblePanel title="Register entries to finish" countLabel={`${incompleteEntries.length} pending`} accent="yellow">
            <p className="text-sm text-slate-600 mb-3">Complete the missing register details below. Saved sessions do not need to be recorded again.</p>
            <ul className="space-y-2 mb-3">
              {incompleteEntries.map(({ student, reason }) => <li key={student.id} className="text-sm"><Link to={`/students/${student.id}`} className="font-medium hover:underline">{student.full_name}</Link><span className="text-slate-600"> · {reason}</span></li>)}
            </ul>
            <Link to="/register" className="btn-ghost">Open register</Link>
          </CollapsiblePanel>
        </div>
      )}

      {data.needsLesson > 0 && (
        <Link to="/students?filter=needs-lesson" className="card card-hover p-4 mt-6 flex items-center justify-between gap-3 border-amber-200">
          <span className="text-sm">
            <span className="font-semibold">{data.needsLesson} student{data.needsLesson === 1 ? '' : 's'}</span> still need a starting lesson
          </span>
          <span className="btn-ghost text-xs">Choose</span>
        </Link>
      )}

      {role === 'admin' && data.pendingRequests > 0 && (
        <Link to="/requests" className="card card-hover p-4 mt-6 flex items-center justify-between gap-3 border-amber-200">
          <span className="text-sm">
            <span className="font-semibold">{data.pendingRequests} student request{data.pendingRequests === 1 ? '' : 's'}</span> waiting for review
          </span>
          <span className="btn-ghost text-xs">Review</span>
        </Link>
      )}

      <section className="card p-4 mt-6" aria-labelledby="unmarked-heading">
        <div className="section-head mb-1">
          <h3 id="unmarked-heading" className="font-display font-bold">Registers still to fill in</h3>
          <span className={`badge ${data.unmarked.length > 0 ? 'badge-assess' : ''}`}>{data.unmarked.length}</span>
        </div>
        <p className="text-xs text-slate-600 mb-3">
          Missing attendance marks appear for 14 days. {data.missingOutcomesFullHistory ? 'Attended sessions stay here until a lesson outcome is recorded.' : 'Attended sessions from the last 90 days stay here until a lesson outcome is recorded.'}
        </p>
        {data.unmarked.length === 0 ? (
          <EmptyState title="No outstanding register entries" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {data.unmarked.slice(0, visibleCount).map(({ date, student, reason }) => (
              <li key={`${student.id}-${date}`} className="py-2 flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <Link to={`/students/${student.id}`} className="font-medium hover:underline truncate block">{student.full_name}</Link>
                  <span className="text-xs text-slate-600">{formatDisplayDate(date)} · {reason}</span>
                </div>
                <Link to={`/register?date=${date}`} className="btn-ghost text-xs whitespace-nowrap">Open register</Link>
              </li>
            ))}
          </ul>
        )}
        {data.unmarked.length > visibleCount && (
          <button className="btn-ghost mt-2" onClick={() => setVisibleCount(count => count + 24)}>Show more ({data.unmarked.length - visibleCount} remaining)</button>
        )}
      </section>

      <section className="card p-4 mt-6">
        <div className="section-head mb-3">
          <h3 className="font-display font-bold">Needs assessment / remediation follow-up</h3>
          <span className="badge">{data.needsAction.length}</span>
        </div>
        {data.needsAction.length === 0 ? (
          <EmptyState title="Nobody currently needs assessment or remediation follow-up" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {data.needsAction.map((a) => (
              <li key={`${a.student_id}-${a.action}`} className="py-2 flex items-center justify-between gap-3 text-sm">
                <div>
                  <Link to={`/students/${a.student_id}`} className="font-medium hover:underline">{a.full_name}</Link>
                  <span className="text-slate-600"> · {a.current_level}</span>
                </div>
                <span className="badge badge-assess">{a.action}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card p-4 mt-6">
        <div className="section-head mb-3">
          <h3 className="font-display font-bold">Students</h3>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          <div className="tile" style={{ '--tile': 'var(--rt-blue)' } as CSSProperties}>
            <div className="tile-value">{data.totals.total}</div>
            <div className="tile-label">Total students</div>
          </div>
          <div className="tile" style={{ '--tile': 'var(--rt-green)' } as CSSProperties}>
            <div className="tile-value">{data.totals.active}</div>
            <div className="tile-label">Active</div>
          </div>
          <div className="tile" style={{ '--tile': 'var(--rt-yellow)' } as CSSProperties}>
            <div className="tile-value">{data.sessionsToday.length}</div>
            <div className="tile-label">Sessions recorded today</div>
          </div>
          <div className="tile" style={{ '--tile': 'var(--rt-red)' } as CSSProperties}>
            <div className="tile-value">{notMarked}</div>
            <div className="tile-label">Awaiting register mark</div>
          </div>
        </div>
        <Link to="/students" className="text-sm text-[color:var(--rt-primary)] font-medium hover:underline">
          View all students →
        </Link>
      </section>
    </div>
  )
}
