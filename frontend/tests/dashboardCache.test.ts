import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  clearDashboardCache,
  clearInflightDashboardData,
  getDashboardData,
  getInflightDashboardData,
  invalidateDashboardCache,
  setDashboardData,
  setInflightDashboardData,
  type DashboardData,
} from '../src/lib/dashboardCache'

const payload: DashboardData = {
  expected: [],
  attendance: [],
  sessionsToday: [],
  recentLessons: [],
  totals: { total: 0, active: 0 },
  needsAction: [],
  feedbackOutstanding: 0,
  unmarked: [],
  pendingRequests: 0,
  needsLesson: 0,
  missingOutcomesFullHistory: false,
}

beforeEach(() => {
  clearDashboardCache()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  clearDashboardCache()
})

it('returns null for a scope with no saved payload', () => {
  expect(getDashboardData('2026-10-29')).toBeNull()
})

it('serves a saved payload for the same scope only', () => {
  setDashboardData('scope-a', payload)
  expect(getDashboardData('scope-a')).toEqual(payload)
  expect(getDashboardData('scope-b')).toBeNull()
})

it('drops a payload older than the 60 second TTL', () => {
  setDashboardData('scope-a', payload)
  vi.advanceTimersByTime(59_000)
  expect(getDashboardData('scope-a')).not.toBeNull()
  vi.advanceTimersByTime(2_000)
  expect(getDashboardData('scope-a')).toBeNull()
})

it('invalidates every cached payload', () => {
  setDashboardData('scope-a', payload)
  setDashboardData('scope-b', payload)
  invalidateDashboardCache()
  expect(getDashboardData('scope-a')).toBeNull()
  expect(getDashboardData('scope-b')).toBeNull()
})

it('tracks an in-flight load for the same scope until it is cleared', async () => {
  const promise = Promise.resolve(payload)
  setInflightDashboardData('scope-a', promise)
  expect(getInflightDashboardData('scope-a')).toBe(promise)
  clearInflightDashboardData('scope-a')
  expect(getInflightDashboardData('scope-a')).toBeNull()
  await promise
})
