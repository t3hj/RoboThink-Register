import type { StudentProgress } from '../types'

type ProgressShape = Pick<
  StudentProgress,
  'current_lesson_number' | 'total_lessons' | 'current_kind' | 'lessons_completed'
>

/**
 * True only when the view says the level is finished (kind 'complete').
 * A lesson number past the level total does NOT mean the level is done:
 * a student who did lessons out of order can have a derived next lesson
 * beyond the last lesson while many lessons remain undone.
 */
export function isLevelComplete(progress: ProgressShape | null | undefined): boolean {
  return progress?.current_kind === 'complete'
}

/**
 * Completion percentage. Prefers lessons actually completed over the
 * derived lesson number — the number can run past the level total for
 * students who did lessons out of order — and never exceeds 100.
 */
export function progressPercent(progress: ProgressShape | null | undefined): number | null {
  if (!progress) return null
  const total = progress.total_lessons
  if (!total) return null
  if (progress.lessons_completed != null) {
    return Math.min(100, Math.round((progress.lessons_completed / total) * 100))
  }
  if (progress.current_lesson_number == null) return null
  return Math.min(100, Math.round((progress.current_lesson_number / total) * 100))
}

/**
 * The lesson fragment for a Students card, e.g. ' · Lesson 45 of 89'.
 * When the derived next lesson runs past the level total, the number is
 * the next-lesson pointer, not progress — so show how much is actually
 * done instead of a misleading 'Lesson 90 of 89'.
 */
export function studentProgressText(progress: ProgressShape | null | undefined): string {
  if (!progress) return ''
  if (isLevelComplete(progress)) return ' · Level complete'
  const current = progress.current_lesson_number
  if (current == null) return ''
  const total = progress.total_lessons
  if (total != null && current > total) {
    const done = progress.lessons_completed != null ? ` · ${progress.lessons_completed} of ${total} done` : ''
    return ` · Lesson ${current}${done}`
  }
  return ` · Lesson ${current}${total ? ` of ${total}` : ''}`
}
