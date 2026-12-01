import { supabase } from './supabaseClient'
import type { Attendance, AttendedSession, BrandId, LessonRecord, Student, StudentProgress, StudentRequiringAction } from '../types'
import type { MissingOutcomeRow } from './missingOutcomes'

/** The dashboard payload get_dashboard_data returns: the same pieces the
 * dashboard's batched reads return today, in one JSON object. */
export interface DashboardRpcPayload {
  students: Student[]
  pending_requests: number
  attendance: Attendance[]
  sessions_today: Pick<AttendedSession, 'student_id' | 'outcome' | 'actual_lesson_id' | 'project_id'>[]
  recent_lessons: LessonRecord[]
  progress: StudentProgress[]
  needs_action: StudentRequiringAction[]
  feedback_outstanding: number
  recent_attendance: Pick<Attendance, 'student_id' | 'date'>[]
  missing_outcomes: MissingOutcomeRow[]
}

export interface DashboardRpcResult {
  /** The payload, or null when the function has not been applied yet. */
  payload: DashboardRpcPayload | null
  /** Any other failure: the dashboard shows its retry panel, as it does
   * when a batched read fails today. */
  error: { message: string } | null
}

/** PostgREST's code for "no such function": the database does not have the
 * get_dashboard_data RPC yet, so the caller must fall back to the batched
 * reads. */
const FUNCTION_NOT_FOUND = 'PGRST202'

function isPayload(value: unknown): value is DashboardRpcPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as DashboardRpcPayload).students) &&
    Array.isArray((value as DashboardRpcPayload).attendance) &&
    Array.isArray((value as DashboardRpcPayload).missing_outcomes)
  )
}

/** Ask Postgres for the whole dashboard in one call, instead of ~17
 * separate reads. Returns payload null (and no error) when the RPC has not
 * been applied to the live database yet — the caller falls back to the
 * batched reads then. */
export async function loadDashboardRpc(
  centreId: string | null,
  brand: BrandId,
  today: string,
): Promise<DashboardRpcResult> {
  const { data, error } = await supabase.rpc('get_dashboard_data', {
    p_centre_id: centreId,
    p_brand: brand,
    p_today: today,
  })
  if (!error) {
    if (isPayload(data)) return { payload: data, error: null }
    return { payload: null, error: { message: 'Dashboard data came back in an unexpected shape' } }
  }
  if ((error as { code?: string }).code === FUNCTION_NOT_FOUND) return { payload: null, error: null }
  return { payload: null, error }
}
