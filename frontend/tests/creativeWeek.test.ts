import { describe, expect, it } from 'vitest'
import {
  canFinaliseWinners,
  computeDailyWinners,
  creativeWeekSetupReminder,
  firstMondayOfMonth,
  myVotes,
  nextCreativeWeekWindow,
  programmeToWinnerGroup,
  tallyVotes,
  visibleTally,
  weekForDate,
} from '../src/lib/creativeWeek'

const week = { id: 'w1', start_date: '2026-11-30', end_date: '2026-12-06', theme: 'Big Bad Beast', created_by: null, created_at: '2026-11-20' }

describe('firstMondayOfMonth', () => {
  it('finds the first Monday of December 2026', () => {
    expect(firstMondayOfMonth(2026, 11)).toBe('2026-12-07')
  })

  it('finds the first Monday of November 2026', () => {
    expect(firstMondayOfMonth(2026, 10)).toBe('2026-11-02')
  })

  it('finds the first Monday of January 2027', () => {
    expect(firstMondayOfMonth(2027, 0)).toBe('2027-01-04')
  })
})

describe('nextCreativeWeekWindow', () => {
  it('uses this month while its first-Monday week is still ahead', () => {
    expect(nextCreativeWeekWindow('2026-12-01')).toEqual({ monday: '2026-12-07', sunday: '2026-12-13' })
  })

  it('moves to next month once this month’s week has passed', () => {
    expect(nextCreativeWeekWindow('2026-11-30')).toEqual({ monday: '2026-12-07', sunday: '2026-12-13' })
    expect(nextCreativeWeekWindow('2026-12-14')).toEqual({ monday: '2027-01-04', sunday: '2027-01-10' })
  })
})

describe('weekForDate', () => {
  it('finds the week covering a date inside it', () => {
    expect(weekForDate([week], '2026-12-03')).toEqual(week)
    expect(weekForDate([week], '2026-11-30')).toEqual(week)
    expect(weekForDate([week], '2026-12-06')).toEqual(week)
  })

  it('returns null outside the week', () => {
    expect(weekForDate([week], '2026-11-29')).toBeNull()
    expect(weekForDate([week], '2026-12-07')).toBeNull()
    expect(weekForDate([], '2026-12-03')).toBeNull()
  })
})

describe('creativeWeekSetupReminder', () => {
  it('reminds from a week before the first Monday when nothing is set up', () => {
    expect(creativeWeekSetupReminder([], '2026-11-30')).toEqual({ monday: '2026-12-07', sunday: '2026-12-13', started: false })
  })

  it('stays silent more than a week out', () => {
    expect(creativeWeekSetupReminder([], '2026-11-29')).toBeNull()
  })

  it('stays silent when a week already covers the window', () => {
    expect(creativeWeekSetupReminder([{ start_date: '2026-12-07', end_date: '2026-12-13' }], '2026-11-30')).toBeNull()
  })

  it('flags the week as started once its Monday arrives without setup', () => {
    expect(creativeWeekSetupReminder([], '2026-12-07')).toEqual({ monday: '2026-12-07', sunday: '2026-12-13', started: true })
    expect(creativeWeekSetupReminder([], '2026-12-13')).toEqual({ monday: '2026-12-07', sunday: '2026-12-13', started: true })
  })
})

describe('programmeToWinnerGroup', () => {
  it('maps the four poster levels', () => {
    expect(programmeToWinnerGroup('Junior Engineer')).toBe('jr')
    expect(programmeToWinnerGroup('Engineer')).toBe('eng')
    expect(programmeToWinnerGroup('Advanced Engineer')).toBe('adv')
    expect(programmeToWinnerGroup('Coding')).toBe('coding')
  })

  it('votes Expert and Master Engineer with Advanced', () => {
    expect(programmeToWinnerGroup('Expert Engineer')).toBe('adv')
    expect(programmeToWinnerGroup('Master Engineer')).toBe('adv')
  })

  it('returns null for anything else', () => {
    expect(programmeToWinnerGroup('Something Else')).toBeNull()
    expect(programmeToWinnerGroup('')).toBeNull()
  })
})

describe('tallyVotes, resolveLevel and computeDailyWinners', () => {
  const vote = (
    level: 'jr' | 'eng' | 'adv' | 'coding',
    studentId: string,
    created_at: string,
    extra: { round?: 1 | 2; voter_id?: string | null } = {},
  ) => ({ level, student_id: studentId, created_at, ...extra })

  it('majority wins a level', () => {
    const votes = [vote('jr', 'a', '2026-12-01T10:00:00Z'), vote('jr', 'a', '2026-12-01T11:00:00Z'), vote('jr', 'b', '2026-12-01T12:00:00Z')]
    expect(tallyVotes(votes).jr).toEqual([
      { studentId: 'a', count: 2, firstVotedAt: '2026-12-01T10:00:00Z' },
      { studentId: 'b', count: 1, firstVotedAt: '2026-12-01T12:00:00Z' },
    ])
    expect(computeDailyWinners(votes).winners.find((w) => w.level === 'jr')).toEqual({ level: 'jr', studentId: 'a', votes: 2, decidedBy: 'vote' })
  })

  it('counts only the round asked for', () => {
    const votes = [vote('jr', 'a', '2026-12-01T10:00:00Z'), vote('jr', 'a', '2026-12-01T11:00:00Z', { round: 2 })]
    expect(tallyVotes(votes, 1).jr).toEqual([{ studentId: 'a', count: 1, firstVotedAt: '2026-12-01T10:00:00Z' }])
    expect(tallyVotes(votes, 2).jr).toEqual([{ studentId: 'a', count: 1, firstVotedAt: '2026-12-01T11:00:00Z' }])
  })

  it('a tie holds the level back for a revote', () => {
    const votes = [vote('eng', 'b', '2026-12-01T10:00:00Z'), vote('eng', 'a', '2026-12-01T09:00:00Z')]
    const result = computeDailyWinners(votes)
    expect(result.winners).toEqual([])
    expect(result.needsRevote).toEqual([{ level: 'eng', candidates: ['a', 'b'] }])
    expect(result.needsAdmin).toEqual([])
    expect(canFinaliseWinners(result)).toBe(false)
  })

  it('a revote amongst the tied candidates decides the level', () => {
    const votes = [
      vote('jr', 'x', '2026-12-01T09:00:00Z'),
      vote('jr', 'x', '2026-12-01T09:05:00Z'),
      vote('adv', 'y', '2026-12-01T09:00:00Z'),
      vote('eng', 'b', '2026-12-01T10:00:00Z'),
      vote('eng', 'a', '2026-12-01T09:00:00Z'),
      vote('eng', 'b', '2026-12-01T13:00:00Z', { round: 2 }),
      vote('eng', 'a', '2026-12-01T14:00:00Z', { round: 2 }),
      vote('eng', 'b', '2026-12-01T15:00:00Z', { round: 2 }),
    ]
    const result = computeDailyWinners(votes)
    expect(result.winners).toEqual([
      { level: 'jr', studentId: 'x', votes: 2, decidedBy: 'vote' },
      { level: 'eng', studentId: 'b', votes: 2, decidedBy: 'revote' },
      { level: 'adv', studentId: 'y', votes: 1, decidedBy: 'vote' },
    ])
    expect(result.needsRevote).toEqual([])
    expect(canFinaliseWinners(result)).toBe(true)
  })

  it('a revote for a student who was not tied is ignored', () => {
    const votes = [
      vote('eng', 'b', '2026-12-01T10:00:00Z'),
      vote('eng', 'a', '2026-12-01T09:00:00Z'),
      vote('eng', 'c', '2026-12-01T13:00:00Z', { round: 2 }),
      vote('eng', 'c', '2026-12-01T14:00:00Z', { round: 2 }),
    ]
    const result = computeDailyWinners(votes)
    expect(result.needsRevote).toEqual([{ level: 'eng', candidates: ['a', 'b'] }])
  })

  it('a revote tie waits for the admin, whose pick decides it', () => {
    const votes = [
      vote('jr', 'a', '2026-12-01T09:00:00Z'),
      vote('jr', 'b', '2026-12-01T10:00:00Z'),
      vote('jr', 'a', '2026-12-01T13:00:00Z', { round: 2 }),
      vote('jr', 'b', '2026-12-01T14:00:00Z', { round: 2 }),
    ]
    const tied = computeDailyWinners(votes)
    expect(tied.needsAdmin).toEqual([{ level: 'jr', candidates: ['a', 'b'] }])
    expect(tied.winners).toEqual([])
    const decided = computeDailyWinners(votes, { adminDecisions: { jr: 'b' } })
    expect(decided.winners).toEqual([{ level: 'jr', studentId: 'b', votes: 1, decidedBy: 'admin' }])
    expect(canFinaliseWinners(decided)).toBe(true)
  })

  it('an admin pick outside the tied candidates does not decide the level', () => {
    const votes = [
      vote('jr', 'a', '2026-12-01T09:00:00Z'),
      vote('jr', 'b', '2026-12-01T10:00:00Z'),
      vote('jr', 'a', '2026-12-01T13:00:00Z', { round: 2 }),
      vote('jr', 'b', '2026-12-01T14:00:00Z', { round: 2 }),
    ]
    const result = computeDailyWinners(votes, { adminDecisions: { jr: 'c' } })
    expect(result.needsAdmin).toEqual([{ level: 'jr', candidates: ['a', 'b'] }])
    expect(result.winners).toEqual([])
  })

  it('fills to three winners from runners-up when a level is absent', () => {
    const votes = [
      vote('jr', 'a', '2026-12-01T09:00:00Z'),
      vote('jr', 'a', '2026-12-01T10:00:00Z'),
      vote('jr', 'c', '2026-12-01T11:00:00Z'),
      vote('eng', 'b', '2026-12-01T09:30:00Z'),
    ]
    expect(computeDailyWinners(votes).winners).toEqual([
      { level: 'jr', studentId: 'a', votes: 2, decidedBy: 'vote' },
      { level: 'eng', studentId: 'b', votes: 1, decidedBy: 'vote' },
      { level: 'jr', studentId: 'c', votes: 1, decidedBy: 'vote' },
    ])
  })

  it('gives no Coding winner when nobody votes for Coding', () => {
    const votes = [vote('jr', 'a', '2026-12-01T09:00:00Z'), vote('eng', 'b', '2026-12-01T09:00:00Z'), vote('adv', 'c', '2026-12-01T09:00:00Z')]
    const result = computeDailyWinners(votes)
    expect(result.winners.map((w) => w.level).sort()).toEqual(['adv', 'eng', 'jr'])
    expect(result.needsRevote).toEqual([])
  })

  it('returns one winner per level when all four levels are voted for', () => {
    const votes = [
      vote('jr', 'a', '2026-12-01T09:00:00Z'),
      vote('eng', 'b', '2026-12-01T09:00:00Z'),
      vote('adv', 'c', '2026-12-01T09:00:00Z'),
      vote('coding', 'd', '2026-12-01T09:00:00Z'),
    ]
    expect(computeDailyWinners(votes).winners).toHaveLength(4)
  })

  it('returns no winners without votes', () => {
    expect(computeDailyWinners([])).toEqual({ winners: [], needsRevote: [], needsAdmin: [] })
  })
})

describe('vote visibility', () => {
  const vote = (level: 'jr' | 'eng' | 'adv' | 'coding', studentId: string, created_at: string, voter_id: string) => ({ level, student_id: studentId, created_at, voter_id })

  it('shows no tally while voting is open, and the full tally once finalised', () => {
    const votes = [vote('jr', 'a', '2026-12-01T09:00:00Z', 'instructor-1'), vote('jr', 'a', '2026-12-01T10:00:00Z', 'instructor-2')]
    expect(visibleTally(votes, false)).toEqual({ jr: [], eng: [], adv: [], coding: [] })
    expect(visibleTally(votes, true).jr).toEqual([{ studentId: 'a', count: 2, firstVotedAt: '2026-12-01T09:00:00Z' }])
  })

  it('an instructor sees only their own votes while voting is open', () => {
    const votes = [
      vote('jr', 'a', '2026-12-01T09:00:00Z', 'instructor-1'),
      vote('eng', 'b', '2026-12-01T09:30:00Z', 'instructor-2'),
      vote('adv', 'c', '2026-12-01T10:00:00Z', 'instructor-1'),
    ]
    expect(myVotes(votes, 'instructor-1')).toEqual([votes[0], votes[2]])
    expect(myVotes(votes, 'instructor-2')).toEqual([votes[1]])
  })
})
