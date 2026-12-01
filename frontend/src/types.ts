// Database types for RoboThink Register.
// These match the LIVE Supabase schema (public.*), not the older SQL files
// in db/ — see db/README_SCHEMA_DRIFT.md for details.

export type Role = 'admin' | 'instructor' | 'management'
export type BrandId = 'robothink' | 'creative_iq'

export interface Profile {
  id: string
  auth_id: string | null
  name: string
  email: string | null
  role: Role
  active_brand?: BrandId
  created_at: string
}

export interface Centre {
  id: string
  name: string
  brand: BrandId
  active: boolean
  created_at: string
}

export interface StaffCentre {
  staff_id: string
  centre_id: string
  created_at: string
}

export interface Subscription {
  id: number
  name: string
}

export interface Level {
  id: number
  slug: string
  name: string
  sort_order: number
}

export type LessonKind = 'normal' | 'assessment'

export interface Lesson {
  id: string
  level_id: number
  lesson_number: number
  title: string
  description: string | null
  materials: string | null
  objectives: string | null
  notes: string | null
  lesson_kind: LessonKind
  /** Whether Register requires PASS/FAIL when this lesson is selected. */
  assessment_required?: boolean | null
  focus_topic: string | null
  created_at: string
  levels?: { name: string; slug: string; sort_order: number } | null
}

export interface Student {
  id: string
  full_name: string
  brand: BrandId
  centre_id: string | null
  preferred_day: string | null
  preferred_time: string | null
  subscription_id: number | null
  current_level_id: number | null
  current_lesson_id: string | null
  pending_assessment_point_id: string | null
  date_joined: string | null
  date_of_birth: string | null
  active: boolean
  parent_name: string | null
  parent_contact: string | null
  notes: string | null
  override_next_lesson: number | null
  /** 'weekly' (default) or 'fortnightly'. Optional until the fortnightly
   *  migration has been applied to the live database. */
  attendance_pattern?: 'weekly' | 'fortnightly' | null
  /** Any date inside one of a fortnightly student's "on" weeks. */
  fortnight_anchor?: string | null
  /** The student's weekly sessions (day + start time). When absent, the single
   *  preferred_day/preferred_time pair is their only session. */
  student_schedules?: StudentScheduleSlot[] | null
  created_at: string
  // Joined relations (when requested via select with foreign key hints)
  levels?: { name: string; slug: string; sort_order: number } | null
  subscriptions?: { name: string } | null
  centres?: { name: string } | null
}

export type StudentProjectStatus = 'active' | 'completed' | 'on_hold' | 'cancelled'

/** Mirrors public.student_project_durations. duration_days is calculated in
 * Supabase so active projects advance automatically without a client update. */
export interface StudentProject {
  id: string
  student_id: string
  name: string
  description: string | null
  start_date: string
  target_end_date: string | null
  completed_date: string | null
  status: StudentProjectStatus
  duration_days: number | null
  created_at: string
  updated_at: string
}

/** Mirrors the public.student_progress view — the single source of truth for
 *  "what is this student doing right now" across Register/Dashboard/Profile. */
export type ProgressKind = 'normal' | 'assessment' | 'remediation' | 'complete'

export interface StudentProgress {
  student_id: string
  full_name: string
  current_level_id: number | null
  level_name: string | null
  current_lesson_id: string | null
  current_lesson_number: number | null
  current_lesson_title: string | null
  current_kind: ProgressKind
  lessons_completed: number | null
  lessons_required: number | null
  focus_topic: string | null
  next_lesson_id: string | null
  next_lesson_number: number | null
  next_lesson_title: string | null
  total_lessons: number | null
  next_lesson: number | null
}

export type LessonStatus = 'completed' | 'not_completed'
export type AttendanceStatus = 'Not Arrived' | 'Arrived' | 'Absent' | 'Completed'

export interface LessonRecord {
  id: string
  student_id: string
  level_id: number
  lesson_number: number
  lesson_id: string | null
  date: string
  instructor_id: string | null
  status: LessonStatus
  notes: string | null
  assessment_result: string | null
  created_at: string
  // joined
  profiles?: { name: string } | null
  levels?: { name: string } | null
  lessons?: { title: string } | null
}

export type AttendanceSessionType = 'regular' | 'catch_up' | 'special' | 'creative_week'

/** One themed week (Monday to Sunday) at the start of a month, set up in
 *  advance by an admin. RoboThink only — Creative IQ has no Creative Week. */
export interface CreativeWeek {
  id: string
  start_date: string
  end_date: string
  theme: string
  created_by: string | null
  created_at: string
}

/** One free-text note per student per Creative Week — for parent meetings,
 *  assessments, and building on the work at the next Creative Week. */
export interface CreativeWeekNote {
  id: string
  creative_week_id: string
  student_id: string
  note: string
  updated_by: string | null
  updated_at: string
}

/** Winner groups: Junior Engineers, Engineers, Advanced Engineers, Coding. */
export type CreativeWeekLevel = 'jr' | 'eng' | 'adv' | 'coding'

/** One instructor's nomination for one level on one day. One vote per
 *  instructor per level per centre per day; the day's winner per level is
 *  the student with the most votes (see lib/creativeWeek). Round 1 is the
 *  first vote; round 2 is the revote amongst only the tied candidates when
 *  round 1 ties. */
export interface CreativeWeekVote {
  id: string
  creative_week_id: string
  date: string
  centre_id: string
  level: CreativeWeekLevel
  student_id: string
  voter_id: string | null
  round: 1 | 2
  created_at: string
}

/** How a Creative Week winner was decided: outright majority ('vote'),
 *  revote amongst tied candidates ('revote'), or admin choice after the
 *  revote also tied ('admin'). */
export type CreativeWeekWinnerDecision = 'vote' | 'revote' | 'admin'

/** A finalised winner for one level on one day. Rows are written when the
 *  day's winners are finalised — before that, winners are derived from the
 *  votes, and the votes stay anonymous (see lib/creativeWeek). */
export interface CreativeWeekWinner {
  id: string
  creative_week_id: string
  date: string
  centre_id: string
  level: CreativeWeekLevel
  student_id: string
  decided_by: CreativeWeekWinnerDecision
  finalised_at: string
}

export interface Attendance {
  id: string
  student_id: string
  date: string
  scheduled_day: string | null
  actual_day: string | null
  time_in: string | null
  time_out: string | null
  status: AttendanceStatus
  instructor_id: string | null
  catch_up: boolean
  session_type: AttendanceSessionType
  created_at: string
}

export type AssessmentResult = 'PASS' | 'FAIL'

export interface AssessmentPoint {
  id: string
  level_id: number
  after_lesson_id: string
  focus_topic: string | null
  active: boolean
  created_at: string
}

export interface Assessment {
  id: string
  student_id: string
  type: string
  date: string
  result: AssessmentResult | string | null
  score: number | null
  instructor_id: string | null
  notes: string | null
  attempt_number: number
  passed: boolean | null
  remediation_required: boolean
  remediation_plan_id: string | null
  level_id: number | null
  assessment_point_id: string | null
  attended_session_id: string | null
  created_at: string
  // joined
  profiles?: { name: string } | null
  levels?: { name: string } | null
}

export type RemediationStatus =
  | 'required'
  | 'in_progress'
  | 'ready_for_reassessment'
  | 'completed'
  | 'intervention_required'

export type RemediationPath = 'repeat_next_lesson' | 'remediation_lessons'

export interface RemediationPlan {
  id: string
  student_id: string
  level_id: number
  assessment_id: string | null
  assessment_point_id: string | null
  topic: string | null
  lessons_required: number
  lessons_completed: number
  status: RemediationStatus
  remediation_path: RemediationPath
  assessment?: { notes: string | null } | null
  created_at: string
  completed_at: string | null
}

export interface RemediationLesson {
  id: string
  remediation_plan_id: string
  student_id: string
  level_id: number
  lesson_number: number
  date: string
  topic: string | null
  notes: string | null
  instructor_id: string | null
  status: LessonStatus
  attended_session_id: string | null
  created_at: string
  profiles?: { name: string } | null
}

export interface DailyAward {
  id: string
  date: string
  builder_id: string | null
  builder_reason: string | null
  coder_id: string | null
  coder_reason: string | null
  recorded_by: string | null
  created_at: string
}

export interface ProgressOverride {
  id: string
  student_id: string
  previous_lesson: number | null
  new_lesson: number
  reason: string
  admin_id: string | null
  created_at: string
  previous_level_id: number | null
  new_level_id: number | null
  previous_lesson_id: string | null
  new_lesson_id: string | null
  profiles?: { name: string } | null
}

/** Mirrors public.students_requiring_assessment_action (dashboard/reports). */
export interface StudentRequiringAction {
  student_id: string
  full_name: string
  current_level: string | null
  action: string
  remediation_lessons_completed: number | null
}

export type FeedbackStatus = 'not_written' | 'written_not_taken' | 'given'

export interface FeedbackSheet {
  id: string
  lesson_record_id: string | null
  attended_session_id: string | null
  student_id: string
  status: FeedbackStatus
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
  // joined
  lesson_records?: { date: string; lesson_number: number; level_id: number; levels?: { name: string } | null } | null
  attended_sessions?: { date: string; session_number: number; outcome: string; lessons?: { title: string; lesson_number: number } | null } | null
}

export type SessionOutcome = 'completed' | 'not_finished'
export type LeftAsideReason =
  | 'motors_not_working'
  | 'sensor_issue'
  | 'missing_pieces'
  | 'build_incomplete'
  | 'coding_incomplete'
  | 'ran_out_of_time'
  | 'needed_help'
  | 'other'

/** One row per attended occurrence — mirrors public.attended_sessions.
 *  Multiple rows can exist for the same student/lesson (a repeat, or two
 *  sessions in one day); each gets its own feedback sheet. Recording a
 *  session never advances progression on its own — only
 *  complete_current_lesson's underlying call to record_attended_session
 *  does that, and only when the actual lesson taught matches the
 *  student's current progression lesson. */
export interface AttendedSession {
  id: string
  student_id: string
  date: string
  session_number: number
  actual_lesson_id: string | null
  project_id?: string | null
  remediation_title?: string | null
  outcome: SessionOutcome
  lesson_record_id: string | null
  instructor_id: string | null
  created_at: string
  left_aside: boolean
  left_aside_identifier: string | null
  left_aside_reason: LeftAsideReason | null
  left_aside_note: string | null
  /** Joined when the register loads assessment sessions. */
  assessment_records?: { result: string | null }[] | null
  // joined
  lessons?: { lesson_number: number; title: string; level_id: number } | null
}

export type TermTimeFollowupStatus = 'needs_follow_up' | 'contacted' | 'extended' | 'not_continuing' | 'snoozed'

export interface TermTimeFollowup {
  id: string
  student_id: string
  lesson_record_id: string | null
  lessons_completed_in_block: number | null
  session_block: number | null
  next_follow_up_date: string | null
  status: TermTimeFollowupStatus
  notes: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
  // joined
  students?: { full_name: string } | null
}

export interface StudentScheduleSlot {
  day_of_week: string
  start_time: string
  active?: boolean
  week_pattern?: string
}

/** What an instructor submits when asking for a student to be added. */
export interface StudentRequestPayload {
  full_name: string
  subscription_id: number | null
  slots: { day: string; time: string }[]
  attendance_pattern: 'weekly' | 'fortnightly'
  fortnight_anchor: string | null
  notes: string | null
}

export interface StudentRequest {
  id: string
  centre_id: string
  brand: string
  requested_by: string
  status: 'pending' | 'approved' | 'rejected'
  payload: StudentRequestPayload
  review_note: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  created_student_id: string | null
  created_at: string
  // Joined relations
  centres?: { name: string } | null
  requester?: { full_name: string } | null
}
