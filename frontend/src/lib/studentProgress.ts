import type { StudentProgress } from '../types'

type ProgressShape = Pick<StudentProgress, 'current_lesson_number' | 'total_lessons' | 'current_kind'>

/**
 * True when the student has finished every lesson in their current level.
 * The view says so explicitly (kind 'complete'), or the derived lesson
 * number has run past the level's last lesson — e.g. a student who completed
 * all 89 lessons shows a current lesson of 90. Either way there is no
 * lesson left to do in this level, so the UI should say the level is
 * complete instead of showing a lesson number beyond the level's total.
 */
export function isLevelComplete(progress: ProgressShape | null | undefined): boolean {
  if (!progress) return false
  if (progress.current_kind === 'complete') return true
  return (
    progress.current_lesson_number != null &&
    progress.total_lessons != null &&
    progress.current_lesson_number > progress.total_lessons
  )
}

/**
 * Progress percentage, never above 100. A past-the-end lesson number would
 * otherwise render a bar wider than its track (e.g. 90 of 89 -> 101%).
 */
export function progressPercent(
  currentLessonNumber: number | null | undefined,
  totalLessons: number | null | undefined,
): number | null {
  if (currentLessonNumber == null || !totalLessons) return null
  return Math.min(100, Math.round((currentLessonNumber / totalLessons) * 100))
}
