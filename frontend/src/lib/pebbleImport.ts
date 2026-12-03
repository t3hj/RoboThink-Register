// Reads a student spreadsheet — a Pebble register download or the manager's
// tracker — and plans which students to create or update. Pure functions
// only (no network), so it is easy to test.
//
// PRIVACY: only the columns in USED_COLUMNS are ever read. Everything else
// the file includes (medical, SEN, photo permission, marketing opt-in, customer
// name, year group, ...) is deliberately ignored and never leaves the browser.

import { dayName } from './dates'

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
  active: boolean
  attendance_pattern?: string | null
  slots: { day: string; time: string | null }[]
}

export type PlanAction = 'create' | 'add_session' | 'unchanged' | 'duplicate_in_file' | 'needs_attention'

export interface RowPlan {
  row: PebbleRow
  action: PlanAction
  existing?: ExistingStudent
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

/** Decides, for each row, whether to create a student, add a session to an
 *  existing one, or leave it alone. Never overwrites existing details: DOB,
 *  contact and parent name are only filled where the student has none. The
 *  one exception is date joined: a start date in the file that differs from
 *  the stored one is an intentional correction, flagged as correctJoined.
 *
 *  `surnameOverrides` maps a row index to a surname the user typed for that
 *  row. The row is planned under its full name ("Aarav" + "Sharma"), and the
 *  same duplicate and ambiguity checks run on the overridden names, so two
 *  rows given the same surname stay blocked as duplicates. */
export function planImport(
  rows: PebbleRow[],
  existing: ExistingStudent[],
  slot: { day: string; time: string | null } | null,
  surnameOverrides?: Record<number, string>,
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
  const seen = new Set<string>()

  return effectiveRows.map((row): RowPlan => {
    const key = nameKey(row.name)
    const fileKey = `${key}|${row.dob ?? ''}`
    if (seen.has(fileKey) || seen.has(`${key}|`) || (!row.dob && [...seen].some((k) => k.startsWith(`${key}|`)))) {
      return { row, action: 'duplicate_in_file', fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false, reason: 'Appears twice in this file' }
    }
    seen.add(fileKey)

    // A different recorded date of birth means a different child with the same name.
    let candidates = (byName.get(key) ?? []).filter((s) => !(row.dob && s.date_of_birth && s.date_of_birth !== row.dob))
    if (candidates.length > 1 && row.dob) {
      const exact = candidates.filter((s) => s.date_of_birth === row.dob)
      if (exact.length === 1) candidates = exact
    }
    if (candidates.length > 1) {
      return { row, action: 'needs_attention', fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false, reason: 'Several students here share this name' }
    }
    if (candidates.length === 0) return { row, action: 'create', fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false }

    const match = candidates[0]
    if (!match.active) {
      return { row, action: 'needs_attention', existing: match, fillDob: false, fillContact: false, fillParentName: false, fillJoined: false, correctJoined: false, reason: 'Matches an inactive student, so left alone' }
    }
    const fillDob = Boolean(row.dob && !match.date_of_birth)
    const fillContact = Boolean(contactFor(row) && !match.parent_contact)
    const fillParentName = Boolean(row.parentName && !match.parent_name)
    const fillJoined = Boolean(row.startDate && !match.date_joined)
    const correctJoined = Boolean(row.startDate && match.date_joined && row.startDate !== match.date_joined)
    const hasSlot = !slot || match.slots.some((s) => sameSlot(s, slot))
    return { row, action: hasSlot ? 'unchanged' : 'add_session', existing: match, fillDob, fillContact, fillParentName, fillJoined, correctJoined }
  })
}

/** Weekday + time for the exported session, e.g. 2026-10-20 15:15 -> Tuesday 15:15. */
export function sessionSlot(meta: PebbleMeta): { day: string; time: string | null } | null {
  return meta.date ? { day: dayName(meta.date), time: meta.time } : null
}
