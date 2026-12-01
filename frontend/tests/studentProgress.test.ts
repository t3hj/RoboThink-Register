import { describe, expect, it } from 'vitest'
import { isLevelComplete, progressPercent, studentProgressText } from '../src/lib/studentProgress'

const complete = { current_lesson_number: null, total_lessons: 89, current_kind: 'complete' as const, lessons_completed: 89 }
const outOfOrder = { current_lesson_number: 90, total_lessons: 89, current_kind: 'normal' as const, lessons_completed: 47 }
const midLevel = { current_lesson_number: 45, total_lessons: 89, current_kind: 'normal' as const, lessons_completed: 45 }
const lastLesson = { current_lesson_number: 89, total_lessons: 89, current_kind: 'normal' as const, lessons_completed: 88 }

describe('isLevelComplete', () => {
  it('is true only when the view marks the level complete', () => {
    expect(isLevelComplete(complete)).toBe(true)
  })

  it('is false when the lesson number runs past the total for an out-of-order student', () => {
    expect(isLevelComplete(outOfOrder)).toBe(false)
  })

  it('is false on the last lesson of the level', () => {
    expect(isLevelComplete(lastLesson)).toBe(false)
  })

  it('is false without progress', () => {
    expect(isLevelComplete(null)).toBe(false)
    expect(isLevelComplete(undefined)).toBe(false)
  })
})

describe('progressPercent', () => {
  it('uses lessons actually completed', () => {
    expect(progressPercent(outOfOrder)).toBe(53)
    expect(progressPercent(midLevel)).toBe(51)
  })

  it('caps at 100', () => {
    expect(progressPercent({ ...outOfOrder, lessons_completed: 89 })).toBe(100)
    expect(progressPercent({ ...outOfOrder, lessons_completed: null })).toBe(100)
  })

  it('falls back to the lesson number when no completion count is available', () => {
    expect(progressPercent({ ...midLevel, lessons_completed: null })).toBe(51)
  })

  it('is null without a total or any progress', () => {
    expect(progressPercent(null)).toBe(null)
    expect(progressPercent({ ...midLevel, total_lessons: null })).toBe(null)
    expect(progressPercent({ ...midLevel, current_lesson_number: null, lessons_completed: null })).toBe(null)
  })
})

describe('studentProgressText', () => {
  it('says Level complete only when the view marks it complete', () => {
    expect(studentProgressText(complete)).toBe(' · Level complete')
  })

  it('shows the lesson and total normally', () => {
    expect(studentProgressText(midLevel)).toBe(' · Lesson 45 of 89')
  })

  it('shows actual completion when the number runs past the level total', () => {
    expect(studentProgressText(outOfOrder)).toBe(' · Lesson 90 · 47 of 89 done')
  })

  it('shows just the lesson number past the end when no completion count is available', () => {
    expect(studentProgressText({ ...outOfOrder, lessons_completed: null })).toBe(' · Lesson 90')
  })

  it('is empty without a current lesson or progress', () => {
    expect(studentProgressText({ ...midLevel, current_lesson_number: null })).toBe('')
    expect(studentProgressText(null)).toBe('')
  })
})
