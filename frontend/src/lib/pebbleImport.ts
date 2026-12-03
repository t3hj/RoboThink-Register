// Reads a student spreadsheet — a Pebble register download or the manager's
// tracker — and plans which students to create or update. Pure functions
// only (no network), so it is easy to test.
//
// PRIVACY: only the columns in USED_COLUMNS are ever read. Everything else
// the file includes (medical, SEN, photo permission, marketing opt-in, customer
// name, year group, ...) is deliberately ignored and never leaves the browser.

import { dayName, parseISODate } from './dates'

export const USED_COLUMNS = ['child', 'dob', 'ticket', 'mobile', 'email', 'start date', 'parent name', 'parent 1 name', 'parent 2 name', 'parent 1 mobile', 'parent 2 mobile', 'parent 1 email', 'parent 2 email'] as const

export interface PebbleMeta {
  activity: string | null
  className: string | null
  /** ISO date of the exported session. */
  date: string | null
  /** 'HH:MM' start time of the session. */
  time: string | null
}

export interface PebbleRow {
  rowNumber: number
  name: string
  dob: string | null
  ticket: string | null
  mobile: string | null
  email: string | null
  /** Parent 2 contact details, when the file has separate columns for them. */
  mobile2: string | null
  email2: string | null
  /** "Parent 1 & Parent 2" when both names are present, else whichever is. */
  parentName: string | null
  /** The student's start date, when the file has one. */
  startDate: string | null
  warnings: string[]
}

export interface PebbleParseResult {
  meta: PebbleMeta
  rows: PebbleRow[]
  /** Column headings present in the file that are NOT imported. */
  ignoredColumns: string[]
  error: string | null
}

const NAME_HEADERS = ['child', 'child name', 'student', 'student name', 'attendee', 'attendee name', 'name']
const heading = (cell: unknown): string => text(cell).toLowerCase().replace(/[’']/g, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').replace(/:$/, '').trim()

const text = (cell: unknown): string => {
  if (cell === null || cell === undefined) return ''
  if (cell instanceof Date) return isoFromDate(cell)
  return String(cell).replace(/\s+/g, ' ').trim()
}

function isoFromDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Accepts dd/mm/yyyy (UK), yyyy-mm-dd, or a Date. Returns ISO or null. */
export function parseUkDate(cell: unknown): string | null {
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) return isoFromDate(cell)
  const s = text(cell)
  let y: number, m: number, d: number
  let match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s)
  if (match) {
    d = Number(match[1]); m = Number(match[2]); y = Number(match[3])
  } else if ((match = /^(\d{4})-(\d{2})-(\d{2})/.exec(s))) {
    y = Number(match[1]); m = Number(match[2]); d = Number(match[3])
  } else return null
  const date = new Date(y, m - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null
  return isoFromDate(date)
}

function parseTime(cell: unknown): string | null {
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) return `${String(cell.getUTCHours()).padStart(2, '0')}:${String(cell.getUTCMinutes()).padStart(2, '0')}`
  if (typeof cell === 'number' && cell >= 0 && cell < 1) {
    const minutes = Math.round(cell * 24 * 60) % 1440
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  }
  const m = /^(\d{1,2})[:.](\d{2})(?::[0-5]\d(?:\.\d+)?)?(?:\s*(am|pm))?(?=\s|$|[-–—])/i.exec(text(cell))
  if (!m) return null
  let h = Number(m[1])
  const meridiem = m[3]?.toLowerCase()
  if (meridiem) {
    if (h < 1 || h > 12) return null
    h = h % 12 + (meridiem === 'pm' ? 12 : 0)
  }
  const min = Number(m[2])
  return h < 24 && min < 60 ? `${String(h).padStart(2, '0')}:${m[2]}` : null
}

/** "sia solani shah " -> "Sia Solani Shah". Mixed-case names are left alone. */
export function cleanName(raw: unknown): string {
  const s = text(raw)
  if (!s) return ''
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return s
  return s.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase())
}

/** Key for matching the same child across files and against existing students. */
export const nameKey = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function cleanPhone(cell: unknown): string | null {
  let s = text(cell).replace(/[^\d+]/g, '')
  if (!s) return null
  if (/^7\d{9}$/.test(s)) s = '0' + s // Excel drops the leading zero from numeric cells
  if (s.startsWith('+44')) s = '0' + s.slice(3)
  return s.length >= 10 && s.length <= 13 ? s : null
}

function cleanEmail(cell: unknown): string | null {
  const s = text(cell).toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null
}

export function parsePebbleSheet(cells: unknown[][]): PebbleParseResult {
  const meta: PebbleMeta = { activity: null, className: null, date: null, time: null }
  const empty = (error: string): PebbleParseResult => ({ meta, rows: [], ignoredColumns: [], error })

  const headerIndex = cells.findIndex((row) => row.some((cell) => NAME_HEADERS.includes(heading(cell))))
  if (headerIndex < 0) return empty('No child-name column was found. Export a register containing child names (not just customer names). Optional fields can be left unselected.')

  for (const row of cells.slice(0, headerIndex)) {
    const key = text(row?.[0]).toLowerCase()
    if (key === 'activity name') meta.activity = text(row[1]) || null
    else if (key === 'class') meta.className = text(row[1]) || null
    else if (key === 'date of session') meta.date = parseUkDate(row[1])
    else if (key === 'time of session') meta.time = parseTime(row[1])
  }

  const headers = cells[headerIndex].map(heading)
  const col = (...names: string[]) => headers.findIndex((h) => names.includes(h))
  const idx = {
    name: col(...NAME_HEADERS),
    dob: col('dob', 'date of birth', 'child dob', 'child date of birth', 'childs date of birth'),
    ticket: col('ticket', 'ticket type', 'ticket name'),
    mobile: col('mobile', 'phone', 'customer mobile', 'customer phone', 'mobile number', 'customer mobile number', 'parent 1 mobile', 'parent 1 phone', 'parent 1 mobile number'),
    email: col('email', 'email address', 'customer email', 'customer email address', 'parent 1 email', 'parent 1 email address'),
    mobile2: col('parent 2 mobile', 'parent 2 phone', 'parent 2 mobile number'),
    email2: col('parent 2 email', 'parent 2 email address'),
    parentName1: col('parent name', 'parent 1 name'),
    parentName2: col('parent 2 name'),
    startDate: col('start date', 'date joined', 'joined', 'join date'),
  }
  const used = new Set(Object.values(idx).filter((i) => i >= 0))
  const ignoredColumns = cells[headerIndex].map((h) => text(h).toLowerCase()).filter((h, i) => h && !used.has(i))

  const rows: PebbleRow[] = []
  cells.slice(headerIndex + 1).forEach((cellRow, offset) => {
    const name = cleanName(cellRow?.[idx.name])
    if (!name) return
    const warnings: string[] = []
    const dobRaw = idx.dob >= 0 ? cellRow[idx.dob] : null
    let dob = dobRaw ? parseUkDate(dobRaw) : null
    if (dobRaw && !dob) warnings.push('Date of birth not understood, skipped')
    if (dob) {
      const age = (Date.now() - new Date(dob).getTime()) / (365.25 * 86_400_000)
      if (age < 2 || age > 25) {
        warnings.push('Date of birth looks wrong, skipped')
        dob = null
      }
    }
    const mobile = idx.mobile >= 0 ? cleanPhone(cellRow[idx.mobile]) : null
    const email = idx.email >= 0 ? cleanEmail(cellRow[idx.email]) : null
    if (idx.mobile >= 0 && text(cellRow[idx.mobile]) && !mobile) warnings.push('Mobile number not understood, skipped')
    if (idx.email >= 0 && text(cellRow[idx.email]) && !email) warnings.push('Email not understood, skipped')
    const mobile2 = idx.mobile2 >= 0 ? cleanPhone(cellRow[idx.mobile2]) : null
    const email2 = idx.email2 >= 0 ? cleanEmail(cellRow[idx.email2]) : null
    if (idx.mobile2 >= 0 && text(cellRow[idx.mobile2]) && !mobile2) warnings.push('Parent 2 mobile number not understood, skipped')
    if (idx.email2 >= 0 && text(cellRow[idx.email2]) && !email2) warnings.push('Parent 2 email not understood, skipped')
    const parentName = [idx.parentName1 >= 0 ? cleanName(cellRow[idx.parentName1]) : '', idx.parentName2 >= 0 ? cleanName(cellRow[idx.parentName2]) : ''].filter(Boolean).join(' & ') || null
    const startDateRaw = idx.startDate >= 0 ? cellRow[idx.startDate] : null
    const startDate = startDateRaw ? parseUkDate(startDateRaw) : null
    if (startDateRaw && !startDate) warnings.push('Start date not understood, skipped')
    rows.push({
      rowNumber: headerIndex + offset + 2,
      name,
      dob,
      ticket: idx.ticket >= 0 ? text(cellRow[idx.ticket]) || null : null,
      mobile,
      email,
      mobile2,
      email2,
      parentName,
      startDate,
      warnings,
    })
  })

  if (rows.length === 0) return { meta, rows, ignoredColumns, error: 'The register has no students in it.' }
  return { meta, rows, ignoredColumns, error: null }
}

/** parent_contact is one text column: parent 1 mobile · parent 1 email · parent 2 mobile · parent 2 email. */
export const contactFor = (row: Pick<PebbleRow, 'mobile' | 'email'> & Partial<Pick<PebbleRow, 'mobile2' | 'email2'>>): string | null =>
  [row.mobile, row.email, row.mobile2, row.email2].filter(Boolean).join(' · ') || null

export function suggestSubscriptionId(ticket: string | null, subscriptions: { id: number; name: string }[]): number | null {
  const t = (ticket ?? '').toLowerCase()
  const find = (needle: string) => subscriptions.find((s) => s.name.toLowerCase().includes(needle))?.id ?? null
  if (t.includes('term')) return find('term')
  if (t.includes('elite')) return find('elite')
  return null
}

// ---------------------------------------------------------------------------
// Matching against students already in the app
// ---------------------------------------------------------------------------

export interface ExistingStudent {
  id: string
  full_name: string
  date_of_birth: string | null
  parent_contact: string | null
  parent_name: string | null
  date_joined: string | null
  current_level_id?: number | null
  active: boolean
  attendance_pattern?: string | null
  slots: { day: string; time: string | null }[]
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** One line that tells two same-named students apart, in brackets after the
 *  name: level, day and time, date of birth and parent details, falling back
 *  to when they joined. Only what is on record is shown. */
export function studentDetail(s: ExistingStudent, levelName?: string | null): string {
  const date = (iso: string) => {
    const d = parseISODate(iso)
    return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`
  }
  const days = (s.slots ?? []).map((slot) => `${slot.day.slice(0, 3)} ${(slot.time ?? '').slice(0, 5)}`.trim())
  const parts: string[] = []
  if (levelName) parts.push(levelName)
  if (days.length > 0) parts.push(days.join(', '))
  if (s.date_of_birth) parts.push(`born ${date(s.date_of_birth)}`)
  if (s.parent_name) parts.push(`parent ${s.parent_name}`)
  if (s.parent_contact) parts.push(s.parent_contact)
  if (parts.length === 0 && s.date_joined) parts.push(`joined ${date(s.date_joined)}`)
  return parts.length > 0 ? `[${parts.join(' · ')}]` : '[no details on record]'
}

export interface MatchSuggestion {
  student: ExistingStudent
  reason: string
}

/** Levenshtein distance between two short strings. */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const next = prev[j]
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = next
    }
  }
  return prev[b.length]
}

/** 0–1 similarity between two strings, 1 being identical. */
const similarity = (a: string, b: string): number => {
  const longest = Math.max(a.length, b.length)
  return longest === 0 ? 1 : 1 - levenshtein(a, b) / longest
}

const nameTokens = (name: string): string[] => nameKey(name).split(' ').filter(Boolean)

/** Emails stored inside a student's parent_contact ("mobile · email"). */
const emailsIn = (contact: string | null): string[] =>
  (contact ?? '').toLowerCase().match(/[^\s@]+@[^\s@]+/g)?.map((e) => e.replace(/[.,;]+$/, '')) ?? []

/** Ranks the students a row might already be, strongest signal first: the
 *  parent's email, then the first name, then how similar the names are.
 *  Returns at most two candidates, each with a short reason; [] when nothing
 *  looks plausible. Only a suggestion — the user confirms the link. */
export function suggestMatches(row: PebbleRow, existing: ExistingStudent[], limit = 2): MatchSuggestion[] {
  const rowEmails = [row.email, row.email2].filter(Boolean) as string[]
  const rowTokens = nameTokens(row.name)
  const firstToken = rowTokens[0] ?? ''
  const rowSurname = rowTokens.slice(1).join(' ')
  const scored = existing.map((student) => {
    const studentTokens = nameTokens(student.full_name)
    const emailMatch = rowEmails.some((e) => emailsIn(student.parent_contact).includes(e))
    const firstNameMatch = firstToken !== '' && studentTokens[0] === firstToken
    const firstNameSim = firstToken && studentTokens[0] ? similarity(firstToken, studentTokens[0]) : 0
    const fullSim = similarity(nameKey(row.name), nameKey(student.full_name))
    const shared = rowTokens.filter((t) => studentTokens.includes(t)).length
    const overlap = shared / Math.max(rowTokens.length, studentTokens.length)
    const surnameSim = rowSurname && studentTokens.length > 1 ? similarity(rowSurname, studentTokens.slice(1).join(' ')) : 0
    const sharedSurname = rowTokens.slice(1).some((t) => studentTokens.slice(1).includes(t))
    const qualifies = emailMatch || firstNameMatch || firstNameSim >= 0.8 || fullSim >= 0.7 || overlap >= 0.5
    const score = (emailMatch ? 1000 : 0) + (firstNameMatch ? 100 : firstNameSim * 50) + fullSim * 20 + overlap * 20
    const reasons: string[] = []
    if (emailMatch) reasons.push('same parent email')
    if (firstNameMatch) reasons.push('same first name')
    else if (firstNameSim >= 0.8) reasons.push('similar first name')
    if (sharedSurname || surnameSim >= 0.6) reasons.push('similar surname')
    if (reasons.length === 0) reasons.push('similar name')
    return { student, reason: reasons.join(', '), score, qualifies }
  })
  return scored.filter((s) => s.qualifies).sort((a, b) => b.score - a.score).slice(0, limit).map(({ student, reason }) => ({ student, reason }))
}

export type PlanAction = 'create' | 'add_session' | 'unchanged' | 'duplicate_in_file' | 'needs_attention'

export interface RowPlan {
  row: PebbleRow
  action: PlanAction
  existing?: ExistingStudent
  /** Students sharing this name, when the row needs a human to tell them
   *  apart — shown with their details so the right one can be picked. */
  candidates?: ExistingStudent[]
  fillDob: boolean
  fillContact: boolean
  /** The file has a parent name and the student has none stored. */
  fillParentName: boolean
  /** The file has a start date and the student has no date joined stored. */
  fillJoined: boolean
  /** The file has a start date that differs from the stored date joined.
   *  An intentional correction, shown separately from fills. */
  correctJoined: boolean
  reason?: string
}

const sameSlot = (a: { day: string; time: string | null }, b: { day: string; time: string | null }) =>
  a.day === b.day && (a.time ?? '').slice(0, 5) === (b.time ?? '').slice(0, 5)

/** The plan for a row matched to an existing student — by name or by a
 *  manual link. Fills only where the student has nothing stored; a start
 *  date that differs from the stored date joined is a correction. */
const updatePlan = (row: PebbleRow, match: ExistingStudent, slot: { day: string; time: string | null } | null): RowPlan => {
  const fillDob = Boolean(row.dob && !match.date_of_birth)
  const fillContact = Boolean(contactFor(row) && !match.parent_contact)
  const fillParentName = Boolean(row.parentName && !match.parent_name)
  const fillJoined = Boolean(row.startDate && !match.date_joined)
  const correctJoined = Boolean(row.startDate && match.date_joined && row.startDate !== match.date_joined)
  const hasSlot = !slot || match.slots.some((s) => sameSlot(s, slot))
  return { row, action: hasSlot ? 'unchanged' : 'add_session', existing: match, fillDob, fillContact, fillParentName, fillJoined, correctJoined }
}

/** Decides, for each row, whether to create a student, add a session to an
 *  existing one, or leave it alone. Never overwrites existing details: DOB,
 *  contact and parent name are only filled where the student has none. The
 *  one exception is date joined: a start date in the file that differs from
 *  the stored one is an intentional correction, flagged as correctJoined.
 *
 *  `surnameOverrides` maps a row index to a surname the user typed for that
 *  row. The row is planned under its full name ("Aarav" + "Sharma"), and the
 *  same duplicate and ambiguity checks run on the overridden names, so two
 *  rows given the same surname stay blocked as duplicates.
 *
 *  `manualLinks` maps a row index to the id of an existing student the user
 *  said the row is. A linked row is planned as an update against that
 *  student, with the same fills and correction as a name match; unlinking
 *  returns it to a create. A link is the user's word, so it wins over the
 *  duplicate check — and over a name match to a different student. The row
 *  still counts as seen, so a later identical row is flagged as a duplicate.
 *
 *  `forceCreate` holds row indexes the user chose to make new instead. Such
 *  a row is planned as a create even though its name matches an existing
 *  student, under its surname-overridden name when one was typed. It still
 *  counts as seen, so a later identical row is flagged as a duplicate. */
export function planImport(
  rows: PebbleRow[],
  existing: ExistingStudent[],
  slot: { day: string; time: string | null } | null,
  surnameOverrides?: Record<number, string>,
  manualLinks?: Record<number, string>,
  forceCreate?: ReadonlySet<number>,
): RowPlan[] {
  const effectiveRows = rows.map((row, i) => {
    const surname = cleanName(surnameOverrides?.[i] ?? '')
    return surname ? { ...row, name: `${row.name} ${surname}` } : row
  })
  const byName = new Map<string, ExistingStudent[]>()
  for (const s of existing) {
    const key = nameKey(s.full_name)
    byName.set(key, [...(byName.get(key) ?? []), s])
  }
  const byId = new Map(existing.map((s) => [s.id, s]))
  const seen = new Set<string>()

  return effectiveRows.map((row, i): RowPlan => {
    const key = nameKey(row.name)
    const fileKey = `${key}|${row.dob ?? ''}`
    const linked = manualLinks?.[i] ? byId.get(manualLinks[i]) : undefined
    if (linked) {
      seen.add(fileKey)
      if (!linked.active) {
        return { row, action: 'needs_attention', existing: linked, fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false, reason: 'Matches an inactive student, so left alone' }
      }
      return updatePlan(row, linked, slot)
    }
    if (seen.has(fileKey) || seen.has(`${key}|`) || (!row.dob && [...seen].some((k) => k.startsWith(`${key}|`)))) {
      return { row, action: 'duplicate_in_file', fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false, reason: 'Appears twice in this file' }
    }
    seen.add(fileKey)

    // The user chose to make this row a new student instead of updating the
    // one its name matches. Checked after the duplicate check, so this row
    // still counts as seen.
    if (forceCreate?.has(i)) {
      return { row, action: 'create', fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false }
    }

    // A different recorded date of birth means a different child with the same name.
    let candidates = (byName.get(key) ?? []).filter((s) => !(row.dob && s.date_of_birth && s.date_of_birth !== row.dob))
    if (candidates.length > 1 && row.dob) {
      const exact = candidates.filter((s) => s.date_of_birth === row.dob)
      if (exact.length === 1) candidates = exact
    }
    if (candidates.length > 1) {
      return { row, action: 'needs_attention', candidates, fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false, reason: 'Several students here share this name' }
    }
    if (candidates.length === 0) return { row, action: 'create', fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false }

    const match = candidates[0]
    if (!match.active) {
      return { row, action: 'needs_attention', existing: match, fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false, reason: 'Matches an inactive student, so left alone' }
    }
    return updatePlan(row, match, slot)
  })
}

/** Weekday + time for the exported session, e.g. 2026-10-20 15:15 -> Tuesday 15:15. */
export function sessionSlot(meta: PebbleMeta): { day: string; time: string | null } | null {
  return meta.date ? { day: dayName(meta.date), time: meta.time } : null
}
