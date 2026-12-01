// Helpers for Creative Week: a themed week (Monday to Sunday) at the start
// of each month, set up in advance by an admin, RoboThink only. During the
// week instructors mark sessions as Creative Week instead of a normal
// lesson; the next-lesson pointer does not move unless the instructor also
// records a lesson the build completed. Winners are decided by instructor
// vote, majority wins, per centre per day.

import { addDays, parseISODate } from './dates'
import type { CreativeWeek, CreativeWeekLevel, CreativeWeekVote, CreativeWeekWinnerDecision } from '../types'

/** Winner-selection rules, settled 1 Dec 2026. Keep them here, in this one
 *  place — the voting page reads them instead of re-deciding them.
 *
 *  TIEBREAK ('revote-then-admin'): a level whose first-round votes tie goes
 *  to a revote amongst ONLY the tied candidates, same voters, most votes
 *  wins. If the revote also ties, the admin decides that level.
 *
 *  VISIBILITY (blind until finalised): while a day's winners are not
 *  finalised, instructors see neither who voted for whom nor the running
 *  tally — they only cast their own vote per level. The tally and the
 *  winners are shown once the day is finalised. */
export const CREATIVE_WEEK_TIEBREAK = 'revote-then-admin' as const
export const CREATIVE_WEEK_VOTES_BLIND_UNTIL_FINALISED = true

export const CREATIVE_WEEK_LEVELS: { value: CreativeWeekLevel; label: string; short: string }[] = [
  { value: 'jr', label: 'Junior Engineers', short: 'Jr' },
  { value: 'eng', label: 'Engineers', short: 'Eng' },
  { value: 'adv', label: 'Advanced Engineers', short: 'Adv' },
  { value: 'coding', label: 'Coding', short: 'Coding' },
]

export const CREATIVE_WEEK_LEVEL_LABELS: Record<CreativeWeekLevel, string> = {
  jr: 'Junior Engineers',
  eng: 'Engineers',
  adv: 'Advanced Engineers',
  coding: 'Coding',
}

/** Map a level's programme (from parseLevelName) to a winner group. Expert
 *  and Master Engineer sit in the advanced track, so they vote with Adv. */
export function programmeToWinnerGroup(programme: string): CreativeWeekLevel | null {
  switch (programme) {
    case 'Junior Engineer': return 'jr'
    case 'Engineer': return 'eng'
    case 'Advanced Engineer': return 'adv'
    case 'Expert Engineer': return 'adv'
    case 'Master Engineer': return 'adv'
    case 'Coding': return 'coding'
    default: return null
  }
}

/** The Creative Week covering a date, if one is defined. */
export function weekForDate(weeks: Pick<CreativeWeek, 'start_date' | 'end_date'>[], date: string): CreativeWeek | null {
  return (weeks.find((week) => week.start_date <= date && week.end_date >= date) as CreativeWeek | undefined) ?? null
}

/** ISO date of the first Monday of a month (month is 0-based, like Date). */
export function firstMondayOfMonth(year: number, month: number): string {
  const first = new Date(Date.UTC(year, month, 1))
  const offset = (8 - first.getUTCDay()) % 7
  first.setUTCDate(1 + offset)
  return first.toISOString().slice(0, 10)
}

/** The Monday-to-Sunday week of the next first Monday of a month: this
 *  month's, unless its Sunday has already passed — then next month's. */
export function nextCreativeWeekWindow(today: string): { monday: string; sunday: string } {
  const [year, month] = today.split('-').map(Number)
  let monday = firstMondayOfMonth(year, month - 1)
  let sunday = addDays(monday, 6)
  if (today > sunday) {
    const next = month === 12 ? { year: year + 1, month: 0 } : { year, month }
    monday = firstMondayOfMonth(next.year, next.month)
    sunday = addDays(monday, 6)
  }
  return { monday, sunday }
}

export interface CreativeWeekSetupReminder {
  monday: string
  sunday: string
  /** True once the week has started without being set up. */
  started: boolean
}

/** A reminder to set up the coming Creative Week, shown from a week before
 *  its first Monday until its Sunday — but only when no week is defined
 *  that covers it. Returns null when a week is already set up, or when the
 *  week is more than seven days away. */
export function creativeWeekSetupReminder(
  weeks: Pick<CreativeWeek, 'start_date' | 'end_date'>[],
  today: string,
): CreativeWeekSetupReminder | null {
  const { monday, sunday } = nextCreativeWeekWindow(today)
  const covered = weeks.some((week) => week.start_date <= sunday && week.end_date >= monday)
  if (covered) return null
  if (today < addDays(monday, -7)) return null
  return { monday, sunday, started: today >= monday }
}

/** A vote as the helpers need it: round defaults to 1 when omitted. */
export type CreativeWeekVoteInput = Pick<CreativeWeekVote, 'level' | 'student_id' | 'created_at'> & {
  round?: 1 | 2
  voter_id?: string | null
}

export interface VoteTallyEntry {
  studentId: string
  count: number
  firstVotedAt: string
}

/** An empty tally: every level present, no votes. What instructors see
 *  while voting is open — see visibleTally. */
export function emptyTally(): Record<CreativeWeekLevel, VoteTallyEntry[]> {
  return { jr: [], eng: [], adv: [], coding: [] }
}

/** Vote counts per level for one round, best first. Equal counts are
 *  ordered by earliest nomination only so the order is stable — that order
 *  is NOT a tiebreak: a tie is reported, not settled (see tiedCandidates
 *  and resolveLevel). */
export function tallyVotes(votes: CreativeWeekVoteInput[], round: 1 | 2 = 1): Record<CreativeWeekLevel, VoteTallyEntry[]> {
  const tally = emptyTally()
  const byLevel = new Map<string, Map<string, VoteTallyEntry>>()
  for (const vote of votes) {
    if ((vote.round ?? 1) !== round) continue
    const levelMap = byLevel.get(vote.level) ?? new Map<string, VoteTallyEntry>()
    const entry = levelMap.get(vote.student_id) ?? { studentId: vote.student_id, count: 0, firstVotedAt: vote.created_at }
    entry.count += 1
    if (vote.created_at < entry.firstVotedAt) entry.firstVotedAt = vote.created_at
    levelMap.set(vote.student_id, entry)
    byLevel.set(vote.level, levelMap)
  }
  for (const level of Object.keys(tally) as CreativeWeekLevel[]) {
    tally[level] = [...(byLevel.get(level)?.values() ?? [])].sort(
      (a, b) => b.count - a.count || a.firstVotedAt.localeCompare(b.firstVotedAt),
    )
  }
  return tally
}

/** The students sharing the top vote count in a level's tally — empty
 *  unless two or more are tied for first. */
export function tiedCandidates(tally: VoteTallyEntry[]): string[] {
  if (tally.length < 2) return []
  const top = tally[0].count
  const tied = tally.filter((entry) => entry.count === top)
  return tied.length > 1 ? tied.map((entry) => entry.studentId) : []
}

export type LevelOutcome =
  | { status: 'no-votes'; level: CreativeWeekLevel }
  | { status: 'winner'; level: CreativeWeekLevel; studentId: string; votes: number; decidedBy: CreativeWeekWinnerDecision }
  | { status: 'tie-needs-revote'; level: CreativeWeekLevel; candidates: string[] }
  | { status: 'tie-needs-admin'; level: CreativeWeekLevel; candidates: string[] }

/** Resolve one level. First-round majority wins; a tie goes to a revote
 *  amongst only the tied candidates (a revote for anyone else is ignored);
 *  a revote tie is decided by the admin, whose pick must be one of the
 *  tied candidates. */
export function resolveLevel(
  level: CreativeWeekLevel,
  round1Votes: CreativeWeekVoteInput[],
  round2Votes: CreativeWeekVoteInput[],
  adminDecision?: string | null,
): LevelOutcome {
  const first = tallyVotes(round1Votes, 1)[level]
  if (first.length === 0) return { status: 'no-votes', level }
  const tiedFirst = tiedCandidates(first)
  if (tiedFirst.length === 0) {
    return { status: 'winner', level, studentId: first[0].studentId, votes: first[0].count, decidedBy: 'vote' }
  }
  const second = tallyVotes(round2Votes.filter((vote) => tiedFirst.includes(vote.student_id)), 2)[level]
  if (second.length === 0) return { status: 'tie-needs-revote', level, candidates: tiedFirst }
  const tiedSecond = tiedCandidates(second)
  if (tiedSecond.length === 0) {
    return { status: 'winner', level, studentId: second[0].studentId, votes: second[0].count, decidedBy: 'revote' }
  }
  if (adminDecision && tiedSecond.includes(adminDecision)) {
    const adminVotes = second.find((entry) => entry.studentId === adminDecision)?.count ?? 0
    return { status: 'winner', level, studentId: adminDecision, votes: adminVotes, decidedBy: 'admin' }
  }
  return { status: 'tie-needs-admin', level, candidates: tiedSecond }
}

export interface DailyWinner {
  level: CreativeWeekLevel
  studentId: string
  votes: number
  decidedBy: CreativeWeekWinnerDecision
}

export interface DailyWinnersResult {
  winners: DailyWinner[]
  /** Levels tied after the first round, waiting for a revote. */
  needsRevote: { level: CreativeWeekLevel; candidates: string[] }[]
  /** Levels still tied after the revote, waiting for the admin to decide. */
  needsAdmin: { level: CreativeWeekLevel; candidates: string[] }[]
}

/** The day's winners from the votes: one per level with a decided winner,
 *  ties held back for a revote (then the admin). At least three winners a
 *  day — when the decided winners plus the still-pending levels would leave
 *  fewer than three, the remaining slots go to the next most-voted students
 *  from decided levels. A level with no votes gets no winner (so Coding
 *  only wins on days Coding students are voted for). */
export function computeDailyWinners(
  votes: CreativeWeekVoteInput[],
  options?: { adminDecisions?: Partial<Record<CreativeWeekLevel, string>> },
): DailyWinnersResult {
  const round1 = votes.filter((vote) => (vote.round ?? 1) === 1)
  const round2 = votes.filter((vote) => (vote.round ?? 1) === 2)
  const winners: DailyWinner[] = []
  const needsRevote: DailyWinnersResult['needsRevote'] = []
  const needsAdmin: DailyWinnersResult['needsAdmin'] = []
  const decided: Partial<Record<CreativeWeekLevel, { tally: VoteTallyEntry[]; decidedBy: CreativeWeekWinnerDecision }>> = {}
  for (const level of Object.keys(emptyTally()) as CreativeWeekLevel[]) {
    const outcome = resolveLevel(level, round1, round2, options?.adminDecisions?.[level] ?? null)
    if (outcome.status === 'winner') {
      winners.push({ level, studentId: outcome.studentId, votes: outcome.votes, decidedBy: outcome.decidedBy })
      decided[level] = {
        tally: outcome.decidedBy === 'vote' ? tallyVotes(round1, 1)[level] : tallyVotes(round2, 2)[level],
        decidedBy: outcome.decidedBy,
      }
    } else if (outcome.status === 'tie-needs-revote') {
      needsRevote.push({ level, candidates: outcome.candidates })
    } else if (outcome.status === 'tie-needs-admin') {
      needsAdmin.push({ level, candidates: outcome.candidates })
    }
  }
  const pendingCount = needsRevote.length + needsAdmin.length
  if (winners.length + pendingCount < 3) {
    const taken = new Set(winners.map((winner) => winner.studentId))
    const runnersUp = (Object.keys(decided) as CreativeWeekLevel[])
      .flatMap((level) => {
        const entry = decided[level]
        if (!entry) return []
        return entry.tally.slice(1).map((tallyEntry) => ({ level, decidedBy: entry.decidedBy, ...tallyEntry }))
      })
      .filter((entry) => !taken.has(entry.studentId))
      .sort((a, b) => b.count - a.count || a.firstVotedAt.localeCompare(b.firstVotedAt))
    for (const runner of runnersUp) {
      if (winners.length + pendingCount >= 3) break
      winners.push({ level: runner.level, studentId: runner.studentId, votes: runner.count, decidedBy: runner.decidedBy })
      taken.add(runner.studentId)
    }
  }
  return { winners, needsRevote, needsAdmin }
}

/** A day's winners can be finalised once no level is waiting on a revote
 *  or an admin decision. */
export function canFinaliseWinners(result: DailyWinnersResult): boolean {
  return result.needsRevote.length === 0 && result.needsAdmin.length === 0
}

/** The tally instructors may see: nothing at all while the day's winners
 *  are not finalised — no counts, no names — and the full tally once they
 *  are. The voting page must read the tally through here, never directly,
 *  so a vote can never leak into another instructor's view. */
export function visibleTally(votes: CreativeWeekVoteInput[], finalised: boolean, round: 1 | 2 = 1): Record<CreativeWeekLevel, VoteTallyEntry[]> {
  if (!CREATIVE_WEEK_VOTES_BLIND_UNTIL_FINALISED) return tallyVotes(votes, round)
  return finalised ? tallyVotes(votes, round) : emptyTally()
}

/** An instructor's own votes — the only votes they can see while voting
 *  is open. */
export function myVotes(votes: CreativeWeekVoteInput[], voterId: string): CreativeWeekVoteInput[] {
  return votes.filter((vote) => vote.voter_id === voterId)
}

/** ISO date of the Monday of the week containing a date. */
export function mondayOfWeek(date: string): string {
  const d = parseISODate(date)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}
