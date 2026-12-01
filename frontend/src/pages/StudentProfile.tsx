import { useCallback, useEffect, useState } from 'react'
import { ModalOverlay } from '../components/ui'
import { useParams, Link } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'
import { fetchAllRows } from '../lib/pagination'
import RemoveUnlinkedLesson from '../components/RemoveUnlinkedLesson'
import { useAuth } from '../lib/auth'
import { PageHeader, LoadingPanel, ErrorPanel, EmptyState, StatusBadge, StatCard } from '../components/ui'
import ChangeLessonControl from '../components/ChangeLessonControl'
import AssessmentPanel from '../components/AssessmentPanel'
import FeedbackControl from '../components/FeedbackControl'
import StudentForm from '../components/StudentForm'
import StartingLessonCard from '../components/StartingLessonCard'
import StudentProjectsPanel from '../components/StudentProjectsPanel'
import { loadCurriculum } from '../lib/curriculumData'
import { levelLabel } from '../lib/curriculum'
import { isLevelComplete } from '../lib/studentProgress'
import { formatShortDate, formatDisplayDate, formatTime12h } from '../lib/dates'
import { todayISO } from '../lib/dates'
import { useCentres } from '../lib/centres'
import { useToast } from '../components/Toast'
import { describeSlots, groupAttendanceByMonth } from '../lib/attendanceStats'
import { curriculumCompletions } from '../lib/curriculumCompletions'
import { TERM_TIME_BLOCK_SIZE } from '../lib/managementAnalytics'
import { studentAttendance } from '../lib/studentAttendance'
import { REMEDIATION_PATH_OPTIONS, requiresAssessmentResult } from '../lib/assessment'
import type {
  AttendedSession,
  Assessment,
  AssessmentPoint,
  AssessmentResult,
  Attendance,
  CreativeWeek,
  CreativeWeekNote,
  FeedbackSheet,
  Level,
  Lesson,
  LessonRecord,
  ProgressOverride,
  RemediationLesson,
  RemediationPlan,
  RemediationPath,
  Student,
  StudentProject,
  StudentProgress,
} from '../types'

type ProfileSession = Omit<AttendedSession, 'lessons' | 'assessment_records'> & {
  lessons?: { lesson_number: number; title: string; level_id: number; lesson_kind: 'normal' | 'assessment' } | null
  student_projects?: { name: string } | null
  assessment_records?: { id: string }[] | null
  remediation_lessons?: { id: string }[] | null
}

type AssessmentHistoryEdit = {
  kind: 'convert' | 'edit'
  id: string
  date: string
  lessonId: string
  result: AssessmentResult | 'NOT_FINISHED' | ''
  remediationPath: RemediationPath
}

export default function StudentProfile() {
  const { id } = useParams<{ id: string }>()
  const { role, profile } = useAuth()
  const { activeCentres } = useCentres()
  const { notify } = useToast()
  const [student, setStudent] = useState<Student | null>(null)
  const [progress, setProgress] = useState<StudentProgress | null>(null)
  const [plan, setPlan] = useState<RemediationPlan | null>(null)
  const [lessons, setLessons] = useState<LessonRecord[]>([])
  const [historySessions, setHistorySessions] = useState<ProfileSession[]>([])
  const [remediationLessons, setRemediationLessons] = useState<RemediationLesson[]>([])
  const [assessments, setAssessments] = useState<Assessment[]>([])
  const [assessmentPoints, setAssessmentPoints] = useState<AssessmentPoint[]>([])
  const [remediationPlanHistory, setRemediationPlanHistory] = useState<Pick<RemediationPlan, 'id' | 'assessment_id' | 'remediation_path'>[]>([])
  const [attendance, setAttendance] = useState<Attendance[]>([])
  const [feedback, setFeedback] = useState<FeedbackSheet[]>([])
  const [projects, setProjects] = useState<StudentProject[]>([])
  const [lastOverride, setLastOverride] = useState<ProgressOverride | null>(null)
  const [levels, setLevels] = useState<Level[]>([])
  const [curriculumLessons, setCurriculumLessons] = useState<Lesson[]>([])
  const [creativeWeeks, setCreativeWeeks] = useState<CreativeWeek[]>([])
  const [creativeNotes, setCreativeNotes] = useState<CreativeWeekNote[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [transferOpen, setTransferOpen] = useState(false)
  const [transferCentreId, setTransferCentreId] = useState('')
  const [transferDate, setTransferDate] = useState(todayISO())
  const [transferBusy, setTransferBusy] = useState(false)
  const [lessonEdit, setLessonEdit] = useState<{ id: string; date: string; lessonId: string; outcome: 'completed' | 'not_finished' } | null>(null)
  const [lessonEditBusy, setLessonEditBusy] = useState(false)
  const [assessmentHistoryEdit, setAssessmentHistoryEdit] = useState<AssessmentHistoryEdit | null>(null)
  const [assessmentHistoryBusy, setAssessmentHistoryBusy] = useState(false)
  const [addSessionOpen, setAddSessionOpen] = useState(false)
  const [addSessionBusy, setAddSessionBusy] = useState(false)
  const [removeSessionId, setRemoveSessionId] = useState<string | null>(null)
  const [historyAdd, setHistoryAdd] = useState<{ date: string; lessonId: string; outcome: 'completed' | 'not_finished' }>({ date: todayISO(), lessonId: '', outcome: 'completed' })

  const loadProfile = useCallback(async () => {
    if (!id) return
    setLoading(true)
    setError(null)
    const [sRes, pRes, planRes, lRes, rRes, aRes, pointRes, planHistoryRes, attRes, fRes, projectRes, ovRes, sessionsRes, cwRes, cwNotesRes, curriculum] = await Promise.all([
      supabase.from('students').select('*, levels(name), subscriptions(name), centres(name), student_schedules(day_of_week,start_time,active)').eq('id', id).maybeSingle(),
      supabase.from('student_progress').select('*').eq('student_id', id).maybeSingle(),
      supabase
        .from('remediation_plans')
        .select('*, assessment:assessments!remediation_plans_assessment_id_fkey(notes)')
        .eq('student_id', id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      fetchAllRows(() => supabase
        .from('lesson_records')
        .select('*, profiles(name), levels(name), lessons(title)')
        .eq('student_id', id)
        .order('date', { ascending: false }).order('id')),
      supabase
        .from('remediation_lessons')
        .select('*, profiles(name)')
        .eq('student_id', id)
        .order('date', { ascending: false }),
      fetchAllRows(() => supabase
        .from('assessments')
        .select('*, profiles(name), levels(name)')
        .eq('student_id', id)
        .order('date', { ascending: false })
        .order('created_at', { ascending: false }).order('id')),
      fetchAllRows(() => supabase.from('assessment_points').select('*').order('id')),
      supabase.from('remediation_plans').select('id,assessment_id,remediation_path').eq('student_id', id),
      fetchAllRows(() => supabase.from('attendance').select('*').eq('student_id', id).order('date', { ascending: false }).order('id')),
      supabase
        .from('feedback_sheets')
        .select('*, lesson_records(date, lesson_number, level_id, levels(name)), attended_sessions(date, session_number, outcome, lessons(title, lesson_number))')
        .eq('student_id', id)
        .order('created_at', { ascending: false }),
      supabase
        .from('student_project_durations')
        .select('*')
        .eq('student_id', id)
        .order('start_date', { ascending: false }),
      supabase
        .from('progress_overrides')
        .select('*, profiles(name)')
        .eq('student_id', id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      fetchAllRows(() => supabase
        .from('attended_sessions')
        .select('*, lessons(lesson_number,title,level_id,lesson_kind), student_projects(name), assessment_records:assessments(id), remediation_lessons(id)')
        .eq('student_id', id)
        .order('date', { ascending: false })
        .order('session_number', { ascending: false }).order('id')),
      supabase.from('creative_weeks').select('*').order('start_date', { ascending: false }),
      supabase.from('creative_week_notes').select('*').eq('student_id', id).order('updated_at', { ascending: false }),
      loadCurriculum(),
    ])
    if (sRes.error || pRes.error || lRes.error || rRes.error || aRes.error || pointRes.error || planHistoryRes.error || attRes.error || fRes.error || projectRes.error || sessionsRes.error || cwRes.error || cwNotesRes.error) {
      setError(
        sRes.error?.message ??
          pRes.error?.message ??
          lRes.error?.message ??
          rRes.error?.message ??
          aRes.error?.message ??
          pointRes.error?.message ??
          planHistoryRes.error?.message ??
          attRes.error?.message ??
          fRes.error?.message ??
          projectRes.error?.message ??
          sessionsRes.error?.message ??
          cwRes.error?.message ??
          cwNotesRes.error?.message ??
          'Unknown error',
      )
      setLoading(false)
      return
    }
    const studentData = (sRes.data ?? null) as Student | null
    setStudent(studentData)
    setProgress((pRes.data ?? null) as StudentProgress | null)
    setPlan(
      planRes.data && ['required', 'in_progress', 'ready_for_reassessment', 'intervention_required'].includes((planRes.data as RemediationPlan).status)
        ? (planRes.data as RemediationPlan)
        : null,
    )
    setLessons((lRes.data ?? []) as LessonRecord[])
    setHistorySessions((sessionsRes.data ?? []) as ProfileSession[])
    setRemediationLessons((rRes.data ?? []) as RemediationLesson[])
    setAssessments((aRes.data ?? []) as Assessment[])
    setAssessmentPoints((pointRes.data ?? []) as AssessmentPoint[])
    setRemediationPlanHistory((planHistoryRes.data ?? []) as Pick<RemediationPlan, 'id' | 'assessment_id' | 'remediation_path'>[])
    setAttendance((attRes.data ?? []) as Attendance[])
    setFeedback((fRes.data ?? []) as FeedbackSheet[])
    setProjects((projectRes.data ?? []) as StudentProject[])
    setCreativeWeeks((cwRes.data ?? []) as CreativeWeek[])
    setCreativeNotes((cwNotesRes.data ?? []) as CreativeWeekNote[])
    // Only treat it as "the reason the student is where they are" if nothing
    // has completed since (i.e. it set the lesson the student is still on).
    const override = (ovRes.data ?? null) as ProgressOverride | null
    setLastOverride(override && studentData && override.new_lesson_id === studentData.current_lesson_id ? override : null)
    setLevels(curriculum.levels)
    setCurriculumLessons(curriculum.lessons)
    setLoading(false)
  }, [id])

  const load = useCallback(async () => {
    try {
      await loadProfile()
    } catch (failure) {
      setError(failure && typeof failure === 'object' && 'message' in failure ? String(failure.message) : 'Unable to load student')
      setLoading(false)
    }
  }, [loadProfile])

  useEffect(() => {
    void load()
  }, [load])

  async function saveLessonHistoryEdit() {
    if (!lessonEdit) return
    setLessonEditBusy(true)
    const { error: editError } = await supabase.rpc('update_lesson_history', {
      in_lesson_record_id: lessonEdit.id,
      in_date: lessonEdit.date,
      in_lesson_id: lessonEdit.lessonId,
      in_outcome: lessonEdit.outcome,
    })
    setLessonEditBusy(false)
    if (editError) {
      notify(editError.message, 'error')
      return
    }
    setLessonEdit(null)
    notify('Lesson history updated', 'success')
    await load()
  }

  function openAssessmentHistoryEditor(assessment: Assessment) {
    const point = assessmentPoints.find((item) => item.id === assessment.assessment_point_id)
    const assessmentLesson = curriculumLessons.find((lesson) => lesson.id === point?.after_lesson_id)
    if (!assessmentLesson || !assessment.attended_session_id) {
      notify('This assessment is not linked to an editable curriculum session', 'error')
      return
    }
    if (assessment.id !== assessments[0]?.id) {
      notify('Only the latest assessment can be edited because later attempts may depend on it', 'error')
      return
    }
    const planForAssessment = remediationPlanHistory.find((item) => item.assessment_id === assessment.id || item.id === assessment.remediation_plan_id)
    setAssessmentHistoryEdit({
      kind: 'edit',
      id: assessment.id,
      date: assessment.date,
      lessonId: assessmentLesson.id,
      result: assessment.passed ? 'PASS' : 'FAIL',
      remediationPath: planForAssessment?.remediation_path ?? 'remediation_lessons',
    })
  }

  async function saveAssessmentHistoryEdit() {
    if (!assessmentHistoryEdit) return
    if (!assessmentHistoryEdit.date || !assessmentHistoryEdit.lessonId || !assessmentHistoryEdit.result) return
    if (assessmentHistoryEdit.result === 'FAIL' && !assessmentHistoryEdit.remediationPath) return
    setAssessmentHistoryBusy(true)
    const saveError = assessmentHistoryEdit.kind === 'convert'
      ? (await supabase.rpc('convert_lesson_history_to_assessment', {
          in_lesson_record_id: assessmentHistoryEdit.id,
          in_date: assessmentHistoryEdit.date,
          in_assessment_lesson_id: assessmentHistoryEdit.lessonId,
          in_result: assessmentHistoryEdit.result,
          in_remediation_path: assessmentHistoryEdit.remediationPath,
        })).error
      : (await supabase.rpc('edit_assessment_history', {
          in_assessment_id: assessmentHistoryEdit.id,
          in_date: assessmentHistoryEdit.date,
          in_assessment_lesson_id: assessmentHistoryEdit.lessonId,
          in_result: assessmentHistoryEdit.result,
          in_remediation_path: assessmentHistoryEdit.remediationPath,
        })).error
    setAssessmentHistoryBusy(false)
    if (saveError) {
      notify(saveError.message, 'error')
      return
    }
    setAssessmentHistoryEdit(null)
    notify(assessmentHistoryEdit.kind === 'convert' ? 'Lesson converted to an assessment session' : 'Assessment history corrected', 'success')
    await load()
  }

  async function saveAddedLessonSession() {
    if (!student || !historyAdd.date || !historyAdd.lessonId || !profile) return
    setAddSessionBusy(true)
    const { error: sessionError } = await supabase.rpc('record_attended_session', {
      in_student_id: student.id,
      in_actual_lesson_id: historyAdd.lessonId,
      in_date: historyAdd.date,
      in_outcome: historyAdd.outcome,
    })
    if (sessionError) {
      setAddSessionBusy(false)
      notify(sessionError.message, 'error')
      return
    }
    const dayLabel = new Date(`${historyAdd.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })
    const { error: attendanceError } = await supabase.from('attendance').upsert({
      student_id: student.id,
      date: historyAdd.date,
      scheduled_day: student.preferred_day ?? dayLabel,
      actual_day: dayLabel,
      instructor_id: profile.id,
      status: historyAdd.outcome === 'completed' ? 'Completed' : 'Arrived',
    }, { onConflict: 'student_id,date' })
    setAddSessionBusy(false)
    setAddSessionOpen(false)
    notify(attendanceError ? `Session added, but attendance could not be updated: ${attendanceError.message}` : 'Lesson session added', attendanceError ? 'error' : 'success')
    await load()
  }

  async function removeHistorySession(session: ProfileSession) {
    const confirmed = window.confirm('Remove this session and its linked feedback? The student will remain marked as attended for that date.')
    if (!confirmed) return
    setRemoveSessionId(session.id)
    const { error: removeError } = await supabase.rpc('delete_attended_session', { in_session_id: session.id })
    setRemoveSessionId(null)
    if (removeError) {
      notify(removeError.message, 'error')
      return
    }
    notify('Session and linked feedback removed', 'success')
    await load()
  }

  function openTransfer() {
    setTransferCentreId('')
    setTransferDate(todayISO())
    setTransferOpen(true)
  }

  async function transferStudent() {
    if (!student || !transferCentreId || !transferDate) return
    setTransferBusy(true)
    const { error: transferError } = await supabase.rpc('transfer_student_to_centre', {
      in_student_id: student.id,
      in_centre_id: transferCentreId,
      in_effective_date: transferDate,
    })
    setTransferBusy(false)
    if (transferError) {
      notify(transferError.message, 'error')
      return
    }
    setTransferOpen(false)
    notify('Student transferred', 'success')
    await load()
  }

  if (loading) return <LoadingPanel label="Loading student…" />
  if (error) return <ErrorPanel message={error} onRetry={() => void load()} />
  if (!student) {
    return <EmptyState title="Student not found" hint="They may have been removed, or you don't have access." robot />
  }

  const through = todayISO()
  const unlinkedResults = assessments.filter(a => !a.assessment_point_id && !a.attended_session_id && a.date <= through && (a.passed != null || a.result === 'PASS' || a.result === 'FAIL')).length
  const completions = curriculumCompletions(curriculumLessons, historySessions, lessons, assessments, assessmentPoints, through)
  const attendanceStats = studentAttendance(attendance, historySessions, through)
  const attendancePct = attendanceStats.percentage
  const detailedVisits = attendanceStats.rows.filter(row => row.sessionNumber != null && (row.kind === 'attended' || row.kind === 'extra')).length
  const absent = attendanceStats.outstandingAbsences
  const needsAction = plan || student.pending_assessment_point_id || (progress && progress.current_kind !== 'normal' && progress.current_kind !== 'complete')
  const levelComplete = isLevelComplete(progress)
  const remediationTitles = new Map(historySessions.map((session) => [session.id, session.remediation_title]))
  const assessmentBySession = new Map(assessments.map((assessment) => [assessment.attended_session_id, assessment]))
  const linkedRecordIds = new Set(historySessions.map((session) => session.lesson_record_id))
  const lessonById = new Map(curriculumLessons.map((lesson) => [lesson.id, lesson]))
  const outstandingFeedback = feedback.filter((f) => f.status !== 'given')
  const visits = attendanceStats.sessionsAttended
  const block = Math.max(1, Math.ceil(visits / TERM_TIME_BLOCK_SIZE))
  const visitsInBlock = visits - (block - 1) * TERM_TIME_BLOCK_SIZE

  return (
    <div>
      <PageHeader
        title={student.full_name}
        subtitle={[
          progress ? levelLabel({ name: progress.level_name ?? '' }) : student.levels?.name ?? '—',
          describeSlots(student, formatTime12h) || null,
          student.parent_name,
        ]
          .filter(Boolean)
          .join(' · ')}
        accent="blue"
        actions={
          role === 'admin' || role === 'management' ? (
            <>
              <button className="btn-ghost" onClick={() => setEditing(true)}>Edit details</button>
              {role === 'admin' && <button className="btn-primary" onClick={openTransfer}>Transfer centre</button>}
            </>
          ) : undefined
        }
      />
      <Link to="/students" className="text-sm text-slate-600 hover:underline">← Back to students</Link>

      {!student.current_lesson_id && (
        <StartingLessonCard studentId={student.id} studentName={student.full_name} onDone={() => void load()} />
      )}

      {/* Current lesson hero — the single most important fact on this page */}
      <section className="card card-accent-top p-5 my-5" style={{ ['--accent-color' as string]: 'var(--rt-blue)' }}>
        <div className="grid sm:grid-cols-2 gap-5">
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-600 mb-1">Current lesson</div>
            <div className="text-xl font-bold text-[color:var(--rt-ink)]">
              {levelComplete
                ? `${levelLabel({ name: progress?.level_name ?? '' })} — Level complete`
                : progress?.current_lesson_number != null
                  ? `${levelLabel({ name: progress.level_name ?? '' })} — Lesson ${progress.current_lesson_number}`
                  : 'Curriculum complete'}
            </div>
            {progress?.current_lesson_title && (
              <div className="text-sm text-slate-600 mt-0.5">{progress.current_lesson_title}</div>
            )}
            {lastOverride && (
              <div className="mt-2 inline-flex items-center gap-1.5 text-xs bg-[color:var(--rt-blue-tint)] text-[color:var(--rt-link)] rounded-full px-2.5 py-1">
                <span aria-hidden>✎</span>
                Manually set by {lastOverride.profiles?.name ?? 'an admin'} on {formatShortDate(lastOverride.created_at)}
                {lastOverride.reason ? `: "${lastOverride.reason}"` : ''}
              </div>
            )}
          </div>
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-600 mb-1">Next lesson</div>
            <div className="text-xl font-semibold text-slate-600">
              {progress?.next_lesson_number != null
                ? `${levelLabel({ name: progress.level_name ?? '' })} — Lesson ${progress.next_lesson_number}`
                : '—'}
            </div>
            {progress?.next_lesson_title && <div className="text-sm text-slate-600 mt-0.5">{progress.next_lesson_title}</div>}
          </div>
        </div>
        {(role === 'admin' || role === 'instructor') && (
          <div className="mt-4 pt-4 border-t border-slate-100">
            <ChangeLessonControl
              studentId={student.id}
              levels={levels}
              lessons={curriculumLessons}
              currentLevelId={student.current_level_id}
              onDone={() => void load()}
            />
          </div>
        )}
      </section>

      {needsAction && (
        <div className="mb-5">
          <AssessmentPanel
            studentId={student.id}
            pendingAssessmentPointId={student.pending_assessment_point_id}
            focusTopic={progress?.focus_topic ?? null}
            plan={plan}
          />
        </div>
      )}

      {outstandingFeedback.length > 0 && (
        <div className="mb-5 flex flex-col gap-2">
          {outstandingFeedback.map((f) => (
            <div key={f.id} className="card card-accent-top p-3 flex items-center justify-between gap-3 flex-wrap" style={{ ['--accent-color' as string]: 'var(--rt-red)' }}>
              <span className="text-sm">
                <span aria-hidden>📝</span> Outstanding feedback for Lesson {f.lesson_records?.lesson_number ?? '—'}
                {f.lesson_records?.date ? ` (${formatShortDate(f.lesson_records.date)})` : ''}
              </span>
              <FeedbackControl feedbackId={f.id} status={f.status} studentName={student.full_name} onChanged={() => void load()} variant="full" />
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-5">
        <StatCard value={visits} label="Sessions attended" />
        {student.subscriptions?.name === 'Term Time' && (
          <StatCard value={`${visitsInBlock} / ${TERM_TIME_BLOCK_SIZE}`}
            label={`Term-time block ${block}${visitsInBlock === TERM_TIME_BLOCK_SIZE ? ' complete' : ''}`} />
        )}
        <StatCard
          value={attendancePct == null ? '—' : `${attendancePct}%`}
          label="Attendance rate"
          tone={attendancePct != null && attendancePct < 80 ? 'warn' : 'good'}
        />
        <StatCard value={attendanceStats.catchUpsAttended} label="Catch-up / extra sessions" />
        <StatCard value={attendanceStats.madeUp} label="Absences made up" />
        <StatCard value={absent} label="Outstanding absences" tone={absent > 2 ? 'bad' : undefined} />
      </div>
      <p className="-mt-3 mb-5 text-xs text-slate-600">
        Sessions attended counts recorded visits, including catch-ups, assessments and projects. An attended day with no session details counts as one visit. Each attended catch-up or extra session can cover one absence.
      </p>

      <details className="mb-5 text-sm">
        <summary className="cursor-pointer font-medium">See how visits were counted</summary>
        <p className="mt-2">Sessions attended: {detailedVisits} with session details + {attendanceStats.sessionsAttended - detailedVisits} from attendance marks alone = {attendanceStats.sessionsAttended}.</p>
      </details>

      <StudentProjectsPanel studentId={student.id} projects={projects} onChanged={() => void load()} />

      <div className="grid md:grid-cols-3 gap-6">
        <div className="card p-4">
          <h3 className="font-semibold mb-3">Details</h3>
          <dl className="text-sm space-y-2">
            <div><dt className="text-slate-600">Centre</dt><dd>{student.centres?.name ?? 'Centre unavailable'}</dd></div>
            {(role === 'admin' || role === 'management') && <div><dt className="text-slate-600">Date of birth</dt><dd>{student.date_of_birth ? formatDisplayDate(student.date_of_birth) : '—'}</dd></div>}
            <div><dt className="text-slate-600">Parent</dt><dd>{student.parent_name ?? '—'}</dd></div>
            {(role === 'admin' || role === 'management') && <div><dt className="text-slate-600">Contact</dt><dd>{student.parent_contact ?? '—'}</dd></div>}
            <div><dt className="text-slate-600">Subscription</dt><dd>{student.subscriptions?.name ?? '—'}</dd></div>
            <div><dt className="text-slate-600">Joined</dt><dd>{student.date_joined ? formatDisplayDate(student.date_joined) : '—'}</dd></div>
            {student.notes && (
              <div><dt className="text-slate-600">Notes</dt><dd className="whitespace-pre-wrap">{student.notes}</dd></div>
            )}
          </dl>
        </div>

        <div className="card p-4 md:col-span-2">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h3 className="font-semibold">Learning history</h3>
            {(role === 'admin' || role === 'instructor') && (
              <button className="btn-primary text-sm" onClick={() => {
                const currentNormalLesson = curriculumLessons.find((lesson) => lesson.id === student.current_lesson_id && lesson.lesson_kind === 'normal')
                const currentLevelLesson = curriculumLessons.find((lesson) => lesson.level_id === student.current_level_id && lesson.lesson_kind === 'normal')
                setHistoryAdd({ date: todayISO(), lessonId: currentNormalLesson?.id ?? currentLevelLesson?.id ?? curriculumLessons.find((lesson) => lesson.lesson_kind === 'normal')?.id ?? '', outcome: 'completed' })
                setAddSessionOpen(true)
              }}>+ Add session</button>
            )}
          </div>
          <p className="text-xs text-slate-600 mb-3">Learning history lists curriculum lessons, assessment results and remediation. Recorded sessions below shows each visit, including assessment and project sessions.</p>
          <details className="mb-3 text-sm">
            <summary className="cursor-pointer font-medium">Curriculum lessons completed · {completions.length}</summary>
            <p className="mt-1 text-slate-600">Each finished curriculum lesson or assessment counts once. Both Pass and Fail are finished attempts.</p>
            {unlinkedResults > 0 && <p className="mt-1 text-slate-600">Historical assessment results without a curriculum link: {unlinkedResults}. These appear in assessment history and cannot independently identify a completed lesson.</p>}
            <ul className="mt-1 list-disc pl-5">{completions.map(({ lesson, date }) =>
              <li key={lesson.id}>{levels.find(level => level.id === lesson.level_id)?.name} · {lesson.title} · {formatShortDate(date)}</li>
            )}</ul>
          </details>
          {(assessments.length > 0 || remediationLessons.length > 0) && (
            <>
              <h4 className="font-medium mb-2">Assessments & remediation</h4>
              <p className="text-xs text-slate-600 mb-2">The latest curriculum assessment can be corrected here before remediation sessions or a later assessment depend on it.</p>
              <ul className="divide-y divide-slate-100">
                {assessments.map((a) => {
                  const point = assessmentPoints.find((item) => item.id === a.assessment_point_id)
                  const assessmentLesson = curriculumLessons.find((lesson) => lesson.id === point?.after_lesson_id)
                  const isLatestAssessment = assessments[0]?.id === a.id
                  const isCurriculumSession = a.type === 'curriculum_assessment' && Boolean(a.attended_session_id && assessmentLesson)
                  return (
                    <li key={a.id} className="py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3 text-sm">
                      <div>
                        <span className={`font-medium ${a.passed ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {a.passed ? 'PASS' : 'FAIL'}
                        </span>
                        <span className="text-slate-600"> · {assessmentLesson ? `Assessment ${assessmentLesson.lesson_number}: ${assessmentLesson.title}` : a.type} · attempt {a.attempt_number}</span>
                        {a.notes && <p className="mt-1 whitespace-pre-wrap break-words text-slate-600">{a.notes}</p>}
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-3 text-xs">
                        <span className="text-slate-600 sm:whitespace-nowrap sm:text-right">{formatShortDate(a.date)} · {a.profiles?.name ?? 'Unassigned'}</span>
                        {(role === 'admin' || role === 'instructor') && isCurriculumSession && isLatestAssessment && (
                          <button
                            className="text-[color:var(--rt-link)] hover:underline"
                            onClick={() => openAssessmentHistoryEditor(a)}
                          >Edit</button>
                        )}
                      </div>
                    </li>
                  )
                })}
                {remediationLessons.map((r) => (
                  <li key={r.id} className="py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3 text-sm">
                    <div>
                      <span className="font-medium">Remediation lesson {r.lesson_number}</span>
                      {r.attended_session_id && remediationTitles.get(r.attended_session_id) && (
                        <span> · {remediationTitles.get(r.attended_session_id)}</span>
                      )}
                      {r.topic && <span className="text-slate-600"> · {r.topic}</span>}
                      {r.notes && <p className="mt-1 whitespace-pre-wrap break-words text-slate-600">{r.notes}</p>}
                    </div>
                    <div className="text-slate-600 text-xs sm:whitespace-nowrap sm:text-right">
                      {formatShortDate(r.date)} · {r.profiles?.name ?? 'Unassigned'}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {lessons.length === 0 ? (
            <EmptyState title="No curriculum lessons recorded yet" hint="Assessment and project sessions are listed separately below." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {lessons.map((l) => (
                <li key={l.id} className="py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3 text-sm">
                  <div className="min-w-0">
                    <span className="font-medium">Lesson {l.lesson_number}{l.lessons?.title ? `: ${l.lessons.title}` : ''}</span>
                    <span className="text-slate-600"> · {l.levels?.name ?? `Level ${l.level_id}`}</span>
                    {l.status !== 'completed' && <span className="badge ml-2">Not finished</span>}
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-3 text-xs">
                    <span className="text-slate-600 sm:whitespace-nowrap sm:text-right">{formatShortDate(l.date)} · {l.profiles?.name ?? 'Unassigned'}</span>
                    {(role === 'admin' || role === 'instructor') && (
                      <div className="flex flex-wrap items-center justify-end gap-3">
                        <button className="text-[color:var(--rt-link)] hover:underline" onClick={() => setLessonEdit({ id: l.id, date: l.date, lessonId: l.lesson_id ?? curriculumLessons.find((lesson) => lesson.level_id === l.level_id && lesson.lesson_number === l.lesson_number)?.id ?? '', outcome: l.status === 'completed' ? 'completed' : 'not_finished' })}>Edit</button>
                        <button
                          className="text-[color:var(--rt-link)] hover:underline"
                          onClick={() => setAssessmentHistoryEdit({
                            kind: 'convert',
                            id: l.id,
                            date: l.date,
                            lessonId: assessmentPoints.find((point) => point.active && point.level_id === l.level_id)?.after_lesson_id ?? '',
                            result: '',
                            remediationPath: 'remediation_lessons',
                          })}
                        >Convert to assessment</button>
                        <RemoveUnlinkedLesson recordId={l.id} lessonNumber={l.lesson_number}
                          linked={linkedRecordIds.has(l.id)} onRemoved={load} />
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          <h4 className="font-medium mt-5 mb-2">Recorded sessions</h4>
          <p className="text-xs text-slate-600 mb-2">Assessment results are shown in Learning history above. Assessment and remediation sessions cannot be removed here. Removing other sessions also removes linked feedback; attendance for that date remains marked as attended.</p>
          {historySessions.length === 0 ? (
            <p className="text-sm text-slate-600">No session entries recorded yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {historySessions.map((session) => {
                const linkedAssessment = assessmentBySession.get(session.id)
                const assessmentOrRemediation = Boolean(linkedAssessment || session.assessment_records?.length || session.remediation_title || session.remediation_lessons?.length)
                const title = session.remediation_title
                  ? `Remediation: ${session.remediation_title}`
                  : session.project_id
                  ? `Project: ${session.student_projects?.name ?? 'Project'}`
                  : session.lessons
                  ? `${requiresAssessmentResult(lessonById.get(session.actual_lesson_id ?? '')) ? 'Assessment' : session.lessons.lesson_kind === 'assessment' ? 'Assessment' : 'Lesson'} ${session.lessons.lesson_number}: ${session.lessons.title}`
                    : 'Session'
                return (
                  <li key={session.id} className="py-2 flex items-center justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <span className="font-medium">{title}</span>
                      <span className="text-slate-600"> · session {session.session_number} · {formatShortDate(session.date)}</span>
                      {linkedAssessment && <span className="badge ml-2">Assessment session</span>}
                      {session.outcome === 'not_finished' && <span className="badge ml-2">Not finished</span>}
                    </div>
                    {(role === 'admin' || role === 'instructor') && (
                      assessmentOrRemediation
                        ? <span className="text-xs text-slate-600">Protected record</span>
                        : <button className="text-xs text-rose-700 hover:underline" disabled={removeSessionId === session.id} onClick={() => void removeHistorySession(session)}>{removeSessionId === session.id ? 'Removing…' : 'Remove'}</button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <h3 className="font-semibold mt-5 mb-3">Feedback sheets</h3>
          {feedback.length === 0 ? (
            <EmptyState title="No feedback sheets yet" hint="A feedback sheet is created automatically for every attended session." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {feedback.map((f) => {
                const lessonNum = f.attended_sessions?.lessons?.lesson_number ?? f.lesson_records?.lesson_number
                const sessionDate = f.attended_sessions?.date ?? f.lesson_records?.date
                return (
                  <li key={f.id} className="py-2 flex items-center justify-between gap-3 text-sm flex-wrap">
                    <div>
                      <span className="font-medium">{lessonNum != null ? `Lesson ${lessonNum}` : 'Lesson'}</span>
                      {f.attended_sessions && f.attended_sessions.session_number > 1 && (
                        <span className="text-slate-600"> · session {f.attended_sessions.session_number}</span>
                      )}
                      {f.attended_sessions?.outcome === 'not_finished' && <span className="badge ml-1">Not finished</span>}
                      {sessionDate && <span className="text-slate-600 text-xs"> · {formatShortDate(sessionDate)}</span>}
                    </div>
                    {f.status === 'given' ? (
                      <span className="badge">Given</span>
                    ) : (
                      <FeedbackControl feedbackId={f.id} status={f.status} studentName={student.full_name} onChanged={() => void load()} variant="full" />
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <h3 className="font-semibold mt-5 mb-3">Attendance</h3>
          {attendanceStats.rows.length === 0 ? (
            <EmptyState title="No attendance recorded yet" />
          ) : (
            <>
              <p className="text-sm text-slate-600 mb-3">
                Scheduled: {describeSlots(student, formatTime12h) || '—'}{student.attendance_pattern === 'fortnightly' ? ' · every other week' : ''}
                {attendancePct != null && <> · {attendancePct}% attendance</>}
              </p>
              {groupAttendanceByMonth(attendanceStats.rows).map(({ month, rows }) => (
                <div key={month} className="mb-4">
                  <div className="text-xs uppercase tracking-wide text-slate-600 mb-1.5">{month}</div>
                  <ul className="divide-y divide-slate-100">
                    {rows.map((a) => (
                      <li key={a.id} className="py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3 text-sm">
                        <div className="flex items-center gap-2">
                          {formatShortDate(a.date)}
                          {a.sessionNumber != null && <span className="text-xs text-slate-600">Session {a.sessionNumber}</span>}
                          {(a.session_type === 'catch_up' || (a.catch_up && a.session_type !== 'special')) && <span className="badge">Catch-up</span>}
                          {a.session_type === 'special' && <span className="badge">Special session</span>}
                          {a.session_type === 'creative_week' && <span className="badge">Creative Week</span>}
                          {a.kind === 'made_up' && <span className="badge bg-[color:var(--rt-green-tint)] text-emerald-800">Made up</span>}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-600">{a.time_in ?? '–'} → {a.time_out ?? '–'}</span>
                          <StatusBadge status={a.status} />
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}

          <h3 className="font-semibold mt-5 mb-3">Creative Week notes</h3>
          {creativeNotes.length === 0 ? (
            <p className="text-sm text-slate-600">No Creative Week notes yet. Notes are written on the Creative Week page — one per student per week, for parent meetings, assessments and the next Creative Week.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {creativeNotes.map((note) => {
                const week = creativeWeeks.find((w) => w.id === note.creative_week_id)
                return (
                  <li key={note.id} className="py-2 text-sm">
                    <div className="font-medium">
                      {week ? `${week.theme} · ${formatShortDate(week.start_date)} – ${formatShortDate(week.end_date)}` : 'Creative Week'}
                    </div>
                    <p className="text-slate-700 mt-0.5 whitespace-pre-wrap">{note.note}</p>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>

      {lessonEdit && (
        <ModalOverlay className="flex items-center justify-center bg-black/40 p-4" onClose={() => !lessonEditBusy && setLessonEdit(null)}>
          <div className="card p-5 max-w-lg w-full" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Edit lesson history">
            <h3 className="font-semibold mb-1">Edit lesson history</h3>
            <p className="text-sm text-slate-600 mb-4">Changing this entry also updates its linked session, so register history and progression stay in sync.</p>
            <div className="space-y-3">
              <label className="block text-sm"><span className="block text-slate-600 mb-1">Date</span><input type="date" className="w-full p-2 border border-slate-200 rounded-lg" value={lessonEdit.date} onChange={(event) => setLessonEdit({ ...lessonEdit, date: event.target.value })} disabled={lessonEditBusy} /></label>
              <label className="block text-sm">
                <span className="block text-slate-600 mb-1">Lesson</span>
                <select className="w-full p-2 border border-slate-200 rounded-lg" value={lessonEdit.lessonId} onChange={(event) => setLessonEdit({ ...lessonEdit, lessonId: event.target.value })} disabled={lessonEditBusy}>
                  {levels.map((level) => <optgroup key={level.id} label={level.name}>{curriculumLessons.filter((lesson) => lesson.level_id === level.id && lesson.lesson_kind === 'normal').sort((a, b) => a.lesson_number - b.lesson_number).map((lesson) => <option key={lesson.id} value={lesson.id}>Lesson {lesson.lesson_number}: {lesson.title}</option>)}</optgroup>)}
                </select>
              </label>
              <label className="block text-sm"><span className="block text-slate-600 mb-1">Outcome</span><select className="w-full p-2 border border-slate-200 rounded-lg" value={lessonEdit.outcome} onChange={(event) => setLessonEdit({ ...lessonEdit, outcome: event.target.value as 'completed' | 'not_finished' })} disabled={lessonEditBusy}><option value="completed">Completed</option><option value="not_finished">Not finished</option></select></label>
            </div>
            <div className="flex justify-end gap-2 mt-5"><button className="btn-ghost" onClick={() => setLessonEdit(null)} disabled={lessonEditBusy}>Cancel</button><button className="btn-primary" onClick={() => void saveLessonHistoryEdit()} disabled={lessonEditBusy || !lessonEdit.date || !lessonEdit.lessonId}>{lessonEditBusy ? 'Saving…' : 'Save changes'}</button></div>
          </div>
        </ModalOverlay>
      )}

      {assessmentHistoryEdit && (
        <ModalOverlay className="flex items-center justify-center bg-black/40 p-4" onClose={() => !assessmentHistoryBusy && setAssessmentHistoryEdit(null)}>
          <div className="card p-5 max-w-lg w-full" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={assessmentHistoryEdit.kind === 'convert' ? 'Convert lesson to assessment' : 'Edit assessment history'}>
            <h3 className="font-semibold mb-1">{assessmentHistoryEdit.kind === 'convert' ? 'Convert lesson to assessment' : 'Correct assessment history'}</h3>
            <p className="text-sm text-slate-600 mb-4">
              {assessmentHistoryEdit.kind === 'convert'
                ? 'This replaces the normal lesson record with an assessment session, preserving the date and linked feedback.'
                : 'This updates the assessment and its linked session. Edits are blocked after remediation sessions or later assessments depend on this attempt.'}
            </p>
            <div className="space-y-3">
              <label className="block text-sm"><span className="block text-slate-600 mb-1">Date</span><input type="date" className="w-full p-2 border border-slate-200 rounded-lg" value={assessmentHistoryEdit.date} onChange={(event) => setAssessmentHistoryEdit({ ...assessmentHistoryEdit, date: event.target.value })} disabled={assessmentHistoryBusy} /></label>
              <label className="block text-sm">
                <span className="block text-slate-600 mb-1">Assessment</span>
                <select className="w-full p-2 border border-slate-200 rounded-lg" value={assessmentHistoryEdit.lessonId} onChange={(event) => setAssessmentHistoryEdit({ ...assessmentHistoryEdit, lessonId: event.target.value })} disabled={assessmentHistoryBusy}>
                  <option value="">Choose an assessment</option>
                  {levels.map((level) => {
                    const levelAssessments = curriculumLessons
                      .filter((lesson) => requiresAssessmentResult(lesson) && lesson.level_id === level.id && assessmentPoints.some((point) => point.active && point.after_lesson_id === lesson.id))
                      .sort((a, b) => a.lesson_number - b.lesson_number)
                    return levelAssessments.length > 0 ? (
                      <optgroup key={level.id} label={level.name}>
                        {levelAssessments.map((lesson) => <option key={lesson.id} value={lesson.id}>Assessment {lesson.lesson_number}: {lesson.title}</option>)}
                      </optgroup>
                    ) : null
                  })}
                </select>
              </label>
              <fieldset className="text-sm">
                <legend className="block text-slate-600 mb-1">Result</legend>
                <div className="flex gap-2">
                  {(['PASS', 'FAIL'] as const).map((result) => (
                    <button key={result} type="button" className={`flex-1 px-3 py-2 rounded-lg font-medium ${assessmentHistoryEdit.result === result ? result === 'PASS' ? 'btn-primary' : 'bg-rose-600 text-white' : 'btn-ghost'}`} onClick={() => setAssessmentHistoryEdit({ ...assessmentHistoryEdit, result, remediationPath: assessmentHistoryEdit.remediationPath || 'remediation_lessons' })} disabled={assessmentHistoryBusy}>{result}</button>
                  ))}
                  <button type="button" className={`flex-1 px-3 py-2 rounded-lg font-medium ${assessmentHistoryEdit.result === 'NOT_FINISHED' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setAssessmentHistoryEdit({ ...assessmentHistoryEdit, result: 'NOT_FINISHED' })} disabled={assessmentHistoryBusy}>Not finished</button>
                </div>
              </fieldset>
              {assessmentHistoryEdit.kind === 'edit' && assessmentHistoryEdit.result === 'NOT_FINISHED' && (
                <p className="text-sm text-slate-600">The visit and feedback stay in Recorded sessions. Saving clears the assessment result and any unstarted remediation plan for this attempt.</p>
              )}
              {assessmentHistoryEdit.result === 'FAIL' && (
                <fieldset className="rounded-lg border border-sky-200 bg-sky-50 p-3">
                  <legend className="text-xs text-sky-900 px-1">Remediation path</legend>
                  <div className="flex flex-col gap-2">
                    {REMEDIATION_PATH_OPTIONS.map((option) => (
                      <label key={option.value} className="flex items-start gap-2 text-xs text-sky-900">
                        <input type="radio" className="mt-0.5" name="history-assessment-remediation-path" checked={assessmentHistoryEdit.remediationPath === option.value} onChange={() => setAssessmentHistoryEdit({ ...assessmentHistoryEdit, remediationPath: option.value })} disabled={assessmentHistoryBusy} />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button className="btn-ghost" onClick={() => setAssessmentHistoryEdit(null)} disabled={assessmentHistoryBusy}>Cancel</button>
              <button className="btn-primary" onClick={() => void saveAssessmentHistoryEdit()} disabled={assessmentHistoryBusy || !assessmentHistoryEdit.date || !assessmentHistoryEdit.lessonId || !assessmentHistoryEdit.result || (assessmentHistoryEdit.result === 'FAIL' && !assessmentHistoryEdit.remediationPath)}>
                {assessmentHistoryBusy ? 'Saving…' : assessmentHistoryEdit.kind === 'convert' ? 'Save assessment' : 'Save correction'}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      {addSessionOpen && (
        <ModalOverlay className="flex items-center justify-center bg-black/40 p-4" onClose={() => !addSessionBusy && setAddSessionOpen(false)}>
          <div className="card p-5 max-w-lg w-full" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Add lesson session">
            <h3 className="font-semibold mb-1">Add lesson session</h3>
            <p className="text-sm text-slate-600 mb-4">This records a session and feedback entry. A completed lesson can update lesson progression.</p>
            <div className="space-y-3">
              <label className="block text-sm"><span className="block text-slate-600 mb-1">Date</span><input type="date" className="w-full p-2 border border-slate-200 rounded-lg" value={historyAdd.date} onChange={(event) => setHistoryAdd({ ...historyAdd, date: event.target.value })} disabled={addSessionBusy} /></label>
              <label className="block text-sm">
                <span className="block text-slate-600 mb-1">Lesson</span>
                <select className="w-full p-2 border border-slate-200 rounded-lg" value={historyAdd.lessonId} onChange={(event) => setHistoryAdd({ ...historyAdd, lessonId: event.target.value })} disabled={addSessionBusy}>
                  {levels.map((level) => <optgroup key={level.id} label={level.name}>{curriculumLessons.filter((lesson) => lesson.level_id === level.id && lesson.lesson_kind === 'normal').sort((a, b) => a.lesson_number - b.lesson_number).map((lesson) => <option key={lesson.id} value={lesson.id}>Lesson {lesson.lesson_number}: {lesson.title}</option>)}</optgroup>)}
                </select>
              </label>
              <label className="block text-sm"><span className="block text-slate-600 mb-1">Outcome</span><select className="w-full p-2 border border-slate-200 rounded-lg" value={historyAdd.outcome} onChange={(event) => setHistoryAdd({ ...historyAdd, outcome: event.target.value as 'completed' | 'not_finished' })} disabled={addSessionBusy}><option value="completed">Completed</option><option value="not_finished">Not finished</option></select></label>
            </div>
            <div className="flex justify-end gap-2 mt-5"><button className="btn-ghost" onClick={() => setAddSessionOpen(false)} disabled={addSessionBusy}>Cancel</button><button className="btn-primary" onClick={() => void saveAddedLessonSession()} disabled={addSessionBusy || !historyAdd.date || !historyAdd.lessonId}>{addSessionBusy ? 'Saving…' : 'Add session'}</button></div>
          </div>
        </ModalOverlay>
      )}

      {editing && (
        <StudentForm
          student={student}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false)
            void load()
          }}
        />
      )}

      {transferOpen && (
        <ModalOverlay className="flex items-center justify-center bg-black/40 p-4" onClose={() => !transferBusy && setTransferOpen(false)}>
          <div className="card p-5 max-w-md w-full" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Transfer student to another centre">
            <h3 className="font-semibold mb-2">Transfer {student.full_name}</h3>
            <p className="text-sm text-slate-600 mb-4">
              Historical attendance and session records remain associated with their original centre.
            </p>
            <div className="space-y-3">
              <label className="block text-sm">
                <span className="block text-slate-600 mb-1">Destination centre</span>
                <select className="w-full p-2 border border-slate-200 rounded-lg" value={transferCentreId} onChange={(event) => setTransferCentreId(event.target.value)} disabled={transferBusy}>
                  <option value="">— Choose an active centre —</option>
                  {activeCentres.filter((centre) => centre.id !== student.centre_id).map((centre) => (
                    <option key={centre.id} value={centre.id}>{centre.name}</option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="block text-slate-600 mb-1">Effective date</span>
                <input type="date" className="w-full p-2 border border-slate-200 rounded-lg" value={transferDate} onChange={(event) => setTransferDate(event.target.value)} disabled={transferBusy} required />
              </label>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button className="btn-ghost" onClick={() => setTransferOpen(false)} disabled={transferBusy}>Cancel</button>
              <button className="btn-primary" onClick={() => void transferStudent()} disabled={transferBusy || !transferCentreId || !transferDate}>
                {transferBusy ? 'Transferring…' : 'Transfer student'}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}
    </div>
  )
}
