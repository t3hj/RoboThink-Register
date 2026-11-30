import { describe, expect, it } from 'vitest'
import { isLevelComplete, progressPercent } from '../src/lib/studentProgress'

describe('isLevelComplete', () => {
  it('is true when the view marks the level complete', () => {
    expect(isLevelComplete({ current_lesson_number: null, total_lessons: 89, current_kind: 'complete' })).toBe(true)
  })

  it('is true when the lesson number has run past the level total', () => {
    expect(isLevelComplete({ current_lesson_number: 90, total_lessons: 89, current_kind: 'normal' })).toBe(true)
  })

  it('is false on the last lesson of the level', () => {
    expect(isLevelComplete({ current_lesson_number: 89, total_lessons: 89, current_kind: 'normal' })).toBe(false)
  })

  it('is false mid-level', () => {
    expect(isLevelComplete({ current_lesson_number: 45, total_lessons: 89, current_kind: 'normal' })).toBe(false)
  })

  it('is false without progress', () => {
    expect(isLevelComplete(null)).toBe(false)
    expect(isLevelComplete(undefined)).toBe(false)
  })
})

describe('progressPercent', () => {
  it('caps at 100 when the lesson number is past the level total', () => {
    expect(progressPercent(90, 89)).toBe(100)
  })

  it('rounds normally mid-level', () => {
    expect(progressPercent(45, 89)).toBe(51)
  })

  it('is null without a lesson number or a total', () => {
    expect(progressPercent(null, 89)).toBe(null)
    expect(progressPercent(45, null)).toBe(null)
    expect(progressPercent(45, 0)).toBe(null)
  })
})
