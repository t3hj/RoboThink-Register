import { useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../lib/auth'
import { useToast } from './Toast'
import { BusyButton } from './ui'
import FeedbackControl from './FeedbackControl'
import { friendlyMessage } from '../lib/errors'
import { levelLabel } from '../lib/curriculum'
import { sessionRecommendedLesson } from '../lib/expectedLesson'
import { isRemediationDue, REMEDIATION_PATH_OPTIONS, requiresAssessmentResult } from '../lib/assessment'
import {
  NOT_FINISHED_REASONS,
  attendanceState,
  nearbyLessonNumbers,
  outcomeToAttendanceStatus,
  previouslyCompletedWarningDate,
  saveOperationFor,
  validateLeftAside,
  type RegisterAttendanceState,
} from '../lib/attendedSessionsUi'
import type { AssessmentResult, Attendance, AttendedSession, CreativeWeek, FeedbackSheet, Lesson, Level, LeftAsideReason, RemediationPath, RemediationPlan, SessionOutcome, Student, StudentProject } from '../types'

interface Props {
  student: Student
  date: string
  dayLabel: string
  levels: Level[]
  lessons: Lesson[]
  attendance: Attendance | null
  sessionsToday: AttendedSession[]
  projects: StudentProject[]
  plan: RemediationPlan | null
  feedbackBySessionId: Map<string, FeedbackSheet>
  /** The Creative Week covering this date, if one is set up. Null on a
   *  normal week — or when the brand is Creative IQ, which has no
   *  Creative Week. */
  creativeWeek?: CreativeWeek | null
  /** `undefined` keeps the stored lesson; `null` means recorded history is
   *  authoritative but no next lesson can be resolved. A lesson value is the
   *  history-derived default, including across a term boundary. */
  expectedLesson?: Lesson | null
  /** Completed lessons by level and lesson number, with the date. */
  previouslyCompleted: Map<number, Map<number, string>>
  onChanged: () => void
}

type Draft = {
  activity: 'lesson' | 'project'
  lessonId: string
  outcome: SessionOutcome
  leftAside: boolean
  identifier: string
  reason: LeftAsideReason | ''
  note: string
  projectId: string
  assessmentResult: AssessmentResult | ''
  remediationPath: RemediationPath | ''
  focusNote: string
}

// Once the session RPC succeeds, retries only finish these follow-up writes.
// They must never call an insert RPC again, including for assessments/projects.
type PendingSave = {
  sessionId: string | null
  projectId: string | null
  outcome: SessionOutcome
  needsProjectLink: boolean
  successMessage: string
}

function blankDraft(defaultLessonId: string): Draft {
  return { activity: 'lesson', lessonId: defaultLessonId, outcome: 'completed', leftAside: false, identifier: '', reason: '', note: '', projectId: '', assessmentResult: '', remediationPath: '', focusNote: '' }
}

export default function SessionEntryRow({
  student,
  date,
  dayLabel,
  levels,
  lessons,
  attendance,
  sessionsToday,
  projects,
  plan,
  feedbackBySessionId,
  expectedLesson,
  previouslyCompleted,
  creativeWeek,
  onChanged,
}: Props) {
  const { profile } = useAuth()
  const { notify } = useToast()
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [hasRecordedSession, setHasRecordedSession] = useState(false)
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  function reportError(message: string) { setActionError(message) }
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null)
  const [lessonScope, setLessonScope] = useState<'recommended' | 'nearby' | 'all'>('recommended')

  const state: RegisterAttendanceState = attendanceState(attendance?.status)
  const isCreativeWeek = attendance?.session_type === 'creative_week'
  const lessonById = useMemo(() => new Map(lessons.map((l) => [l.id, l])), [lessons])
  // The same history-derived lesson shown in LessonsToday, with the stored
  // current lesson used only when progression has no applicable history.
  const storedLesson = student.current_lesson_id ? lessonById.get(student.current_lesson_id) ?? null : null
  const recommendedLesson = sessionRecommendedLesson(expectedLesson, storedLesson)
  const currentLevelId = recommendedLesson?.level_id ?? student.current_level_id
  const currentLevel = levels.find((l) => l.id === currentLevelId) ?? null
  const lessonsInLevel = useMemo(
    () => lessons.filter((l) => l.level_id === currentLevelId && l.lesson_kind === 'normal').sort((a, b) => a.lesson_number - b.lesson_number),
    [lessons, currentLevelId],
  )
  const defaultLessonId = recommendedLesson?.id ?? (expectedLesson === undefined ? lessonsInLevel[0]?.id ?? '' : '')

  const showBlankFormAutomatically = !isRemediationDue(plan) && state === 'attended' && sessionsToday.length === 0 && !editingSessionId && !hasRecordedSession && !isCreativeWeek
  const formOpen = draft != null || showBlankFormAutomatically
  const activeDraft: Draft | null = draft ?? (showBlankFormAutomatically ? blankDraft(defaultLessonId) : null)

  /** Flip this session between a normal session and a Creative Week one.
   *  The attendance upsert leaves every other column alone, so an existing
   *  lesson record (the rare case where a build also completed a lesson)
   *  is untouched. Works on an already-marked row, which is how Monday
   *  30 November gets backfilled. */
  async function toggleCreativeWeek() {
    if (!profile || state !== 'attended') return
    setActionError(null)
    setBusy(true)
    const ok = await upsertAttendance({
      status: attendance?.status === 'Completed' ? 'Completed' : 'Arrived',
      session_type: isCreativeWeek ? 'regular' : 'creative_week',
    })
    setBusy(false)
    if (ok) onChanged()
  }

  function startDraft() {
    setDetailsOpen(true)
    setActionError(null)
    setDraft(blankDraft(defaultLessonId))
    setEditingSessionId(null)
    setLessonScope('recommended')
  }

  function startEdit(session: AttendedSession) {
    setDetailsOpen(true)
    setActionError(null)
    setEditingSessionId(session.id)
    setDraft({
      activity: session.project_id && !session.actual_lesson_id ? 'project' : 'lesson',
      lessonId: session.actual_lesson_id ?? '',
      outcome: session.outcome,
      leftAside: session.left_aside,
      identifier: session.left_aside_identifier ?? '',
      reason: session.left_aside_reason ?? '',
      note: session.left_aside_note ?? '',
      projectId: session.project_id ?? '',
      assessmentResult: '',
      remediationPath: '',
      focusNote: '',
    })
    setLessonScope('all')
  }

  async function upsertAttendance(values: Partial<Attendance> & { status: Attendance['status'] }) {
    if (!profile) {
      reportError('Your profile is not loaded — cannot record who made this change.')
      return false
    }
    const { error } = await supabase.from('attendance').upsert(
      {
        student_id: student.id,
        date,
        scheduled_day: student.preferred_day ?? dayLabel,
        actual_day: dayLabel,
        instructor_id: profile.id,
        ...values,
      },
      { onConflict: 'student_id,date' },
    )
    if (error) {
      reportError(friendlyMessage(error.message))
      return false
    }
    return true
  }

  async function markAttended() {
    setActionError(null)
    setBusy(true)
    const ok = await upsertAttendance({ status: attendance?.status === 'Completed' ? 'Completed' : 'Arrived' })
    setBusy(false)
    if (ok) {
      if (sessionsToday.length === 0) setDetailsOpen(true)
      onChanged()
    }
  }

  async function markAbsent() {
    setActionError(null)
    setBusy(true)
    const ok = await upsertAttendance({ status: 'Absent', time_in: null, time_out: null })
    setBusy(false)
    if (ok) {
      notify(`${student.full_name} marked absent`, 'success')
      onChanged()
    }
  }

  async function finishSavedSession(saved: PendingSave) {
    if (saved.needsProjectLink) {
      if (!saved.sessionId) {
        reportError('The session was recorded, but its reference was not returned. Check the student’s history before recording anything else.')
        onChanged()
        return
      }
      const { data, error } = await supabase.from('attended_sessions')
        .update({ project_id: saved.projectId }).eq('id', saved.sessionId).select('id').maybeSingle()
      if (error || !data) {
        reportError(`The session is already recorded, but its project selection could not be updated. ${error ? friendlyMessage(error.message) : 'The saved session could not be found.'} Retry the remaining updates below.`)
        onChanged()
        return
      }
      saved = { ...saved, needsProjectLink: false }
      setPendingSave(saved)
    }
    const attendanceSaved = await upsertAttendance({ status: outcomeToAttendanceStatus(saved.outcome) })
    if (!attendanceSaved) {
      setActionError((message) => `The session is already recorded, but attendance could not be updated. ${message ?? ''} Retry the remaining updates below.`)
      onChanged()
      return
    }
    setPendingSave(null)
    setDraft(null)
    setEditingSessionId(null)
    setDetailsOpen(false)
    notify(saved.successMessage, 'success')
    onChanged()
  }

  async function save() {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    try {
      setActionError(null)
      if (pendingSave) await finishSavedSession(pendingSave)
      else await saveDraft()
    } catch {
      reportError('The save could not be fully confirmed. Check the recorded sessions below. If the session is already recorded, retry only the remaining updates.')
      onChanged()
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  async function saveDraft() {
    setActionError(null)
    if (!activeDraft) return
    if (activeDraft.activity === 'project' && !activeDraft.projectId) {
      reportError('Choose a project first.')
      return
    }
    if (activeDraft.activity === 'lesson' && !activeDraft.lessonId) {
      reportError('Choose a lesson first.')
      return
    }
    const selectedForSave = lessonById.get(activeDraft.lessonId)
    if (activeDraft.activity === 'lesson' && requiresAssessmentResult(selectedForSave)) {
      if (editingSessionId) {
        reportError('Assessment lessons are recorded as new sessions. Cancel this edit and record a new session instead.')
        return
      }
      if (activeDraft.outcome === 'completed' && !activeDraft.assessmentResult) {
        reportError('Choose PASS or FAIL for this assessment.')
        return
      }
      if (activeDraft.outcome === 'completed' && activeDraft.assessmentResult === 'FAIL' && plan?.status !== 'ready_for_reassessment' && !activeDraft.remediationPath) {
        reportError('Choose a remediation path before recording a FAIL.')
        return
      }
    }
    const validationError = activeDraft.activity === 'project' ? null : validateLeftAside(activeDraft)
    if (validationError) {
      reportError(validationError)
      return
    }
    setBusy(true)
    if (activeDraft.activity === 'project') {
      const result = editingSessionId
        ? await supabase.rpc('update_project_session', { in_session_id: editingSessionId, in_project_id: activeDraft.projectId, in_outcome: activeDraft.outcome, in_date: date })
        : await supabase.rpc('record_project_session', { in_student_id: student.id, in_project_id: activeDraft.projectId, in_outcome: activeDraft.outcome, in_date: date })
      if (result.error) {
        reportError(friendlyMessage(result.error.message))
        return
      }
      const saved: PendingSave = {
        sessionId: editingSessionId ?? (typeof result.data === 'string' ? result.data : null),
        projectId: activeDraft.projectId,
        outcome: activeDraft.outcome,
        needsProjectLink: false,
        successMessage: editingSessionId ? 'Project session updated' : `Project session recorded for ${student.full_name}`,
      }
      setHasRecordedSession(true)
      setPendingSave(saved)
      await finishSavedSession(saved)
      return
    }

    const args = {
      in_actual_lesson_id: activeDraft.lessonId,
      in_outcome: activeDraft.outcome,
      in_left_aside: activeDraft.leftAside,
      in_left_aside_identifier: activeDraft.leftAside ? activeDraft.identifier.trim() : null,
      in_left_aside_reason: activeDraft.leftAside ? activeDraft.reason || null : null,
      in_left_aside_note: activeDraft.leftAside && activeDraft.reason === 'other' ? activeDraft.note.trim() : null,
    }
    let sessionId: string | null = null
    let error: { message: string } | null = null
    if (requiresAssessmentResult(selectedForSave)) {
      const assessmentArgs = {
        in_student_id: student.id,
        in_assessment_lesson_id: activeDraft.lessonId,
        in_date: date,
        in_remediation_path: activeDraft.remediationPath || 'remediation_lessons',
      }
      const result = activeDraft.outcome === 'not_finished' ? 'NOT_FINISHED' : activeDraft.assessmentResult
      const focusNote = activeDraft.focusNote.trim()
      const assessmentResult = result === 'FAIL' && focusNote
        ? await supabase.rpc('record_assessment_with_focus', { ...assessmentArgs, in_focus_note: focusNote })
        : await supabase.rpc('record_assessment_lesson_session', { ...assessmentArgs, in_result: result })
      sessionId = typeof assessmentResult.data === 'string' ? assessmentResult.data : null
      error = assessmentResult.error
    } else {
      const regularResult = saveOperationFor(editingSessionId) === 'update'
        ? await supabase.rpc('update_attended_session', { in_session_id: editingSessionId, ...args })
        : await supabase.rpc('record_attended_session', { in_student_id: student.id, in_date: date, ...args })
      sessionId = editingSessionId ?? (typeof regularResult.data === 'string' ? regularResult.data : null)
      error = regularResult.error
    }
    if (error) {
      setBusy(false)
      reportError(friendlyMessage(error.message))
      return
    }
    const originalProjectId = editingSessionId ? sessionsToday.find((session) => session.id === editingSessionId)?.project_id ?? null : null
    const saved: PendingSave = {
      sessionId,
      projectId: activeDraft.projectId || null,
      outcome: activeDraft.outcome,
      needsProjectLink: (activeDraft.projectId || null) !== originalProjectId,
      successMessage: requiresAssessmentResult(selectedForSave)
        ? activeDraft.outcome === 'not_finished'
          ? `${selectedForSave?.title ?? 'Assessment'} marked not finished for ${student.full_name}`
          : `${selectedForSave?.title ?? 'Assessment'}: ${activeDraft.assessmentResult} recorded for ${student.full_name}`
        : editingSessionId ? 'Session updated' : `Session recorded for ${student.full_name}`,
    }
    setHasRecordedSession(true)
    setPendingSave(saved)
    await finishSavedSession(saved)
  }

  const selectedLesson = activeDraft ? lessonById.get(activeDraft.lessonId) : null
  const editingSameLessonAsBefore =
    editingSessionId != null && sessionsToday.find((s) => s.id === editingSessionId)?.actual_lesson_id === activeDraft?.lessonId
  const completedDate = selectedLesson
    ? previouslyCompletedWarningDate(selectedLesson.level_id, selectedLesson.lesson_number, previouslyCompleted, editingSameLessonAsBefore)
    : null
  const showRepeatWarning = selectedLesson?.lesson_kind === 'normal' && !requiresAssessmentResult(selectedLesson) && completedDate != null

  const nearbyNumbers = recommendedLesson ? nearbyLessonNumbers(recommendedLesson.lesson_number, lessonsInLevel.length) : []
  const nearbyLessons = lessonsInLevel.filter((l) => nearbyNumbers.includes(l.lesson_number))
  const activeProjects = projects.filter((project) => project.status === 'active')
  const failNeedsRemediationChoice = activeDraft?.assessmentResult === 'FAIL' && plan?.status !== 'ready_for_reassessment'
  const draftProjects = activeDraft?.projectId && !activeProjects.some((project) => project.id === activeDraft.projectId)
    ? [...activeProjects, ...projects.filter((project) => project.id === activeDraft.projectId)]
    : activeProjects

  async function updateSessionProject(session: AttendedSession, projectId: string) {
    setActionError(null)
    setBusy(true)
    const { error } = await supabase.from('attended_sessions').update({ project_id: projectId || null }).eq('id', session.id)
    setBusy(false)
    if (error) {
      reportError(friendlyMessage(error.message))
      return
    }
    onChanged()
  }

  return (
    <div className="flex flex-col gap-3">
      {actionError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800" role="alert">
          <p className="font-medium">{pendingSave ? `Session recorded for ${student.full_name} — update incomplete` : `Please check ${student.full_name}’s entry`}</p>
          <p className="mt-1">{actionError}</p>
          {pendingSave
            ? <BusyButton busy={busy} className="btn-ghost mt-2" onClick={() => void save()}>Retry remaining updates</BusyButton>
            : <button type="button" className="mt-2 underline" onClick={() => setActionError(null)}>Dismiss error</button>}
        </div>
      )}
      {/* Attendance state */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          className={`text-sm px-3 py-2 rounded-lg font-medium min-w-[5.5rem] ${state === 'attended' ? 'btn-primary' : 'btn-ghost'}`}
          disabled={busy || pendingSave != null}
          aria-pressed={state === 'attended'}
          onClick={() => void markAttended()}
        >
          Attended
        </button>
        <button
          className={`text-sm px-3 py-2 rounded-lg font-medium min-w-[5.5rem] ${state === 'absent' ? 'bg-[color:var(--rt-danger)] text-white' : 'btn-ghost'}`}
          disabled={busy || pendingSave != null}
          aria-pressed={state === 'absent'}
          onClick={() => void markAbsent()}
        >
          Absent
        </button>
        {creativeWeek && state === 'attended' && (
          <button
            className={`text-sm px-3 py-2 rounded-lg font-medium ${isCreativeWeek ? 'btn-primary' : 'btn-ghost'}`}
            disabled={busy || pendingSave != null}
            aria-pressed={isCreativeWeek}
            onClick={() => void toggleCreativeWeek()}
          >
            {isCreativeWeek ? '✓ Creative Week' : 'Creative Week'}
          </button>
        )}
        {state === 'not_entered' && <span className="text-xs text-slate-600">Not entered yet</span>}
      </div>

      {(state === 'attended' || sessionsToday.length > 0 || draft != null) && (
        <details className="group rounded-lg border border-slate-200" open={detailsOpen} onToggle={(event) => setDetailsOpen(event.currentTarget.open)}>
          <summary className="flex flex-wrap cursor-pointer list-none items-center gap-2 p-2.5 text-sm [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1 font-medium">Session details<span className="sr-only"> for {student.full_name}</span></span>
            {/* A Creative Week session needs no session details: the
                attendance mark is the whole record, so it reads as recorded
                instead of "Needs recording" — and without the amber warning
                style. A linked lesson still shows its recorded count. */}
            <span className={`badge ${draft || (sessionsToday.length === 0 && !isCreativeWeek) ? 'badge-assess' : ''}`}>
              {pendingSave ? 'Recorded · update pending' : draft ? 'Unsaved changes' : sessionsToday.length > 0 ? `${sessionsToday.length} recorded${sessionsToday.at(-1)?.outcome === 'not_finished' ? ' · not finished' : ''}` : hasRecordedSession ? 'Recorded · refreshing' : isCreativeWeek ? 'Creative Week' : 'Needs recording'}
            </span>
            <span className="text-slate-600 group-open:rotate-180" aria-hidden>⌄</span>
          </summary>
          <div className="flex flex-col gap-3 border-t border-slate-100 p-2.5 sm:p-3">
      {/* Creative Week: no lesson is recorded unless the build also
          completed one — the next lesson stays put. The lesson form below
          is the optional link for that rare case. */}
      {creativeWeek && state === 'attended' && (
        <div className="rounded-lg border border-[color:var(--rt-blue)] bg-[color:var(--rt-blue-tint)] p-2.5 text-sm">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-medium">Creative Week — {creativeWeek.theme}</span>
            <button className="btn-ghost text-xs" disabled={busy || pendingSave != null} onClick={() => void toggleCreativeWeek()}>
              {isCreativeWeek ? 'Remove Creative Week mark' : 'Mark as Creative Week'}
            </button>
          </div>
          {isCreativeWeek ? (
            <p className="text-slate-600 mt-1">
              No lesson is recorded for this session, so {student.full_name}&rsquo;s next lesson stays put.
              {sessionsToday.length === 0 && ' If this build also completed a lesson, record it below.'}
            </p>
          ) : (
            <p className="text-slate-600 mt-1">Mark this session as Creative Week instead of a normal lesson. The next lesson stays put unless a build also completes one.</p>
          )}
          {isCreativeWeek && sessionsToday.length === 0 && !formOpen && (
            <button className="btn-ghost text-sm self-start mt-2" disabled={busy} onClick={startDraft}>
              This build also completed a lesson
            </button>
          )}
        </div>
      )}
      {/* Existing sessions for this date */}
      {sessionsToday.length > 0 && (
        <ul className="flex flex-col gap-2">
          {sessionsToday.map((s) => {
            const lesson = s.actual_lesson_id ? lessonById.get(s.actual_lesson_id) : undefined
            const fb = feedbackBySessionId.get(s.id)
            return (
              <li key={s.id} className="bg-slate-50 rounded-lg p-2.5 text-sm">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <span className="font-medium">Session {s.session_number}</span>
                    <span className="text-slate-600"> · {s.remediation_title ? `Remediation: ${s.remediation_title}` : s.project_id && !lesson ? `Project: ${projects.find((project) => project.id === s.project_id)?.name ?? 'Project'}` : lesson ? `${requiresAssessmentResult(lesson) ? 'Assessment' : 'Lesson'} ${lesson.lesson_number}: ${lesson.title}` : 'Lesson'}</span>
                    {s.outcome === 'not_finished' && !requiresAssessmentResult(lesson) && <span className="badge ml-1.5">Not finished</span>}
                    {s.left_aside && <span className="badge badge-assess ml-1.5">Build {s.left_aside_identifier} left aside</span>}
                  </div>
                  {!s.remediation_title && <label className="flex items-center gap-1.5 text-xs text-slate-600">
                    <span>Project</span>
                    <select
                      className="p-1.5 border border-slate-200 rounded-md bg-white text-slate-700"
                      value={s.project_id ?? ''}
                      disabled={busy || pendingSave != null || editingSessionId === s.id}
                      onChange={(event) => void updateSessionProject(s, event.target.value)}
                      aria-label={`Project for session ${s.session_number}`}
                    >
                      <option value="">No project</option>
                      {projects.map((project) => (
                        <option key={project.id} value={project.id}>{project.name}{project.status === 'active' ? '' : ` (${project.status.replace('_', ' ')})`}</option>
                      ))}
                    </select>
                  </label>}
                  {!s.remediation_title && (requiresAssessmentResult(lesson) ? (
                    s.outcome === 'not_finished'
                      ? <span className="badge">Not finished</span>
                      : <span className="badge badge-assess">{s.assessment_records?.[0]?.result ?? 'No result saved'}</span>
                  ) : (
                    <button className="text-xs text-slate-600 hover:underline" disabled={busy || pendingSave != null} onClick={() => {
                      if (editingSessionId === s.id) { setDraft(null); setEditingSessionId(null) }
                      else startEdit(s)
                    }}>
                      {editingSessionId === s.id ? 'Cancel' : 'Edit'}
                    </button>
                  ))}
                </div>
                {fb && (
                  <div className="mt-1.5">
                    <FeedbackControl feedbackId={fb.id} status={fb.status} studentName={student.full_name} onChanged={onChanged} variant="full" />
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {state === 'attended' && !formOpen && !pendingSave && (
        <button className="btn-ghost text-sm self-start" disabled={busy} onClick={startDraft}>
          + Record {sessionsToday.length > 0 || hasRecordedSession ? 'another session' : 'session details'}
        </button>
      )}

      {/* Session entry / edit form */}
      {state === 'attended' && activeDraft && !pendingSave && (
        <div className="bg-slate-50 rounded-lg p-3 flex flex-col gap-3">
          <div className="flex gap-2" role="group" aria-label="Session activity">
            {(['lesson', 'project'] as const).map((activity) => {
              const editingNormalSession = editingSessionId != null && !sessionsToday.find((session) => session.id === editingSessionId)?.project_id
              return <button key={activity} type="button" disabled={activity === 'project' && editingNormalSession} className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ${activeDraft.activity === activity ? 'btn-primary' : 'btn-ghost'} disabled:opacity-40`} onClick={() => setDraft({ ...activeDraft, activity })}>
                {activity === 'lesson' ? 'Normal lesson' : 'Project'}
              </button>
            })}
          </div>
          {activeDraft.activity === 'project' && (
            <>
              <label className="block text-sm">
                <span className="block text-slate-600 mb-1">Project worked on</span>
                <select className="w-full p-2 border border-slate-200 rounded-lg text-sm bg-white" value={activeDraft.projectId} onChange={(event) => setDraft({ ...activeDraft, projectId: event.target.value })}>
                  <option value="">— Choose an active project —</option>
                  {draftProjects.filter((project) => project.status === 'active' || project.id === activeDraft.projectId).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </label>
              <div>
                <span className="block text-sm font-medium text-slate-600 mb-1.5">Project session outcome</span>
                <div className="flex gap-2">
                  <button className={`flex-1 text-sm px-3 py-2 rounded-lg font-medium ${activeDraft.outcome === 'completed' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setDraft({ ...activeDraft, outcome: 'completed' })}>Completed</button>
                  <button className={`flex-1 text-sm px-3 py-2 rounded-lg font-medium ${activeDraft.outcome === 'not_finished' ? 'bg-[color:var(--rt-yellow)] text-[color:var(--rt-ink)]' : 'btn-ghost'}`} onClick={() => setDraft({ ...activeDraft, outcome: 'not_finished' })}>Not finished</button>
                </div>
              </div>
            </>
          )}
          {activeDraft.activity === 'lesson' && (
          <>
          <div>
            <div className="flex flex-col items-start sm:flex-row sm:items-center sm:justify-between gap-2 mb-1.5">
              <span className="text-sm font-medium text-slate-600">Actual lesson taught</span>
              <div className="flex flex-wrap gap-1 text-xs" role="group" aria-label="Lesson picker options">
                {(['recommended', 'nearby', 'all'] as const).map((scope) => (
                  <button
                    key={scope}
                    className={`min-h-9 px-2.5 py-1 rounded-full ${lessonScope === scope ? 'bg-[color:var(--rt-primary)] text-white' : 'bg-white border border-slate-200 text-slate-600'}`}
                    onClick={() => setLessonScope(scope)}
                  >
                    {scope === 'recommended' ? 'Recommended' : scope === 'nearby' ? 'Nearby' : 'All lessons'}
                  </button>
                ))}
              </div>
            </div>

            {draftProjects.length > 0 && (
              <label className="block mb-2 text-sm">
                <span className="block text-xs text-slate-600 mb-1">Project worked on in this session</span>
                <select
                  className="w-full p-2 border border-slate-200 rounded-lg text-sm bg-white"
                  value={activeDraft.projectId}
                  onChange={(event) => setDraft({ ...activeDraft, projectId: event.target.value })}
                >
                  <option value="">No project</option>
                  {draftProjects.map((project) => <option key={project.id} value={project.id}>{project.name}{project.status === 'active' ? '' : ` (${project.status.replace('_', ' ')})`}</option>)}
                </select>
              </label>
            )}

            {lessonScope === 'recommended' && recommendedLesson && (
              <button
                className={`w-full text-left p-2.5 rounded-lg border text-sm ${activeDraft.lessonId === recommendedLesson.id ? 'border-[color:var(--rt-blue)] bg-[color:var(--rt-blue-tint)]' : 'border-slate-200 bg-white'}`}
                onClick={() => setDraft({ ...activeDraft, lessonId: recommendedLesson.id, assessmentResult: '', remediationPath: '', focusNote: '' })}
              >
                {requiresAssessmentResult(recommendedLesson) ? 'Assessment' : 'Lesson'} {recommendedLesson.lesson_number}: {recommendedLesson.title}
                <span className="block text-xs text-slate-600">Student's current expected lesson</span>
              </button>
            )}

            {lessonScope === 'recommended' && !recommendedLesson && expectedLesson === null && (
              <p className="text-xs text-slate-600">No next curriculum lesson is available from the recorded history. Choose All lessons to record a catch-up or correction.</p>
            )}

            {lessonScope === 'nearby' && (
              <div className="grid grid-cols-1 gap-1.5">
                {nearbyLessons.map((l) => (
                  <button
                    key={l.id}
                    className={`w-full text-left p-2 rounded-lg border text-sm ${activeDraft.lessonId === l.id ? 'border-[color:var(--rt-blue)] bg-[color:var(--rt-blue-tint)]' : 'border-slate-200 bg-white'}`}
                    onClick={() => setDraft({ ...activeDraft, lessonId: l.id, assessmentResult: '', remediationPath: '', focusNote: '' })}
                  >
                    {requiresAssessmentResult(l) ? 'Assessment' : 'Lesson'} {l.lesson_number}: {l.title}
                  </button>
                ))}
              </div>
            )}

            {lessonScope === 'all' && (
              <select
                className="w-full p-2 border border-slate-200 rounded-lg text-sm bg-white"
                value={activeDraft.lessonId}
                onChange={(e) => setDraft({
                  ...activeDraft,
                  lessonId: e.target.value,
                  assessmentResult: e.target.value === activeDraft.lessonId ? activeDraft.assessmentResult : '',
                  remediationPath: e.target.value === activeDraft.lessonId ? activeDraft.remediationPath : '',
                  focusNote: e.target.value === activeDraft.lessonId ? activeDraft.focusNote : '',
                })}
                aria-label="Choose any lesson"
              >
                <optgroup label={currentLevel ? levelLabel(currentLevel) : 'Current level'}>
                  {lessonsInLevel.filter((l) => !requiresAssessmentResult(l)).map((l) => (
                    <option key={l.id} value={l.id}>Lesson {l.lesson_number}: {l.title}</option>
                  ))}
                </optgroup>
                {Object.entries(
                  lessons
                    .filter((l) => l.lesson_kind === 'normal' && !requiresAssessmentResult(l) && l.level_id !== currentLevelId)
                    .reduce<Record<string, Lesson[]>>((acc, l) => {
                      const lvl = levels.find((lv) => lv.id === l.level_id)
                      const key = lvl ? levelLabel(lvl) : 'Other'
                      acc[key] = [...(acc[key] ?? []), l]
                      return acc
                    }, {}),
                ).map(([label, ls]) => (
                  <optgroup key={label} label={label}>
                    {ls
                      .sort((a, b) => a.lesson_number - b.lesson_number)
                      .map((l) => (
                        <option key={l.id} value={l.id}>Lesson {l.lesson_number}: {l.title}</option>
                      ))}
                  </optgroup>
                ))}
                {Object.entries(
                  lessons
                    .filter((l) => requiresAssessmentResult(l))
                    .reduce<Record<string, Lesson[]>>((acc, l) => {
                      const lvl = levels.find((lv) => lv.id === l.level_id)
                      const key = lvl ? levelLabel(lvl) : 'Other'
                      acc[key] = [...(acc[key] ?? []), l]
                      return acc
                    }, {}),
                ).map(([label, ls]) => (
                  <optgroup key={`assessment-${label}`} label={`${label} — Assessments`}>
                    {ls
                      .sort((a, b) => a.lesson_number - b.lesson_number)
                      .map((l) => (
                        <option key={l.id} value={l.id}>Assessment {l.lesson_number}: {l.title}</option>
                      ))}
                  </optgroup>
                ))}
              </select>
            )}

            {requiresAssessmentResult(selectedLesson) && activeDraft.outcome === 'completed' && (
              <div className="mt-2 rounded-lg border border-sky-200 bg-sky-50 p-3">
                <span className="block text-sm font-medium text-sky-900 mb-2">Assessment result required</span>
                <div className="flex gap-2">
                  {(['PASS', 'FAIL'] as const).map((result) => (
                    <button
                      key={result}
                      className={`flex-1 text-sm px-3 py-2 rounded-lg font-medium ${activeDraft.assessmentResult === result ? result === 'PASS' ? 'btn-primary' : 'bg-rose-600 text-white' : 'btn-ghost'}`}
                      onClick={() => setDraft({ ...activeDraft, outcome: 'completed', assessmentResult: result, remediationPath: result === 'PASS' ? '' : activeDraft.remediationPath })}
                    >
                      {result}
                    </button>
                  ))}
                </div>
                {activeDraft.assessmentResult === 'FAIL' && (
                  <label className="block mt-3 text-sm text-sky-900">
                    <span className="block mb-1 font-medium">Skills to practise (optional)</span>
                    <textarea
                      className="w-full rounded-lg border border-sky-200 bg-white p-2"
                      rows={2}
                      maxLength={1000}
                      value={activeDraft.focusNote}
                      onChange={(event) => setDraft({ ...activeDraft, focusNote: event.target.value })}
                    />
                  </label>
                )}
                {failNeedsRemediationChoice && (
                  <fieldset className="mt-3">
                    <legend className="text-xs text-sky-900 mb-1">Remediation path (required before saving):</legend>
                    <div className="flex flex-col gap-1.5">
                      {REMEDIATION_PATH_OPTIONS.map((option) => (
                        <label key={option.value} className="flex items-start gap-1.5 text-xs text-sky-900">
                          <input
                            type="radio"
                            name={`assessment-remediation-${student.id}`}
                            className="mt-0.5"
                            checked={activeDraft.remediationPath === option.value}
                            onChange={() => setDraft({ ...activeDraft, remediationPath: option.value })}
                          />
                          <span>{option.label}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </div>
            )}

            {requiresAssessmentResult(selectedLesson) && activeDraft.outcome === 'not_finished' && (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                This assessment will be saved as not finished. Record PASS or FAIL when it is completed.
              </p>
            )}

            {showRepeatWarning && selectedLesson && completedDate && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2 mt-2">
                This student previously completed Lesson {selectedLesson.lesson_number} on {completedDate}. Recording this session will count it as a repeat.
              </p>
            )}
          </div>

          <div>
            <span className="block text-sm font-medium text-slate-600 mb-1.5">Outcome</span>
            <div className="flex gap-2">
              <button
                className={`flex-1 text-sm px-3 py-2 rounded-lg font-medium ${activeDraft.outcome === 'completed' ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setDraft({ ...activeDraft, outcome: 'completed' })}
              >
                Completed
              </button>
              <button
                className={`flex-1 text-sm px-3 py-2 rounded-lg font-medium ${activeDraft.outcome === 'not_finished' ? 'bg-[color:var(--rt-yellow)] text-[color:var(--rt-ink)]' : 'btn-ghost'}`}
                onClick={() => setDraft({ ...activeDraft, outcome: 'not_finished', assessmentResult: '', remediationPath: '', focusNote: '' })}
              >
                Not Finished
              </button>
            </div>
          </div>

          {!requiresAssessmentResult(selectedLesson) && activeDraft.outcome === 'not_finished' && (
            <div className="bg-white rounded-lg border border-slate-200 p-2.5">
              <label className="flex items-center gap-2 text-sm mb-2">
                <input
                  type="checkbox"
                  checked={activeDraft.leftAside}
                  onChange={(e) => setDraft({ ...activeDraft, leftAside: e.target.checked })}
                />
                Build/laptop left aside to finish later
              </label>
              {activeDraft.leftAside && (
                <div className="flex flex-col gap-2">
                  <label className="text-sm block">
                    <span className="block text-slate-600 mb-1">Identifier</span>
                    <input
                      type="text"
                      placeholder="e.g. B12, Laptop 7, 23"
                      className="w-full p-2 border border-slate-200 rounded-lg text-sm"
                      value={activeDraft.identifier}
                      onChange={(e) => setDraft({ ...activeDraft, identifier: e.target.value })}
                    />
                  </label>
                  <label className="text-sm block">
                    <span className="block text-slate-600 mb-1">Reason</span>
                    <select
                      className="w-full p-2 border border-slate-200 rounded-lg text-sm"
                      value={activeDraft.reason}
                      onChange={(e) => setDraft({ ...activeDraft, reason: e.target.value as LeftAsideReason })}
                    >
                      <option value="">— Choose —</option>
                      {NOT_FINISHED_REASONS.map((r) => (
                        <option key={r.value} value={r.value}>{r.label}</option>
                      ))}
                    </select>
                  </label>
                  {activeDraft.reason === 'other' && (
                    <label className="text-sm block">
                      <span className="block text-slate-600 mb-1">Note</span>
                      <input
                        type="text"
                        className="w-full p-2 border border-slate-200 rounded-lg text-sm"
                        value={activeDraft.note}
                        onChange={(e) => setDraft({ ...activeDraft, note: e.target.value })}
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
          </>
          )}

          <div className="flex justify-end gap-2">
            <button
              className="btn-ghost text-sm"
              disabled={busy}
              onClick={() => {
                setDraft(null)
                setEditingSessionId(null)
                setDetailsOpen(false)
              }}
            >
              Cancel
            </button>
            <BusyButton busy={busy} disabled={activeDraft.activity === 'project' ? !activeDraft.projectId : !activeDraft.lessonId} onClick={() => void save()} className="btn-primary text-sm">
              Save
            </BusyButton>
          </div>
        </div>
      )}
          </div>
        </details>
      )}
    </div>
  )
}
