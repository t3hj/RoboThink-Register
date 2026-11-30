import type { Attendance, AttendedSession, LessonRecord, Student, StudentProgress, StudentRequiringAction } from '../types'
import type { UnmarkedSession } from './attendanceStats'

export interface DashboardUpcomingStudent extends Student {
  progress: StudentProgress | null
}

export interface DashboardData {
  expected: DashboardUpcomingStudent[]
  attendance: Attendance[]
  sessionsToday: Pick<AttendedSession, 'student_id' | 'outcome' | 'actual_lesson_id' | 'project_id'>[]
  recentLessons: LessonRecord[]
  totals: { total: number; active: number }
  needsAction: StudentRequiringAction[]
  feedbackOutstanding: number
  unmarked: (UnmarkedSession & { reason: string })[]
  pendingRequests: number
  needsLesson: number
  /** True when the missing-outcome list came from the RPC and covers the full
   * history; false when it came from the 90-day fallback scans. */
  missingOutcomesFullHistory: boolean
}

/** How long a dashboard payload is served from memory before the next
 *  visit refetches it. Long enough that switching tabs feels instant,
 *  short enough that a colleague's save shows up on its own. */
const CACHE_TTL_MS = 60_000

interface CacheEntry {
  data: DashboardData
  savedAt: number
}

const entries = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<DashboardData | null>>()

/** The cached payload for a scope, or null when there is none or it has
 *  expired. Scopes already encode the day, brand and centre, so a stale
 *  scope can never serve another centre's figures. */
export function getDashboardData(scope: string): DashboardData | null {
  const entry = entries.get(scope)
  if (!entry) return null
  if (Date.now() - entry.savedAt > CACHE_TTL_MS) {
    entries.delete(scope)
    return null
  }
  return entry.data
}

export function setDashboardData(scope: string, data: DashboardData): void {
  entries.set(scope, { data, savedAt: Date.now() })
}

/** A load already running for this scope, if any, so a second visit waits
 *  for it instead of firing a duplicate set of queries. */
export function getInflightDashboardData(scope: string): Promise<DashboardData | null> | null {
  return inflight.get(scope) ?? null
}

export function setInflightDashboardData(scope: string, promise: Promise<DashboardData | null>): void {
  inflight.set(scope, promise)
}

export function clearInflightDashboardData(scope: string): void {
  inflight.delete(scope)
}

/** Drop every cached payload. Called after a register save, so the next
 *  dashboard visit shows the saved record instead of the pre-save figures.
 *  Loads already in flight are left alone; they check scope currency
 *  before applying their results. */
export function invalidateDashboardCache(): void {
  entries.clear()
}

/** Drop cached payloads and in-flight loads. Only for tests, which reuse
 *  one module instance across cases with changing table data. */
export function clearDashboardCache(): void {
  entries.clear()
  inflight.clear()
}
