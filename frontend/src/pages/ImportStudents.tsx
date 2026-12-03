import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { readSheet } from 'read-excel-file/browser'
import { supabase } from '../lib/supabaseClient'
import { fetchAllRows } from '../lib/pagination'
import { useBrand } from '../lib/brand'
import { useCentres } from '../lib/centres'
import { useToast } from '../components/Toast'
import { PageHeader, BusyButton, EmptyState } from '../components/ui'
import { DAYS } from '../components/SessionSlotsEditor'
import { dayName, todayISO } from '../lib/dates'
import {
  contactFor,
  parsePebbleSheet,
  planImport,
  studentDetail,
  suggestMatches,
  suggestSubscriptionId,
  type ExistingStudent,
  type MatchSuggestion,
  type PebbleParseResult,
  type PlanAction,
  type RowPlan,
} from '../lib/pebbleImport'
import type { Subscription } from '../types'

const ACTION_LABEL: Record<PlanAction, string> = {
  create: 'New student',
  add_session: 'Add session',
  unchanged: 'Already up to date',
  duplicate_in_file: 'Listed twice',
  needs_attention: 'Needs a look',
}
const ACTION_STYLE: Record<PlanAction, string> = {
  create: 'badge-arrived',
  add_session: 'badge-assess',
  unchanged: '',
  duplicate_in_file: 'badge-absent',
  needs_attention: 'badge-absent',
}
const NO_TICKET = '(no ticket)'
/** What a row will do once imported. A linked row is named by the student
 *  it was linked to, not the spelling in the file. */
const willLine = (p: RowPlan): string | null => {
  const name = p.existing?.full_name ?? p.row.name
  if (p.action === 'create') return `Will create ${p.row.name}`
  if (p.action === 'add_session') return `Will add a session for ${name}`
  if (p.action === 'unchanged' && (p.fillDob || p.fillContact || p.fillParentName || p.fillJoined || p.correctJoined)) return `Will update ${name}`
  return null
}
const chunk = <T,>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size))

/** Admins and managers: bring a venue's students in from a Pebble register
 *  download, or from a manager's spreadsheet with the same columns. The file
 *  is read in the browser and never uploaded; only name, date of birth,
 *  mobile, email, ticket type, start date and parent name are used. */
export default function ImportStudents() {
  const { activeBrand } = useBrand()
  const { activeCentres, selectedCentreId } = useCentres()
  const { notify } = useToast()

  const [centreId, setCentreId] = useState(selectedCentreId ?? '')
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([])
  const [levels, setLevels] = useState<{ id: number; name: string }[]>([])
  const [parsed, setParsed] = useState<PebbleParseResult | null>(null)
  const [fileName, setFileName] = useState('')
  const [day, setDay] = useState('')
  const [time, setTime] = useState('')
  const [ticketMap, setTicketMap] = useState<Record<string, number | ''>>({})
  const [existing, setExisting] = useState<ExistingStudent[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const importing = useRef(false)
  const [result, setResult] = useState<string[] | null>(null)
  /** Surname typed for a blocked row, keyed by row index in the file. */
  const [surnames, setSurnames] = useState<Record<number, string>>({})
  /** Row indexes the user chose to skip. Skipped rows are never imported. */
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set())
  /** Row indexes the user linked to an existing student, by that student's id. */
  const [manualLinks, setManualLinks] = useState<Record<number, string>>({})
  /** Row indexes the user chose to make new instead of updating the match. */
  const [forceCreate, setForceCreate] = useState<ReadonlySet<number>>(new Set())
  /** Search text for picking an existing student, keyed by row index. */
  const [linkSearch, setLinkSearch] = useState<Record<number, string>>({})

  useEffect(() => {
    void supabase.from('subscriptions').select('*').order('id').then(({ data, error }) => {
      if (error) notify(`Could not load subscriptions: ${error.message}`, 'error')
      else setSubscriptions((data ?? []) as Subscription[])
    })
  }, [])

  useEffect(() => {
    void supabase.from('levels').select('id,name').order('id').then(({ data, error }) => {
      if (error) notify(`Could not load levels: ${error.message}`, 'error')
      else setLevels(((data ?? []) as { id: number; name: string }[]))
    })
  }, [])

  useEffect(() => {
    if (!centreId && selectedCentreId) setCentreId(selectedCentreId)
  }, [centreId, selectedCentreId])

  // Load the centre's current students so we can match rather than duplicate.
  useEffect(() => {
    setExisting(null)
    setLoadError(null)
    if (!centreId || !parsed || parsed.error) return
    let cancelled = false
    void fetchAllRows(() => supabase
      .from('students')
      .select('id,full_name,date_of_birth,parent_contact,parent_name,date_joined,current_level_id,active,attendance_pattern,student_schedules(day_of_week,start_time,active)')
      .eq('centre_id', centreId)
      .order('id'))
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) { setLoadError(error.message); return }
        setExisting(
          (data ?? []).map((s) => ({
            id: s.id as string,
            full_name: s.full_name as string,
            date_of_birth: (s.date_of_birth as string | null) ?? null,
            parent_contact: (s.parent_contact as string | null) ?? null,
            parent_name: (s.parent_name as string | null) ?? null,
            date_joined: (s.date_joined as string | null) ?? null,
            current_level_id: (s.current_level_id as number | null) ?? null,
            active: Boolean(s.active),
            attendance_pattern: s.attendance_pattern as string | null,
            slots: ((s.student_schedules as { day_of_week: string; start_time: string; active: boolean }[] | null) ?? [])
              .filter((r) => r.active)
              .map((r) => ({ day: r.day_of_week, time: r.start_time })),
          })),
        )
      })
    return () => {
      cancelled = true
    }
  }, [centreId, parsed, notify, reload])

  async function onFile(file: File | undefined) {
    setResult(null)
    setSurnames({})
    setSkipped(new Set())
    setManualLinks({})
    setForceCreate(new Set())
    setLinkSearch({})
    if (!file) return
    setReading(true)
    setParsed(null)
    setExisting(null)
    setFileName(file.name)
    try {
      const cells = (await readSheet(file)) as unknown[][]
      const p = parsePebbleSheet(cells)
      setParsed(p)
      setDay(p.meta.date ? dayName(p.meta.date) : '')
      setTime(p.meta.time ?? '')
      const tickets = [...new Set(p.rows.map((r) => r.ticket ?? NO_TICKET))]
      setTicketMap(Object.fromEntries(tickets.map((t) => [t, suggestSubscriptionId(t === NO_TICKET ? null : t, subscriptions) ?? ''])))
    } catch (error) {
      setParsed(null)
      notify(`That file could not be read. Please upload a .xlsx spreadsheet with a child-name column. ${error instanceof Error ? error.message : ''}`, 'error')
    } finally {
      setReading(false)
    }
  }

  const slot = day ? { day, time: time || null } : null
  const plans = useMemo(() => (parsed && existing ? planImport(parsed.rows, existing, slot, surnames, manualLinks, forceCreate) : []), [parsed, existing, slot?.day, slot?.time, surnames, manualLinks, forceCreate]) // eslint-disable-line react-hooks/exhaustive-deps
  /** Suggested matches for rows that look new, keyed by row index. */
  const levelById = useMemo(() => new Map(levels.map((l) => [l.id, l.name])), [levels])
  /** Bracketed line that tells two same-named students apart. */
  const detailFor = (s: ExistingStudent) => studentDetail(s, s.current_level_id != null ? levelById.get(s.current_level_id) ?? null : null)
  /** Point a row at a different student, clearing any make-new choice. */
  const linkRow = (i: number, id: string) => {
    setManualLinks((m) => ({ ...m, [i]: id }))
    setForceCreate((s) => { if (!s.has(i)) return s; const next = new Set(s); next.delete(i); return next })
  }
  /** Drop both overrides for a row, returning it to its name match (or a create). */
  const clearOverrides = (i: number) => {
    setManualLinks((m) => { if (!(i in m)) return m; const next = { ...m }; delete next[i]; return next })
    setForceCreate((s) => { if (!s.has(i)) return s; const next = new Set(s); next.delete(i); return next })
  }
  /** Make a matched row a new student instead of updating the match. */
  const makeNew = (i: number) => {
    setForceCreate((s) => new Set(s).add(i))
    setManualLinks((m) => { if (!(i in m)) return m; const next = { ...m }; delete next[i]; return next })
  }
  const suggestions = useMemo(() => {
    const map = new Map<number, MatchSuggestion[]>()
    if (!existing) return map
    plans.forEach((p, i) => {
      if (p.action === 'create') map.set(i, suggestMatches(p.row, existing))
    })
    return map
  }, [plans, existing])
  const importablePlans = useMemo(() => plans.filter((_, i) => !skipped.has(i)), [plans, skipped])
  const counts = useMemo(() => {
    const c: Record<PlanAction, number> = { create: 0, add_session: 0, unchanged: 0, duplicate_in_file: 0, needs_attention: 0 }
    importablePlans.forEach((p) => c[p.action]++)
    return c
  }, [importablePlans])
  const fills = importablePlans.filter((p) => p.fillDob || p.fillContact || p.fillParentName || p.fillJoined).length
  const corrections = importablePlans.filter((p) => p.correctJoined).length
  /** Blocked rows that still need a surname or to be skipped. */
  const unresolved = importablePlans.filter((p) => p.action === 'duplicate_in_file' || p.action === 'needs_attention').length

  const creates = importablePlans.filter((p) => p.action === 'create')
  const tickets = Object.keys(ticketMap)
  const unmapped = creates.some((p) => ticketMap[p.row.ticket ?? NO_TICKET] === '')
  const nothingToDo = counts.create + counts.add_session + fills + corrections === 0
  const canImport = Boolean(parsed && !parsed.error && existing && centreId && !reading && !unmapped && !nothingToDo && !busy && unresolved === 0)

  async function run() {
    if (importing.current || !canImport || !parsed || !existing) return
    importing.current = true
    setBusy(true)
    const log: string[] = []
    try {
      const newRows = creates.map((p) => ({
        id: crypto.randomUUID(),
        full_name: p.row.name,
        brand: activeBrand,
        centre_id: centreId,
        date_joined: p.row.startDate ?? todayISO(),
        subscription_id: ticketMap[p.row.ticket ?? NO_TICKET] === '' ? null : ticketMap[p.row.ticket ?? NO_TICKET],
        preferred_day: slot?.day ?? null,
        preferred_time: slot?.time ?? null,
        date_of_birth: p.row.dob,
        parent_contact: contactFor(p.row),
        parent_name: p.row.parentName,
        active: true,
      }))
      for (const part of chunk(newRows, 50)) {
        const { error } = await supabase.from('students').insert(part)
        if (error) throw new Error(`Adding students failed: ${error.message}`)
      }
      log.push(`${newRows.length} new student${newRows.length === 1 ? '' : 's'} added`)

      if (slot?.day && slot?.time) {
        const slotRows = [
          ...newRows.map((r) => ({ student_id: r.id, pattern: 'EVERY_WEEK' })),
          ...importablePlans.filter((p) => p.action === 'add_session' && p.existing).map((p) => ({ student_id: p.existing!.id, pattern: p.existing!.attendance_pattern === 'fortnightly' ? 'A' : 'EVERY_WEEK' })),
        ].map((r) => ({ student_id: r.student_id, day_of_week: slot.day, start_time: slot.time, week_pattern: r.pattern, active: true }))
        for (const part of chunk(slotRows, 100)) {
          const { error } = await supabase.from('student_schedules').insert(part)
          if (error) throw new Error(`Saving sessions failed: ${error.message}. The students were added; set their sessions by editing them.`)
        }
        log.push(`${counts.add_session} extra session${counts.add_session === 1 ? '' : 's'} added to existing students`)
      } else {
        log.push('No weekly session was chosen, so no sessions were added — set each student’s day and time from their page afterwards.')
      }

      let filled = 0
      let corrected = 0
      for (const p of importablePlans.filter((x) => x.existing && (x.fillDob || x.fillContact || x.fillParentName || x.fillJoined || x.correctJoined))) {
        const patch: Record<string, string | null> = {}
        if (p.fillDob) patch.date_of_birth = p.row.dob
        if (p.fillContact) patch.parent_contact = contactFor(p.row)
        if (p.fillParentName) patch.parent_name = p.row.parentName
        if (p.fillJoined || p.correctJoined) patch.date_joined = p.row.startDate
        const { error } = await supabase.from('students').update(patch).eq('id', p.existing!.id)
        if (error) throw new Error(`Updating details failed: ${error.message}`)
        if (p.fillDob || p.fillContact || p.fillParentName || p.fillJoined) filled++
        if (p.correctJoined) corrected++
      }
      if (filled) log.push(`Missing details filled in for ${filled} existing student${filled === 1 ? '' : 's'}`)
      if (corrected) log.push(`Date joined corrected for ${corrected} existing student${corrected === 1 ? '' : 's'}`)
      setResult(log)
      setParsed(null)
      setFileName('')
      notify('Import finished', 'success')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Import failed', 'error')
      log.push(e instanceof Error ? e.message : 'Import failed')
      setResult(log)
      // Re-read persisted rows before allowing a retry after partial writes.
      setExisting(null)
      setReload((value) => value + 1)
    }
    importing.current = false
    setBusy(false)
  }

  return (
    <div>
      <PageHeader title="Import students from a spreadsheet" subtitle="Upload a spreadsheet to add a venue's students — or fill in missing details for students already here" accent="green" eyebrow="Bulk add" />

      {result && (
        <section className="card p-4 mb-5" role="status">
          <h2 className="font-semibold mb-2">Result</h2>
          <ul className="list-disc pl-5 text-sm space-y-1">{result.map((line) => <li key={line}>{line}</li>)}</ul>
          <p className="text-sm mt-3">
            Imported students have no lesson yet. An instructor sets it from each student’s page, or use{' '}
            <Link className="text-[color:var(--rt-primary)] font-medium hover:underline" to="/students?filter=needs-lesson">Students needing a starting lesson</Link>.
          </p>
        </section>
      )}

      <section className="card p-4 mb-5">
        <div className="grid sm:grid-cols-2 gap-4">
          <label className="text-sm block">
            <span className="block text-slate-600 mb-1">1. Which venue is this register for?</span>
            <select className="w-full p-2 border border-slate-200 rounded-lg text-sm" value={centreId} onChange={(e) => setCentreId(e.target.value)} disabled={busy || reading}>
              <option value="">— Choose a centre —</option>
              {activeCentres.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="text-sm block">
            <span className="block text-slate-600 mb-1">2. Student spreadsheet (.xlsx)</span>
            <input type="file" accept=".xlsx" className="w-full text-sm" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = '' }} disabled={busy || reading || !centreId} />
          </label>
        </div>
        <p className="text-xs text-slate-600 mt-3">
          The file is read in your browser and is not uploaded. Only the child’s name, date of birth, mobile, email,
          ticket type, start date and parent name are used. Medical, SEN, photo permission, year group, marketing opt-in and everything else in the
          file is ignored.
        </p>
      </section>

      {reading && <p role="status" className="text-sm mb-4">Reading spreadsheet…</p>}

      {parsed?.error && <div className="card p-4 mb-5 text-sm text-rose-700" role="alert">{parsed.error}</div>}

      {parsed && !parsed.error && (
        <>
          <section className="card p-4 mb-5">
            <h2 className="font-semibold mb-1">3. Weekly session (optional)</h2>
            <p className="text-xs text-slate-600 mb-3">
              {fileName}{parsed.meta.activity ? ` · ${parsed.meta.activity}` : ''}. Give every student in this file the same weekly session, or leave it blank if their days and times are not in the file — their sessions can be added from each student’s page afterwards.
            </p>
            <div className="grid grid-cols-2 gap-3 max-w-md">
              <label className="text-sm block">
                <span className="block text-slate-600 mb-1">Day</span>
                <select className="w-full p-2 border border-slate-200 rounded-lg text-sm" value={day} onChange={(e) => setDay(e.target.value)} disabled={busy || reading}>
                  <option value="">None</option>
                  {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </label>
              <label className="text-sm block">
                <span className="block text-slate-600 mb-1">Start time</span>
                <input type="time" className="w-full p-2 border border-slate-200 rounded-lg text-sm" value={time} onChange={(e) => setTime(e.target.value)} disabled={busy} />
              </label>
            </div>
            {parsed.ignoredColumns.length > 0 && (
              <p className="text-xs text-slate-600 mt-3">Not imported: {parsed.ignoredColumns.join(', ')}.</p>
            )}
          </section>

          {creates.length > 0 && (
            <section className="card p-4 mb-5">
              <h2 className="font-semibold mb-1">4. Match tickets to subscriptions</h2>
              <p className="text-xs text-slate-600 mb-3">Only needed for new students.</p>
              <div className="space-y-2">
                {tickets.map((t) => (
                  <label key={t} className="text-sm grid sm:grid-cols-2 gap-2 items-center">
                    <span>{t}</span>
                    <select className="p-2 border border-slate-200 rounded-lg text-sm" value={ticketMap[t]} onChange={(e) => setTicketMap((m) => ({ ...m, [t]: e.target.value === '' ? '' : Number(e.target.value) }))} disabled={busy || reading}>
                      <option value="">— Choose —</option>
                      {subscriptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </section>
          )}

          <section className="card p-4 mb-5">
            <h2 className="font-semibold mb-3">Preview</h2>
            {loadError ? (
              <div role="alert" className="text-sm text-rose-700">
                Could not check existing students: {loadError}
                <button className="ml-2 underline" onClick={() => setReload((value) => value + 1)}>Retry</button>
              </div>
            ) : !existing ? (
              <div className="text-sm text-slate-600">Checking existing students…</div>
            ) : plans.length === 0 ? (
              <EmptyState title="No students found" />
            ) : (
              <>
                <div className="flex flex-wrap gap-2 mb-3 text-sm">
                  {(Object.keys(counts) as PlanAction[]).filter((k) => counts[k] > 0).map((k) => (
                    <span key={k} className={`badge ${ACTION_STYLE[k]}`}>{counts[k]} {ACTION_LABEL[k].toLowerCase()}</span>
                  ))}
                  {fills > 0 && <span className="badge">{fills} with missing details to fill in</span>}
                  {corrections > 0 && <span className="badge">{corrections} date joined to correct</span>}
                  {skipped.size > 0 && <span className="badge">{skipped.size} skipped</span>}
                </div>
                <ul className="divide-y divide-slate-100 text-sm">
                  {plans.map((p, i) => {
                    const isSkipped = skipped.has(i)
                    const surname = (surnames[i] ?? '').trim()
                    const blocked = p.action === 'duplicate_in_file' || p.action === 'needs_attention'
                    // A blocked row keeps its input until it resolves, so the
                    // surname can still be corrected afterwards.
                    const needsDecision = !isSkipped && (blocked || surname !== '')
                    const line = !isSkipped && !blocked ? willLine(p) : null
                    const linkedId = manualLinks[i]
                    const linkedStudent = linkedId ? existing?.find((s) => s.id === linkedId) : undefined
                    const isForcedNew = forceCreate.has(i)
                    /** A row the import matched by name — not one the user linked. */
                    const isNameMatched = !linkedId && !isForcedNew && (p.action === 'unchanged' || p.action === 'add_session') && Boolean(p.existing)
                    const sugs = suggestions.get(i) ?? []
                    const query = (linkSearch[i] ?? '').trim()
                    const searchResults = query && existing
                      ? existing.filter((s) => s.full_name.toLowerCase().includes(query.toLowerCase()) && s.id !== p.existing?.id && !sugs.some((g) => g.student.id === s.id)).slice(0, 5)
                      : []
                    return (
                      <li key={p.row.rowNumber} className="py-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-medium">{p.row.name}</span>
                          <span className="text-xs text-slate-600"> · {p.row.ticket ?? 'no ticket'}</span>
                          {(p.reason || p.row.warnings.length > 0) && (
                            <div className="text-xs text-amber-700">{[p.reason, ...p.row.warnings].filter(Boolean).join(' · ')}</div>
                          )}
                          {line && <div className="text-xs text-slate-600">{line}</div>}
                          {p.candidates && p.candidates.length > 0 && (
                            <div className="text-xs text-slate-600">
                              {p.candidates.map((c) => `${c.full_name} ${detailFor(c)}`).join(' · ')}
                            </div>
                          )}
                          {isSkipped && <div className="text-xs text-slate-600">Skipped — won’t be imported.</div>}
                        </div>
                        {isSkipped ? (
                          <span className="badge">Skipped</span>
                        ) : needsDecision ? (
                          <span className="flex flex-wrap items-center gap-2">
                            <span className={`badge badge-dot ${ACTION_STYLE[p.action]}`}>{ACTION_LABEL[p.action]}</span>
                            <label className="text-xs text-slate-600 flex items-center gap-1">
                              Surname
                              <input
                                className="w-28 p-1 border border-slate-200 rounded-lg text-sm"
                                placeholder="Surname"
                                aria-label={`Surname for ${p.row.name}`}
                                value={surnames[i] ?? ''}
                                onChange={(e) => setSurnames((m) => ({ ...m, [i]: e.target.value }))}
                                disabled={busy || reading}
                              />
                            </label>
                            <button type="button" className="text-xs underline" onClick={() => setSkipped((s) => new Set(s).add(i))} disabled={busy || reading}>
                              Skip
                            </button>
                          </span>
                        ) : (
                          <span className={`badge badge-dot ${ACTION_STYLE[p.action]}`}>{ACTION_LABEL[p.action]}</span>
                        )}
                        {!isSkipped && linkedStudent ? (
                          <div className="w-full text-xs text-slate-600">
                            {`Linked to ${linkedStudent.full_name} ${detailFor(linkedStudent)} — this row will update them, not create a new student.`}
                            <button
                              type="button"
                              className="underline ml-2"
                              onClick={() => clearOverrides(i)}
                              disabled={busy || reading}
                            >
                              Unlink
                            </button>
                          </div>
                        ) : !isSkipped && isNameMatched ? (
                          <div className="w-full space-y-2">
                            <div className="text-xs text-slate-600">{`Matched to ${p.existing!.full_name} ${detailFor(p.existing!)}`}</div>
                            <label className="text-xs text-slate-600 flex items-center gap-1">
                              Change
                              <input
                                className="w-40 p-1 border border-slate-200 rounded-lg text-sm"
                                placeholder="Search students…"
                                aria-label={`Change the match for ${p.row.name}`}
                                value={linkSearch[i] ?? ''}
                                onChange={(e) => setLinkSearch((m) => ({ ...m, [i]: e.target.value }))}
                                disabled={busy || reading}
                              />
                            </label>
                            {searchResults.length > 0 && (
                              <div className="space-y-1">
                                {searchResults.map((s) => (
                                  <div key={s.id} className="flex flex-wrap items-center gap-2 text-xs">
                                    <span>{`${s.full_name} ${detailFor(s)}`}</span>
                                    <button type="button" className="underline" onClick={() => linkRow(i, s.id)} disabled={busy || reading}>
                                      Link
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                            <button type="button" className="text-xs underline" onClick={() => makeNew(i)} disabled={busy || reading}>
                              Create as new student instead
                            </button>
                          </div>
                        ) : !isSkipped && p.action === 'create' ? (
                          <div className="w-full space-y-2">
                            {isForcedNew && (
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span>You chose to make this a new student.</span>
                                <button type="button" className="underline" onClick={() => clearOverrides(i)} disabled={busy || reading}>
                                  Undo
                                </button>
                              </div>
                            )}
                            {sugs.map((s) => (
                              <div key={s.student.id} className="flex flex-wrap items-center gap-2 text-xs">
                                <span>{`Is this ${s.student.full_name} ${detailFor(s.student)}? (${s.reason})`}</span>
                                <button type="button" className="underline" onClick={() => linkRow(i, s.student.id)} disabled={busy || reading}>
                                  Yes, this is them
                                </button>
                              </div>
                            ))}
                            <label className="text-xs text-slate-600 flex items-center gap-1">
                              Or search
                              <input
                                className="w-40 p-1 border border-slate-200 rounded-lg text-sm"
                                placeholder="Search students…"
                                aria-label={`Search students for ${p.row.name}`}
                                value={linkSearch[i] ?? ''}
                                onChange={(e) => setLinkSearch((m) => ({ ...m, [i]: e.target.value }))}
                                disabled={busy || reading}
                              />
                            </label>
                            {searchResults.length > 0 && (
                              <div className="space-y-1">
                                {searchResults.map((s) => (
                                  <div key={s.id} className="flex flex-wrap items-center gap-2 text-xs">
                                    <span>{`${s.full_name} ${detailFor(s)}`}</span>
                                    <button type="button" className="underline" onClick={() => linkRow(i, s.id)} disabled={busy || reading}>
                                      Link
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
                {unmapped && <p className="text-xs text-amber-700 mt-3">Choose a subscription for every ticket above before importing.</p>}
                {unresolved > 0 && <p className="text-xs text-amber-700 mt-3">{unresolved} row{unresolved === 1 ? '' : 's'} still need{unresolved === 1 ? 's' : ''} a surname or to be skipped before importing.</p>}
                <div className="mt-4">
                  <BusyButton busy={busy} onClick={() => void run()} disabled={!canImport}>
                    Import {counts.create} new · {counts.add_session} session{counts.add_session === 1 ? '' : 's'}
                  </BusyButton>
                </div>
              </>
            )}
          </section>
        </>
      )}
    </div>
  )
}
