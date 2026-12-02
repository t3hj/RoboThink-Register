// Creative Week: set up the themed week, vote for the day's winners, and
// write per-student notes. RoboThink only — Creative IQ has no Creative
// Week. Winners are decided per centre per day, by instructor vote:
// majority wins, a tie goes to a revote amongst only the tied candidates,
// and if the revote also ties the admin decides. Votes stay anonymous
// until the day's winners are finalised (see lib/creativeWeek).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { useCentres } from '../lib/centres'
import { useBrand } from '../lib/brand'
import { useToast } from '../components/Toast'
import { PageHeader, LoadingPanel, ErrorPanel, EmptyState, BusyButton, StatCard } from '../components/ui'
import { addDays, dayName, formatDisplayDate, formatShortDate, todayISO } from '../lib/dates'
import { parseLevelName } from '../lib/curriculum'
import {
  CREATIVE_WEEK_LEVELS,
  canFinaliseWinners,
  computeDailyWinners,
  myVotes,
  nextCreativeWeekWindow,
  programmeToWinnerGroup,
  visibleTally,
  weekForDate,
  type CreativeWeekVoteInput,
} from '../lib/creativeWeek'
import {
  castCreativeWeekVote,
  createCreativeWeek,
  finaliseCreativeWeekWinners,
  loadCreativeWeekAttendance,
  loadCreativeWeekCentreStudents,
  loadCreativeWeekDayRoster,
  loadCreativeWeekNotes,
  loadCreativeWeekVotes,
  loadCreativeWeekWinners,
  loadCreativeWeeks,
  saveCreativeWeekNote,
  type DayRosterStudent,
} from '../lib/creativeWeekData'
import { creativeWeekSummary } from '../lib/creativeWeekSummary'
import type { Attendance, CreativeWeek, CreativeWeekLevel, CreativeWeekNote, CreativeWeekVote, CreativeWeekWinner, Student } from '../types'

const DECIDED_BY_LABEL: Record<string, string> = {
  vote: 'by vote',
  revote: 'by revote',
  admin: 'decided by admin',
}

export default function CreativeWeekPage() {
  const { profile, role } = useAuth()
  const { selectedCentreId, selectedCentre, isAllCentres, loading: centresLoading, error: centresError, refresh: refreshCentres } = useCentres()
  const { activeBrand } = useBrand()
  const { notify } = useToast()
  const today = todayISO()

  const [weeks, setWeeks] = useState<CreativeWeek[]>([])
  const [weeksLoading, setWeeksLoading] = useState(true)
  const [weeksError, setWeeksError] = useState<string | null>(null)
  const [selectedWeekId, setSelectedWeekId] = useState<string | null>(null)
  const [date, setDate] = useState(today)

  const [votes, setVotes] = useState<CreativeWeekVote[]>([])
  const [winners, setWinners] = useState<CreativeWeekWinner[]>([])
  const [roster, setRoster] = useState<DayRosterStudent[]>([])
  const [dayLoading, setDayLoading] = useState(false)
  const [dayError, setDayError] = useState<string | null>(null)
  const [adminDecisions, setAdminDecisions] = useState<Partial<Record<CreativeWeekLevel, string>>>({})
  const [votingBusy, setVotingBusy] = useState(false)
  const [finalising, setFinalising] = useState(false)

  const [centreStudents, setCentreStudents] = useState<Student[]>([])
  const [notes, setNotes] = useState<CreativeWeekNote[]>([])
  const [previousNotes, setPreviousNotes] = useState<CreativeWeekNote[]>([])
  const [noteStudentId, setNoteStudentId] = useState('')
  const [noteText, setNoteText] = useState('')
  const [noteBusy, setNoteBusy] = useState(false)

  const [weekWinners, setWeekWinners] = useState<CreativeWeekWinner[]>([])
  const [weekMarks, setWeekMarks] = useState<Pick<Attendance, 'student_id' | 'date' | 'status'>[]>([])
  const [summaryError, setSummaryError] = useState<string | null>(null)
  const [setupStart, setSetupStart] = useState(nextCreativeWeekWindow(today).monday)
  const [setupTheme, setSetupTheme] = useState('')
  const [setupError, setSetupError] = useState<string | null>(null)
  const [setupBusy, setSetupBusy] = useState(false)

  const loadWeeks = useCallback(async () => {
    setWeeksLoading(true)
    setWeeksError(null)
    const { weeks, error } = await loadCreativeWeeks()
    if (error) setWeeksError(error)
    else setWeeks(weeks)
    setWeeksLoading(false)
  }, [])

  useEffect(() => { void loadWeeks() }, [loadWeeks])

  // The week covering today, else the most recent week. Weeks load newest
  // first, so the fallback is the latest one.
  const selectedWeek = weeks.find((week) => week.id === selectedWeekId) ?? weekForDate(weeks, today) ?? weeks[0] ?? null
  const previousWeek = useMemo(() => {
    if (!selectedWeek) return null
    return weeks.filter((week) => week.end_date < selectedWeek.start_date).sort((a, b) => b.start_date.localeCompare(a.start_date))[0] ?? null
  }, [weeks, selectedWeek])

  // Keep the picked date inside the selected week.
  useEffect(() => {
    if (!selectedWeek) return
    if (date < selectedWeek.start_date || date > selectedWeek.end_date) {
      setDate(today >= selectedWeek.start_date && today <= selectedWeek.end_date ? today : selectedWeek.start_date)
    }
  }, [selectedWeek, date, today])

  const loadDay = useCallback(async () => {
    if (!selectedWeek || !selectedCentreId) return
    setDayLoading(true)
    setDayError(null)
    setAdminDecisions({})
    const [votesRes, winnersRes, rosterRes, weekWinnersRes] = await Promise.all([
      loadCreativeWeekVotes(selectedWeek.id, selectedCentreId, date),
      loadCreativeWeekWinners(selectedWeek.id, selectedCentreId, date),
      loadCreativeWeekDayRoster(selectedCentreId, date),
      loadCreativeWeekWinners(selectedWeek.id, selectedCentreId),
    ])
    const error = votesRes.error ?? winnersRes.error ?? rosterRes.error ?? weekWinnersRes.error
    if (error) {
      setDayError(error)
    } else {
      setVotes(votesRes.votes)
      setWinners(winnersRes.winners)
      setRoster(rosterRes.students)
      setWeekWinners(weekWinnersRes.winners)
    }
    setDayLoading(false)
  }, [selectedWeek, selectedCentreId, date])

  useEffect(() => { void loadDay() }, [loadDay])

  const loadNotesData = useCallback(async () => {
    if (!selectedWeek || !selectedCentreId) return
    const [notesRes, prevRes, studentsRes] = await Promise.all([
      loadCreativeWeekNotes(selectedWeek.id),
      previousWeek ? loadCreativeWeekNotes(previousWeek.id) : Promise.resolve({ notes: [], error: null }),
      loadCreativeWeekCentreStudents(selectedCentreId),
    ])
    if (!notesRes.error) setNotes(notesRes.notes)
    if (!prevRes.error) setPreviousNotes(prevRes.notes)
    if (!studentsRes.error) setCentreStudents(studentsRes.students)
  }, [selectedWeek, previousWeek, selectedCentreId])

  useEffect(() => { void loadNotesData() }, [loadNotesData])

  const loadSummary = useCallback(async () => {
    if (!selectedWeek || !selectedCentreId) return
    const { marks, error } = await loadCreativeWeekAttendance(
      selectedCentreId,
      selectedWeek.start_date,
      selectedWeek.end_date,
    )
    if (error) {
      setSummaryError(error)
      return
    }
    setSummaryError(null)
    setWeekMarks(marks)
  }, [selectedWeek, selectedCentreId])

  useEffect(() => { void loadSummary() }, [loadSummary])

  // Selecting a student for notes loads their note for this week.
  useEffect(() => {
    if (!noteStudentId) {
      setNoteText('')
      return
    }
    setNoteText(notes.find((note) => note.student_id === noteStudentId)?.note ?? '')
  }, [noteStudentId, notes])

  const result = useMemo(() => computeDailyWinners(votes, { adminDecisions }), [votes, adminDecisions])
  const finalised = winners.length > 0
  const tally = useMemo(() => visibleTally(votes, finalised), [votes, finalised])
  const nameOf = useMemo(() => {
    const map = new Map<string, string>()
    for (const entry of roster) map.set(entry.student.id, entry.student.full_name)
    for (const student of centreStudents) map.set(student.id, student.full_name)
    return (id: string) => map.get(id) ?? 'Unknown student'
  }, [roster, centreStudents])

  const rosterByLevel = useMemo(() => {
    const groups: Record<CreativeWeekLevel, DayRosterStudent[]> = { jr: [], eng: [], adv: [], coding: [] }
    const unmapped: DayRosterStudent[] = []
    for (const entry of roster) {
      const group = entry.levelName ? programmeToWinnerGroup(parseLevelName(entry.levelName).programme) : null
      if (group) groups[group].push(entry)
      else unmapped.push(entry)
    }
    return { groups, unmapped }
  }, [roster])

  const myVoteByLevel = useMemo(() => {
    const mine = profile ? myVotes(votes, profile.id) : []
    const byLevel = new Map<CreativeWeekLevel, CreativeWeekVoteInput>()
    for (const vote of mine) {
      const existing = byLevel.get(vote.level)
      if (!existing || (vote.round ?? 1) > (existing.round ?? 1) || vote.created_at > existing.created_at) byLevel.set(vote.level, vote)
    }
    return byLevel
  }, [votes, profile])

  const summary = useMemo(
    () =>
      selectedWeek
        ? creativeWeekSummary({
            week: selectedWeek,
            marks: weekMarks,
            centreStudents,
            notes,
            winners: weekWinners,
            today,
          })
        : null,
    [selectedWeek, weekMarks, centreStudents, notes, weekWinners, today],
  )

  const revoteFor = (level: CreativeWeekLevel) => result.needsRevote.find((entry) => entry.level === level) ?? null
  const adminFor = (level: CreativeWeekLevel) => result.needsAdmin.find((entry) => entry.level === level) ?? null
  const winnerFor = (level: CreativeWeekLevel) => result.winners.find((winner) => winner.level === level) ?? null

  async function castVote(level: CreativeWeekLevel, studentId: string, round: 1 | 2) {
    if (!profile || !selectedWeek || !selectedCentreId || votingBusy) return
    setVotingBusy(true)
    const { error } = await castCreativeWeekVote(selectedWeek.id, date, selectedCentreId, level, studentId, profile.id, round)
    setVotingBusy(false)
    if (error) {
      notify(error, 'error')
      return
    }
    await loadDay()
  }

  async function finalise() {
    if (!selectedWeek || !selectedCentreId || finalising) return
    if (!canFinaliseWinners(result) || result.winners.length === 0) return
    setFinalising(true)
    const { error } = await finaliseCreativeWeekWinners(
      selectedWeek.id,
      date,
      selectedCentreId,
      result.winners.map((winner) => ({ level: winner.level, studentId: winner.studentId, decidedBy: winner.decidedBy })),
    )
    setFinalising(false)
    if (error) {
      notify(error, 'error')
      return
    }
    notify(finalised ? 'Winners updated' : 'Winners finalised', 'success')
    await loadDay()
  }

  async function saveNote() {
    if (!profile || !selectedWeek || !noteStudentId || noteBusy) return
    setNoteBusy(true)
    const { error } = await saveCreativeWeekNote(selectedWeek.id, noteStudentId, noteText, profile.id)
    setNoteBusy(false)
    if (error) {
      notify(error, 'error')
      return
    }
    notify('Note saved', 'success')
    await loadNotesData()
  }

  async function createWeek() {
    if (!profile || setupBusy) return
    setSetupError(null)
    const start = setupStart
    const end = addDays(start, 6)
    if (!start || dayName(start) !== 'Monday') {
      setSetupError('The week must start on a Monday.')
      return
    }
    if (!setupTheme.trim()) {
      setSetupError('Give the week a theme, e.g. Animal.')
      return
    }
    if (weeks.some((week) => week.start_date <= end && week.end_date >= start)) {
      setSetupError('That week overlaps a week that is already set up.')
      return
    }
    setSetupBusy(true)
    const { week, error } = await createCreativeWeek(start, setupTheme, profile.id)
    setSetupBusy(false)
    if (error || !week) {
      setSetupError(error ?? 'Could not create the week.')
      return
    }
    setSetupTheme('')
    notify(`Creative Week set up: ${week.theme}`, 'success')
    await loadWeeks()
    setSelectedWeekId(week.id)
    setDate(week.start_date)
  }

  if (activeBrand !== 'robothink') {
    return (
      <div>
        <PageHeader title="Creative Week" subtitle="Themed weeks, winners and notes" accent="green" eyebrow="Themed week" />
        <EmptyState title="Creative Week is a RoboThink thing" hint="Switch to the RoboThink brand to set up a week, vote for winners and write notes." />
      </div>
    )
  }
  if (centresLoading || weeksLoading) return <LoadingPanel label="Loading Creative Week…" />
  if (centresError) return <ErrorPanel message={centresError} onRetry={() => void refreshCentres()} />
  if (weeksError) return <ErrorPanel message={weeksError} onRetry={() => void loadWeeks()} />
  if (!selectedCentreId && !isAllCentres) return <EmptyState title="No working centre available" hint="Please contact an administrator to check your centre assignment." />
  if (isAllCentres) {
    return (
      <div>
        <PageHeader title="Creative Week" subtitle="Themed weeks, winners and notes" accent="green" eyebrow="Themed week" />
        <EmptyState title="Choose a working centre first" hint="Winners are decided per centre, so pick one from the Working centre list in the sidebar." />
      </div>
    )
  }

  const weekWinnersByDate = new Map<string, CreativeWeekWinner[]>()
  for (const winner of weekWinners) {
    weekWinnersByDate.set(winner.date, [...(weekWinnersByDate.get(winner.date) ?? []), winner])
  }

  return (
    <div>
      <PageHeader
        title="Creative Week"
        subtitle={selectedWeek ? `${selectedWeek.theme} · ${formatDisplayDate(selectedWeek.start_date)} – ${formatDisplayDate(selectedWeek.end_date)} · ${selectedCentre?.name ?? 'Working centre'}` : 'Themed weeks, winners and notes'}
        accent="green"
        eyebrow="Themed week"
      />

      {weeks.length === 0 && role !== 'admin' && (
        <EmptyState title="No Creative Week set up yet" hint="Ask an admin to set up the next week and pick a theme." robot />
      )}

      {weeks.length > 0 && (
        <div className="flex flex-wrap items-end gap-2 mb-6">
          <label className="text-sm">
            <span className="block text-slate-600 mb-1">Week</span>
            <select
              className="p-2 border border-slate-200 rounded-lg text-sm bg-white max-w-full"
              value={selectedWeek?.id ?? ''}
              onChange={(event) => setSelectedWeekId(event.target.value)}
              aria-label="Choose a Creative Week"
            >
              {weeks.map((week) => (
                <option key={week.id} value={week.id}>{week.theme} · {formatShortDate(week.start_date)} – {formatShortDate(week.end_date)}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-slate-600 mb-1">Day</span>
            <input
              type="date"
              className="p-2 border border-slate-200 rounded-lg text-sm"
              value={date}
              min={selectedWeek?.start_date}
              max={selectedWeek?.end_date}
              onChange={(event) => event.target.value && setDate(event.target.value)}
              aria-label="Choose a day in the week"
            />
          </label>
          {date !== today && (
            <button className="btn-ghost text-sm" onClick={() => setDate(today)}>Today</button>
          )}
        </div>
      )}

      {role === 'admin' && (
        <section className="card p-4 mb-6" aria-labelledby="setup-heading">
          <h2 id="setup-heading" className="font-semibold mb-1">Set up a Creative Week</h2>
          <p className="text-sm text-slate-600 mb-3">
            Pick the Monday the week starts and a theme. The week runs Monday to Sunday. Instructors are reminded here
            on the dashboard from a week before the first Monday of the month when nothing is set up.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">
              <span className="block text-slate-600 mb-1">Starts Monday</span>
              <input
                type="date"
                className="p-2 border border-slate-200 rounded-lg text-sm"
                value={setupStart}
                onChange={(event) => setSetupStart(event.target.value)}
                aria-label="Week start date"
              />
            </label>
            <label className="text-sm flex-1 min-w-[12rem]">
              <span className="block text-slate-600 mb-1">Theme</span>
              <input
                type="text"
                className="w-full p-2 border border-slate-200 rounded-lg text-sm"
                value={setupTheme}
                onChange={(event) => setSetupTheme(event.target.value)}
                placeholder="e.g. Animal"
                aria-label="Week theme"
                maxLength={80}
              />
            </label>
            <BusyButton busy={setupBusy} onClick={() => void createWeek()} className="btn-primary text-sm">
              Set up week
            </BusyButton>
          </div>
          {setupError && <p className="text-sm text-rose-700 mt-2" role="alert">{setupError}</p>}
          {weeks.length > 0 && (
            <div className="mt-4">
              <h3 className="text-sm font-medium mb-2">Past and upcoming weeks</h3>
              <ul className="divide-y divide-slate-100 text-sm">
                {weeks.map((week) => (
                  <li key={week.id} className="py-1.5 flex items-center justify-between gap-3">
                    <span>
                      <span className="font-medium">{week.theme}</span>
                      <span className="text-slate-600"> · {formatShortDate(week.start_date)} – {formatShortDate(week.end_date)}</span>
                    </span>
                    {week.id === selectedWeek?.id && <span className="badge">Selected</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {selectedWeek && (
        <>
          <section className="card p-4 mb-6" aria-labelledby="voting-heading">
            <div className="flex items-center justify-between gap-3 mb-1">
              <h2 id="voting-heading" className="font-semibold">Winners — {formatDisplayDate(date)}</h2>
              {finalised ? <span className="badge">Finalised</span> : <span className="badge badge-assess">Voting open</span>}
            </div>
            <p className="text-sm text-slate-600 mb-4">
              One winner per level, voted by the instructors at this centre. Most votes wins.
              {finalised
                ? ' The winners below are final.'
                : ' Votes stay anonymous until the day’s winners are finalised — you can only see your own vote.'}
            </p>
            {dayLoading ? (
              <LoadingPanel label="Loading votes…" />
            ) : dayError ? (
              <ErrorPanel message={dayError} onRetry={() => void loadDay()} />
            ) : roster.length === 0 ? (
              <EmptyState title="Nobody marked present yet" hint="Mark the register for this date first — votes are cast for the students who were here." />
            ) : (
              <div className="grid md:grid-cols-2 gap-4">
                {CREATIVE_WEEK_LEVELS.map(({ value: level, label, short }) => {
                  const candidates = rosterByLevel.groups[level]
                  const revote = revoteFor(level)
                  const admin = adminFor(level)
                  const winner = winnerFor(level)
                  const myVote = myVoteByLevel.get(level)
                  return (
                    <div key={level} className="rounded-lg border border-slate-200 p-3">
                      <h3 className="font-medium mb-1">{label} <span className="text-slate-600 text-sm">({short})</span></h3>
                      {finalised && winner ? (
                        <p className="text-sm">
                          <span className="font-semibold">{nameOf(winner.studentId)}</span>
                          <span className="text-slate-600"> — winner {DECIDED_BY_LABEL[winner.decidedBy] ?? ''}{tally[level].find((entry) => entry.studentId === winner.studentId) ? ` · ${tally[level].find((entry) => entry.studentId === winner.studentId)?.count} vote${(tally[level].find((entry) => entry.studentId === winner.studentId)?.count ?? 0) === 1 ? '' : 's'}` : ''}</span>
                        </p>
                      ) : candidates.length === 0 ? (
                        <p className="text-sm text-slate-600">No {label} students were present today, so this level has no winner — another level’s runner-up fills the third slot.</p>
                      ) : revote ? (
                        <>
                          <p className="text-sm text-slate-600 mb-2">
                            Tie between {revote.candidates.map((id) => nameOf(id)).join(' and ')} — revote amongst the tied students.
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {revote.candidates.map((id) => (
                              <button
                                key={id}
                                className={`text-sm px-3 py-2 rounded-lg font-medium ${myVote?.round === 2 && myVote.student_id === id ? 'btn-primary' : 'btn-ghost'}`}
                                disabled={votingBusy}
                                onClick={() => void castVote(level, id, 2)}
                              >
                                {nameOf(id)}
                              </button>
                            ))}
                          </div>
                          {myVote?.round === 2 && <p className="text-xs text-slate-600 mt-2">Your revote: {nameOf(myVote.student_id)}</p>}
                          {myVote?.round === 1 && <p className="text-xs text-slate-600 mt-2">Your vote: {nameOf(myVote.student_id)} — now revote between the tied students.</p>}
                        </>
                      ) : admin ? (
                        <>
                          <p className="text-sm text-slate-600 mb-2">
                            The revote also tied between {admin.candidates.map((id) => nameOf(id)).join(' and ')}.
                          </p>
                          {role === 'admin' ? (
                            <div className="flex flex-wrap gap-1.5">
                              {admin.candidates.map((id) => (
                                <button
                                  key={id}
                                  className={`text-sm px-3 py-2 rounded-lg font-medium ${adminDecisions[level] === id ? 'btn-primary' : 'btn-ghost'}`}
                                  onClick={() => setAdminDecisions((prev) => ({ ...prev, [level]: id }))}
                                >
                                  {nameOf(id)}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <p className="text-sm text-slate-600">Waiting for the admin to decide.</p>
                          )}
                          {adminDecisions[level] && <p className="text-xs text-slate-600 mt-2">Admin pick: {nameOf(adminDecisions[level])}</p>}
                        </>
                      ) : (
                        <>
                          <div className="flex flex-wrap gap-1.5">
                            {candidates.map((entry) => (
                              <button
                                key={entry.student.id}
                                className={`text-sm px-3 py-2 rounded-lg font-medium ${myVote?.student_id === entry.student.id ? 'btn-primary' : 'btn-ghost'}`}
                                disabled={votingBusy}
                                onClick={() => void castVote(level, entry.student.id, 1)}
                              >
                                {entry.student.full_name}
                              </button>
                            ))}
                          </div>
                          {myVote && <p className="text-xs text-slate-600 mt-2">Your vote: {nameOf(myVote.student_id)}</p>}
                          {winner?.decidedBy === 'admin' && (
                            <p className="text-xs text-slate-600 mt-2">Admin pick: {nameOf(winner.studentId)} — finalise below to confirm the day’s winners.</p>
                          )}
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {rosterByLevel.unmapped.length > 0 && (
              <p className="text-xs text-slate-600 mt-3">
                {rosterByLevel.unmapped.map((entry) => entry.student.full_name).join(', ')} {rosterByLevel.unmapped.length === 1 ? 'is' : 'are'} not in a winner group yet (no level on record), so {rosterByLevel.unmapped.length === 1 ? 'they cannot' : 'they cannot'} be voted for.
              </p>
            )}
            {roster.length > 0 && !dayLoading && !dayError && (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <BusyButton
                  busy={finalising}
                  disabled={!canFinaliseWinners(result) || result.winners.length === 0}
                  onClick={() => void finalise()}
                  className="btn-primary text-sm"
                >
                  {finalised ? 'Update winners' : 'Finalise winners'}
                </BusyButton>
                {!canFinaliseWinners(result) && (
                  <span className="text-sm text-slate-600">
                    {result.needsRevote.length > 0 && `Waiting on a revote: ${result.needsRevote.map((entry) => entry.level).join(', ')}.`}
                    {result.needsAdmin.length > 0 && ` Waiting on the admin: ${result.needsAdmin.map((entry) => entry.level).join(', ')}.`}
                  </span>
                )}
                {canFinaliseWinners(result) && result.winners.length === 0 && (
                  <span className="text-sm text-slate-600">No votes cast yet today.</span>
                )}
              </div>
            )}
          </section>

          <section className="card p-4 mb-6" aria-labelledby="week-winners-heading">
            <h2 id="week-winners-heading" className="font-semibold mb-3">Winners this week</h2>
            {weekWinners.length === 0 ? (
              <p className="text-sm text-slate-600">No winners finalised yet this week.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-sm">
                {[...weekWinnersByDate.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([day, dayWinners]) => (
                  <li key={day} className="py-2">
                    <span className="font-medium">{formatDisplayDate(day)}</span>
                    <span className="text-slate-600"> — {dayWinners.map((winner) => `${nameOf(winner.student_id)} (${CREATIVE_WEEK_LEVELS.find((level) => level.value === winner.level)?.short ?? winner.level})`).join(', ')}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {selectedWeek && summary && (
            <section className="card p-4 mb-6" aria-labelledby="week-summary-heading">
              <h2 id="week-summary-heading" className="font-semibold mb-1">Creative Week in numbers</h2>
              <p className="text-sm text-slate-600 mb-3">
                How the week went at this centre — who took part, notes written, and winners finalised.
              </p>
              {summaryError ? (
                <p className="text-sm text-slate-600" role="alert">Could not load the week&apos;s attendance.</p>
              ) : (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
                    <StatCard label="Students who took part" value={summary.participantsTotal} />
                    <StatCard
                      label="Participation"
                      value={summary.participationRate == null ? '—' : `${summary.participationRate}%`}
                    />
                    <StatCard label="Notes written" value={summary.notesWritten} />
                    <StatCard
                      label="Winner days finalised"
                      value={summary.winnersByLevel.reduce((total, entry) => total + entry.daysFinalised, 0)}
                    />
                  </div>
                  <p className="text-xs text-slate-600 mb-4">
                    {summary.participantsTotal} of {summary.expected} active students at this centre took part in at
                    least one session this week.
                  </p>
                  <div className="grid md:grid-cols-2 gap-6">
                    <div>
                      <h3 className="font-medium mb-2">By day</h3>
                      <ul className="text-sm space-y-1">
                        {summary.perDay.map((day) => (
                          <li key={day.date} className="flex justify-between">
                            <span>{formatDisplayDate(day.date)}</span>
                            <span className="font-medium">
                              {day.participants} {day.participants === 1 ? 'student' : 'students'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h3 className="font-medium mb-2">Winners finalised by level</h3>
                      <ul className="text-sm space-y-1">
                        {summary.winnersByLevel.map((entry) => (
                          <li key={entry.level} className="flex justify-between">
                            <span>{entry.label}</span>
                            <span className="font-medium">
                              {entry.daysElapsed === 0
                                ? 'Week has not started'
                                : `${entry.daysFinalised} of ${entry.daysElapsed} days`}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </>
              )}
            </section>
          )}

          <section className="card p-4 mb-6" aria-labelledby="notes-heading">
            <h2 id="notes-heading" className="font-semibold mb-1">Notes</h2>
            <p className="text-sm text-slate-600 mb-3">
              One note per student for this week — for parent meetings, assessments, and building on the work at the
              next Creative Week. The note from the last week shows while you write, so the next build can follow on.
            </p>
            <label className="block text-sm mb-2">
              <span className="block text-slate-600 mb-1">Student</span>
              <select
                className="w-full p-2 border border-slate-200 rounded-lg text-sm bg-white"
                value={noteStudentId}
                onChange={(event) => setNoteStudentId(event.target.value)}
                aria-label="Choose a student for a note"
              >
                <option value="">— Choose a student —</option>
                {centreStudents.map((student) => (
                  <option key={student.id} value={student.id}>{student.full_name}</option>
                ))}
              </select>
            </label>
            {noteStudentId && previousWeek && (
              <p className="text-sm text-slate-600 mb-2 rounded-lg bg-slate-50 p-2.5">
                <span className="font-medium">Last Creative Week ({previousWeek.theme}): </span>
                {previousNotes.find((note) => note.student_id === noteStudentId)?.note || 'No note was written.'}
              </p>
            )}
            {noteStudentId && (
              <>
                <label className="block text-sm">
                  <span className="block text-slate-600 mb-1">Note for {nameOf(noteStudentId)} — {selectedWeek.theme}</span>
                  <textarea
                    className="w-full p-2 border border-slate-200 rounded-lg text-sm"
                    rows={4}
                    maxLength={2000}
                    value={noteText}
                    onChange={(event) => setNoteText(event.target.value)}
                    placeholder="What they built, what went well, what to build on next time…"
                    aria-label="Creative Week note"
                  />
                </label>
                <div className="mt-2 flex justify-end">
                  <BusyButton busy={noteBusy} onClick={() => void saveNote()} className="btn-primary text-sm">
                    Save note
                  </BusyButton>
                </div>
              </>
            )}
            {notes.length > 0 && (
              <div className="mt-4">
                <h3 className="text-sm font-medium mb-2">Notes written this week ({notes.length})</h3>
                <ul className="divide-y divide-slate-100 text-sm">
                  {notes.map((note) => (
                    <li key={note.id} className="py-1.5">
                      <button className="font-medium hover:underline" onClick={() => setNoteStudentId(note.student_id)}>
                        {nameOf(note.student_id)}
                      </button>
                      <span className="text-slate-600"> — {note.note.length > 120 ? `${note.note.slice(0, 120)}…` : note.note}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <p className="text-sm text-slate-600">
            <Link to="/register" className="font-medium hover:underline">Back to the register →</Link>
          </p>
        </>
      )}
    </div>
  )
}
