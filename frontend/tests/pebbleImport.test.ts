import { describe, expect, it } from 'vitest'
import { cleanName, contactFor, nameKey, parsePebbleSheet, parseUkDate, planImport, sessionSlot, studentDetail, suggestMatches, suggestSubscriptionId, type ExistingStudent } from '../src/lib/pebbleImport'

// All names, numbers and emails below are invented.
const HEADERS = ['child', 'dob', 'medical', 'photo', 'attendance', 'ticket', 'customer', 'mobile', 'SEN', 'Year/Class', 'email', 'supplier_marketing_optin']
const sheet = (rows: unknown[][]): unknown[][] => [
  ['Activity Name', 'Robot Club @ Example School'],
  ['Class', 'Autumn Term 2026'],
  ['Location', 'Somewhere'],
  ['Date of session', '20/10/2026'],
  ['Time of session', '15:15'],
  ['Session Status', 'confirmed'],
  [],
  [],
  HEADERS,
  ...rows,
]
const row = (name: string, dob: string, ticket: string, mobile: string, email: string) => [name, dob, 'SECRET MEDICAL', 'YES', 'Attended', ticket, 'Parent Name', mobile, 'SECRET SEN', 'Y5', email, 'True']

describe('parsePebbleSheet', () => {
  const parsed = parsePebbleSheet(sheet([row('Ada Example ', '05/08/2016', 'Full Term Ticket', '07700900001', 'ADA.PARENT@example.com'), row('ben test', '13/04/2017', 'Full Term Ticket', '7700900002', 'not-an-email')]))

  it('reads the session details from the header block', () => {
    expect(parsed.error).toBeNull()
    expect(parsed.meta).toMatchObject({ activity: 'Robot Club @ Example School', date: '2026-10-20', time: '15:15' })
    expect(sessionSlot(parsed.meta)).toEqual({ day: 'Tuesday', time: '15:15' })
  })

  it('cleans names, dates, phones and emails', () => {
    expect(parsed.rows[0]).toMatchObject({ name: 'Ada Example', dob: '2016-08-05', mobile: '07700900001', email: 'ada.parent@example.com' })
    expect(parsed.rows[1]).toMatchObject({ name: 'Ben Test', mobile: '07700900002', email: null })
    expect(parsed.rows[1].warnings).toContain('Email not understood, skipped')
  })

  it('never carries sensitive columns through, and reports them as ignored', () => {
    expect(JSON.stringify(parsed.rows)).not.toMatch(/SECRET|Parent Name|Y5/)
    expect(parsed.ignoredColumns).toEqual(expect.arrayContaining(['medical', 'sen', 'photo', 'customer', 'supplier_marketing_optin']))
    expect(parsed.ignoredColumns).not.toContain('child')
    expect(parsed.ignoredColumns).not.toContain('dob')
  })

  it('rejects a file that is not a Pebble register', () => {
    expect(parsePebbleSheet([['a', 'b'], ['c', 'd']]).error).toMatch(/child/)
    expect(parsePebbleSheet(sheet([])).error).toMatch(/no students/)
  })

  it('skips blank rows and drops implausible birth dates', () => {
    const p = parsePebbleSheet(sheet([[], row('Cy Example', '01/01/1900', 'Full Term Ticket', '07700900003', 'cy@example.com')]))
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0].dob).toBeNull()
    expect(p.rows[0].warnings.join()).toMatch(/Date of birth/)
  })
})

describe('manager spreadsheet columns', () => {
  it('reads start dates and parent 1/2 details', () => {
    const p = parsePebbleSheet([
      ['child', 'start date', 'parent 1 name', 'parent 2 name', 'parent 1 mobile', 'parent 1 email', 'parent 2 mobile', 'parent 2 email'],
      ['Ada Example', '12/09/2024', 'Mum Example', 'Dad Example', '07700900001', 'mum@example.com', '07700900002', 'dad@example.com'],
      ['Ben Test', '2025-01-15', 'Solo Parent', '', '', '', '', ''],
    ])
    expect(p.error).toBeNull()
    expect(p.rows[0]).toMatchObject({
      startDate: '2024-09-12',
      parentName: 'Mum Example & Dad Example',
      mobile: '07700900001',
      email: 'mum@example.com',
      mobile2: '07700900002',
      email2: 'dad@example.com',
    })
    expect(contactFor(p.rows[0])).toBe('07700900001 · mum@example.com · 07700900002 · dad@example.com')
    expect(p.rows[1]).toMatchObject({ startDate: '2025-01-15', parentName: 'Solo Parent' })
    expect(contactFor(p.rows[1])).toBeNull()
  })

  it('accepts the parent name and date joined aliases', () => {
    const p = parsePebbleSheet([
      ['child', 'date joined', 'parent name', 'mobile', 'email'],
      ['Ada Example', '01/03/2024', 'Mum Example', '07700900001', 'mum@example.com'],
    ])
    expect(p.rows[0]).toMatchObject({ startDate: '2024-03-01', parentName: 'Mum Example' })
  })

  it('warns on a start date it cannot read instead of failing the file', () => {
    const p = parsePebbleSheet([
      ['child', 'start date'],
      ['Ada Example', 'not a date'],
    ])
    expect(p.error).toBeNull()
    expect(p.rows[0].startDate).toBeNull()
    expect(p.rows[0].warnings).toContain('Start date not understood, skipped')
  })

  it('combines only the parent contacts that are present', () => {
    expect(contactFor({ mobile: null, email: null, mobile2: '07700900002', email2: null })).toBe('07700900002')
    expect(contactFor({ mobile: '07700900001', email: null })).toBe('07700900001')
  })
})

describe('helpers', () => {
  it('parses UK dates strictly', () => {
    expect(parseUkDate('5/8/2016')).toBe('2016-08-05')
    expect(parseUkDate('31/02/2016')).toBeNull()
    expect(parseUkDate('2016-08-05')).toBe('2016-08-05')
    expect(parseUkDate(new Date(2016, 7, 5))).toBe('2016-08-05')
  })
  it('title-cases only names that are all upper or all lower', () => {
    expect(cleanName('sia solani shah ')).toBe('Sia Solani Shah')
    expect(cleanName('MARY-ANN O’NEIL')).toBe('Mary-Ann O’Neil')
    expect(cleanName('Aaryan Mehta-Sheth')).toBe('Aaryan Mehta-Sheth')
    expect(cleanName('McDonald')).toBe('McDonald')
  })
  it('builds a contact string and matching key', () => {
    expect(contactFor({ mobile: '07700900001', email: 'a@b.co' })).toBe('07700900001 · a@b.co')
    expect(contactFor({ mobile: null, email: null })).toBeNull()
    expect(nameKey("  Mary-Ann  O'Neil ")).toBe('mary ann o neil')
  })
  it('suggests a subscription from the ticket name', () => {
    const subs = [{ id: 1, name: 'Elite' }, { id: 2, name: 'Term Time' }]
    expect(suggestSubscriptionId('Full Term Ticket', subs)).toBe(2)
    expect(suggestSubscriptionId('Elite Monthly', subs)).toBe(1)
    expect(suggestSubscriptionId('Mystery', subs)).toBeNull()
    expect(suggestSubscriptionId(null, subs)).toBeNull()
  })
})

describe('suggestMatches', () => {
  const student = (over: Partial<ExistingStudent> & { full_name: string }): ExistingStudent => ({
    id: over.full_name, date_of_birth: null, parent_contact: null, parent_name: null, date_joined: null, active: true, slots: [], ...over,
  })
  const r = (name: string, email: string | null = null) => ({ rowNumber: 1, name, dob: null, ticket: null, mobile: null, email, mobile2: null, email2: null, parentName: null, startDate: null, warnings: [] })

  it('a parent email match outranks name similarity', () => {
    const suggestions = suggestMatches(r('Ben Test', 'mum@example.com'), [
      student({ full_name: 'Ben Tester' }),
      student({ full_name: 'Zoe Other', parent_contact: '07700900001 · mum@example.com' }),
    ])
    expect(suggestions[0].student.full_name).toBe('Zoe Other')
    expect(suggestions[0].reason).toBe('same parent email')
  })

  it('a first-name-only row suggests the full-name student', () => {
    const suggestions = suggestMatches(r('Aarav'), [student({ full_name: 'Aarav Sharma' }), student({ full_name: 'Ben Test' })])
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0].student.full_name).toBe('Aarav Sharma')
    expect(suggestions[0].reason).toBe('same first name')
  })

  it('a first name with a similar surname says so', () => {
    const suggestions = suggestMatches(r('Aarav Sharm'), [student({ full_name: 'Aarav Sharma' })])
    expect(suggestions[0].reason).toBe('same first name, similar surname')
  })

  it('a spelling variant of the first name still suggests', () => {
    const suggestions = suggestMatches(r('Arav'), [student({ full_name: 'Aarav Sharma' })])
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0].reason).toBe('similar first name')
  })

  it('returns nothing when no student looks plausible', () => {
    expect(suggestMatches(r('Zed Zebra'), [student({ full_name: 'Ada Example' }), student({ full_name: 'Ben Test' })])).toEqual([])
  })

  it('returns at most two candidates, best first', () => {
    const suggestions = suggestMatches(r('Aarav'), [
      student({ full_name: 'Aarav Sharma' }),
      student({ full_name: 'Aarav Patel' }),
      student({ full_name: 'Aarav Jones' }),
    ])
    expect(suggestions).toHaveLength(2)
  })
})

describe('studentDetail', () => {
  const student = (over: Partial<ExistingStudent> & { full_name: string }): ExistingStudent => ({
    id: over.full_name, date_of_birth: null, parent_contact: null, parent_name: null, date_joined: null, active: true, slots: [], ...over,
  })
  it('shows level, day, date of birth and parent details when known', () => {
    expect(studentDetail(student({ full_name: 'Krish Patel', current_level_id: 2, slots: [{ day: 'Monday', time: '16:00:00' }], date_of_birth: '2017-03-12', parent_name: 'Priya Patel', parent_contact: 'priya@example.com' }), 'Engineer')).toBe('[Engineer · Mon 16:00 · born 12 Mar 2017 · parent Priya Patel · priya@example.com]')
  })
  it('falls back to when they joined when nothing else is known', () => {
    expect(studentDetail(student({ full_name: 'Krish Patel', date_joined: '2023-09-04' }))).toBe('[joined 4 Sep 2023]')
  })
  it('says so plainly when there is nothing to tell them apart with', () => {
    expect(studentDetail(student({ full_name: 'Krish Patel' }))).toBe('[no details on record]')
  })
})

describe('planImport', () => {
  const slot = { day: 'Tuesday', time: '15:15' }
  const student = (over: Partial<ExistingStudent> & { full_name: string }): ExistingStudent => ({
    id: over.full_name, date_of_birth: null, parent_contact: null, parent_name: null, date_joined: null, active: true, slots: [], ...over,
  })
  const r = (name: string, dob: string | null = null) => ({ rowNumber: 1, name, dob, ticket: null, mobile: '07700900001', email: null, mobile2: null, email2: null, parentName: null, startDate: null, warnings: [] })

  it('creates students that do not exist yet', () => {
    expect(planImport([r('New Kid')], [], slot)[0].action).toBe('create')
  })

  it('adds a session to an existing student instead of duplicating them', () => {
    const plan = planImport([r('Ada Example')], [student({ full_name: 'ada  example', slots: [{ day: 'Saturday', time: '10:00:00' }] })], slot)[0]
    expect(plan.action).toBe('add_session')
    expect(plan.existing?.id).toBe('ada  example')
  })

  it('leaves an up-to-date student alone but fills missing details', () => {
    const plan = planImport([r('Ada Example', '2016-08-05')], [student({ full_name: 'Ada Example', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot)[0]
    expect(plan.action).toBe('unchanged')
    expect(plan.fillDob).toBe(true)
    expect(plan.fillContact).toBe(true)
  })

  it('never overwrites details that are already stored', () => {
    const plan = planImport([r('Ada Example', '2016-08-05')], [student({ full_name: 'Ada Example', date_of_birth: '2016-08-05', parent_contact: 'old', slots: [{ day: 'Tuesday', time: '15:15' }] })], slot)[0]
    expect(plan.fillDob).toBe(false)
    expect(plan.fillContact).toBe(false)
  })

  it('fills a missing parent name but never overwrites one', () => {
    const row = { ...r('Ada Example'), parentName: 'Mum Example' }
    const plan = planImport([row], [student({ full_name: 'Ada Example', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot)[0]
    expect(plan.action).toBe('unchanged')
    expect(plan.fillParentName).toBe(true)
    const kept = planImport([row], [student({ full_name: 'Ada Example', parent_name: 'Someone Else', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot)[0]
    expect(kept.fillParentName).toBe(false)
  })

  it('fills a missing date joined and corrects a different one', () => {
    const row = { ...r('Ada Example'), startDate: '2024-09-12' }
    const missing = planImport([row], [student({ full_name: 'Ada Example', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot)[0]
    expect(missing.fillJoined).toBe(true)
    expect(missing.correctJoined).toBe(false)
    const wrong = planImport([row], [student({ full_name: 'Ada Example', date_joined: '2026-09-01', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot)[0]
    expect(wrong.fillJoined).toBe(false)
    expect(wrong.correctJoined).toBe(true)
    const right = planImport([row], [student({ full_name: 'Ada Example', date_joined: '2024-09-12', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot)[0]
    expect(right.fillJoined).toBe(false)
    expect(right.correctJoined).toBe(false)
  })

  it('does not flag a correction when the file has no start date', () => {
    const plan = planImport([r('Ada Example')], [student({ full_name: 'Ada Example', date_joined: '2024-09-12', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot)[0]
    expect(plan.fillJoined).toBe(false)
    expect(plan.correctJoined).toBe(false)
  })

  it('treats a different birth date as a different child', () => {
    const plan = planImport([r('Sam Smith', '2015-01-01')], [student({ full_name: 'Sam Smith', date_of_birth: '2016-06-06' })], slot)[0]
    expect(plan.action).toBe('create')
  })

  it('asks for help when names are ambiguous or the match is inactive', () => {
    expect(planImport([r('Sam Smith')], [student({ full_name: 'Sam Smith', id: '1' }), student({ full_name: 'Sam Smith', id: '2' })], slot)[0].action).toBe('needs_attention')
    const shared = planImport([r('Sam Smith')], [student({ full_name: 'Sam Smith', id: '1', date_of_birth: '2016-01-01' }), student({ full_name: 'Sam Smith', id: '2', date_of_birth: '2018-06-15' })], slot)[0]
    expect(shared.candidates?.map((c) => c.id)).toEqual(['1', '2'])
    expect(planImport([r('Old Pupil')], [student({ full_name: 'Old Pupil', active: false })], slot)[0].action).toBe('needs_attention')
  })

  it('flags a child listed twice in the same file', () => {
    const plans = planImport([r('Twin Name', '2016-01-01'), r('Twin Name', '2016-01-01')], [], slot)
    expect(plans.map((p) => p.action)).toEqual(['create', 'duplicate_in_file'])
  })

  it('same name with different birth dates in one file are two children', () => {
    const plans = planImport([r('Sam Smith', '2016-01-01'), r('Sam Smith', '2015-05-05')], [], slot)
    expect(plans.map((p) => p.action)).toEqual(['create', 'create'])
  })
})

describe('planImport with surname overrides', () => {
  const slot = { day: 'Tuesday', time: '15:15' }
  const student = (over: Partial<ExistingStudent> & { full_name: string }): ExistingStudent => ({
    id: over.full_name, date_of_birth: null, parent_contact: null, parent_name: null, date_joined: null, active: true, slots: [], ...over,
  })
  const r = (name: string, dob: string | null = null) => ({ rowNumber: 1, name, dob, ticket: null, mobile: '07700900001', email: null, mobile2: null, email2: null, parentName: null, startDate: null, warnings: [] })

  it('a surname resolves a duplicate in the file to two new students', () => {
    const plans = planImport([r('Aarav'), r('Aarav')], [], slot, { 1: 'Sharma' })
    expect(plans.map((p) => p.action)).toEqual(['create', 'create'])
    expect(plans[1].row.name).toBe('Aarav Sharma')
  })

  it('the same surname on both rows stays blocked as a duplicate', () => {
    const plans = planImport([r('Aarav'), r('Aarav')], [], slot, { 0: 'Sharma', 1: 'Sharma' })
    expect(plans.map((p) => p.action)).toEqual(['create', 'duplicate_in_file'])
  })

  it('a surname that matches one existing student resolves to an update', () => {
    const plans = planImport([r('Aarav'), r('Aarav')], [student({ full_name: 'Aarav Sharma', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot, { 1: 'Sharma' })
    expect(plans[0].action).toBe('create')
    expect(plans[1].action).toBe('unchanged')
    expect(plans[1].existing?.full_name).toBe('Aarav Sharma')
    expect(plans[1].fillContact).toBe(true)
  })

  it('a surname resolves a single row to the matching student', () => {
    const plans = planImport([r('Aarav')], [student({ full_name: 'Aarav Sharma', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot, { 0: 'Sharma' })
    expect(plans[0].action).toBe('unchanged')
    expect(plans[0].existing?.full_name).toBe('Aarav Sharma')
  })

  it('a surname that still matches several students stays blocked', () => {
    const plans = planImport(
      [r('Sam')],
      [student({ full_name: 'Sam Smith', id: '1' }), student({ full_name: 'Sam Smith', id: '2' })],
      slot,
      { 0: 'Smith' },
    )
    expect(plans[0].action).toBe('needs_attention')
  })

  it('an empty surname override is ignored', () => {
    const plans = planImport([r('Aarav'), r('Aarav')], [], slot, { 1: '   ' })
    expect(plans.map((p) => p.action)).toEqual(['create', 'duplicate_in_file'])
  })

  it('title-cases a lower-case surname', () => {
    const plans = planImport([r('Aarav'), r('Aarav')], [], slot, { 1: 'sharma' })
    expect(plans[1].row.name).toBe('Aarav Sharma')
  })
})


describe('planImport with manual links', () => {
  const slot = { day: 'Tuesday', time: '15:15' }
  const student = (over: Partial<ExistingStudent> & { full_name: string }): ExistingStudent => ({
    id: over.full_name, date_of_birth: null, parent_contact: null, parent_name: null, date_joined: null, active: true, slots: [], ...over,
  })
  const r = (name: string, dob: string | null = null) => ({ rowNumber: 1, name, dob, ticket: null, mobile: '07700900001', email: null, mobile2: null, email2: null, parentName: null, startDate: null, warnings: [] })

  it('a linked create becomes an update with fills and a date correction', () => {
    const row = { ...r('Aarav'), parentName: 'Mum Example', startDate: '2024-09-12' }
    const plan = planImport([row], [student({ full_name: 'Aarav Sharma', id: 'sharma', date_joined: '2026-09-01', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot, undefined, { 0: 'sharma' })[0]
    expect(plan.action).toBe('unchanged')
    expect(plan.existing?.id).toBe('sharma')
    expect(plan.fillContact).toBe(true)
    expect(plan.fillParentName).toBe(true)
    expect(plan.fillJoined).toBe(false)
    expect(plan.correctJoined).toBe(true)
  })

  it('a linked row without the session is planned to add one', () => {
    const plan = planImport([r('Aarav')], [student({ full_name: 'Aarav Sharma', id: 'sharma', slots: [{ day: 'Saturday', time: '10:00:00' }] })], slot, undefined, { 0: 'sharma' })[0]
    expect(plan.action).toBe('add_session')
    expect(plan.existing?.id).toBe('sharma')
  })

  it('unlinking returns the row to a create', () => {
    const plans = planImport([r('Aarav')], [student({ full_name: 'Aarav Sharma', id: 'sharma' })], slot)
    expect(plans[0].action).toBe('create')
  })

  it('a link to an inactive student is left alone', () => {
    const plan = planImport([r('Aarav')], [student({ full_name: 'Aarav Sharma', id: 'sharma', active: false })], slot, undefined, { 0: 'sharma' })[0]
    expect(plan.action).toBe('needs_attention')
    expect(plan.existing?.id).toBe('sharma')
  })

  it('a link to an unknown id falls back to normal planning', () => {
    const plan = planImport([r('Aarav')], [student({ full_name: 'Aarav Sharma', id: 'sharma' })], slot, undefined, { 0: 'gone' })[0]
    expect(plan.action).toBe('create')
  })

  it('a linked row still counts as seen, so a later identical row is a duplicate', () => {
    const plans = planImport([r('Aarav'), r('Aarav')], [student({ full_name: 'Aarav Sharma', id: 'sharma', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot, undefined, { 0: 'sharma' })
    expect(plans.map((p) => p.action)).toEqual(['unchanged', 'duplicate_in_file'])
  })
})

describe('planImport with changed matches', () => {
  const slot = { day: 'Tuesday', time: '15:15' }
  const student = (over: Partial<ExistingStudent> & { full_name: string }): ExistingStudent => ({
    id: over.full_name, date_of_birth: null, parent_contact: null, parent_name: null, date_joined: null, active: true, slots: [], ...over,
  })
  const r = (name: string, dob: string | null = null) => ({ rowNumber: 1, name, dob, ticket: null, mobile: '07700900001', email: null, mobile2: null, email2: null, parentName: null, startDate: null, warnings: [] })

  it('a manual link overrides a name match to a different student', () => {
    const row = { ...r('Krish Patel'), parentName: 'Mum Example', startDate: '2024-09-12' }
    const existingStudents = [
      student({ full_name: 'Krish Patel', id: 'patel', date_joined: '2024-09-12', slots: [{ day: 'Tuesday', time: '15:15:00' }] }),
      student({ full_name: 'Krish Sharma', id: 'sharma', date_joined: '2026-09-01', slots: [{ day: 'Tuesday', time: '15:15:00' }] }),
    ]
    const plan = planImport([row], existingStudents, slot, undefined, { 0: 'sharma' })[0]
    expect(plan.action).toBe('unchanged')
    expect(plan.existing?.id).toBe('sharma')
    expect(plan.fillParentName).toBe(true)
    expect(plan.correctJoined).toBe(true)
  })

  it('force-create turns a matched row into a create', () => {
    const plan = planImport([r('Krish Patel')], [student({ full_name: 'Krish Patel', id: 'patel', slots: [{ day: 'Tuesday', time: '15:15:00' }] })], slot, undefined, undefined, new Set([0]))[0]
    expect(plan.action).toBe('create')
    expect(plan.existing).toBeUndefined()
  })

  it('force-create uses the surname-overridden name', () => {
    const plan = planImport([r('Krish')], [student({ full_name: 'Krish Patel', id: 'patel' })], slot, { 0: 'Patel' }, undefined, new Set([0]))[0]
    expect(plan.action).toBe('create')
    expect(plan.row.name).toBe('Krish Patel')
  })

  it('a forced-create row still counts as seen, so a later identical row is a duplicate', () => {
    const plans = planImport([r('Krish Patel'), r('Krish Patel')], [student({ full_name: 'Krish Patel', id: 'patel' })], slot, undefined, undefined, new Set([0]))
    expect(plans.map((p) => p.action)).toEqual(['create', 'duplicate_in_file'])
  })

  it('removing the override returns the row to its name match', () => {
    const row = r('Krish Patel')
    const existingStudents = [student({ full_name: 'Krish Patel', id: 'patel', slots: [{ day: 'Tuesday', time: '15:15:00' }] })]
    expect(planImport([row], existingStudents, slot, undefined, { 0: 'gone' })[0].action).toBe('unchanged')
    expect(planImport([row], existingStudents, slot, undefined, undefined, new Set([0]))[0].action).toBe('create')
    expect(planImport([row], existingStudents, slot)[0].action).toBe('unchanged')
    expect(planImport([row], existingStudents, slot)[0].existing?.id).toBe('patel')
  })
})

describe('Pebble export variations', () => {
  it('finds the child column after booking reference columns', () => {
    const p = parsePebbleSheet([
      ['Booking reference', 'Child name', 'Date of birth', 'Email'],
      ['ABC123', 'Ada Example', '05/08/2016', 'parent@example.com'],
    ])
    expect(p.error).toBeNull()
    expect(p.rows[0]).toMatchObject({ name: 'Ada Example', dob: '2016-08-05' })
  })

  it.each([
    [0.625, '15:00'],
    [new Date('1899-12-30T15:15:00Z'), '15:15'],
    ['3:15 pm', '15:15'],
    ['12:00 am', '00:00'],
  ])('reads Excel and twelve-hour session time %s', (input, expected) => {
    expect(parsePebbleSheet([['Time of session', input], ['child'], ['Ada Example']]).meta.time).toBe(expected)
  })

  it('does not create a duplicate when the first occurrence has no DOB', () => {
    const rows = parsePebbleSheet([['child', 'dob'], ['Ada Example'], ['Ada Example', '05/08/2016']]).rows
    expect(planImport(rows, [], { day: 'Tuesday', time: '15:15' }).map(p => p.action)).toEqual(['create', 'duplicate_in_file'])
  })
})


describe('configurable Pebble export fields', () => {
  const optional = [
    ['Date of birth', '05/08/2016', 'dob', '2016-08-05'],
    ['Customer mobile', '07700900001', 'mobile', '07700900001'],
    ['Ticket', 'Full Term Ticket', 'ticket', 'Full Term Ticket'],
    ['Customer email', 'PARENT@example.com', 'email', 'parent@example.com'],
  ]
  it.each(Array.from({ length: 16 }, (_, i) => i))('accepts optional field selection %i in any order', (mask) => {
    const selected = optional.filter((_, i) => mask & (1 << i)).reverse()
    const p = parsePebbleSheet([
      ['Medical', ...selected.map(f => f[0]), 'Child name', 'Customer name', 'Photo consent', 'Attendance', 'Check-in time', 'Check-out time', 'Add-Ons', 'Notes', 'Custom booking question'],
      ['PRIVATE MEDICAL', ...selected.map(f => f[1]), 'Ada Example', 'PRIVATE CUSTOMER', 'PRIVATE PHOTO', 'PRIVATE ATTENDANCE', 'PRIVATE IN', 'PRIVATE OUT', 'PRIVATE ADDON', 'PRIVATE NOTES', 'PRIVATE ANSWER'],
    ])
    expect(p.error).toBeNull()
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0].name).toBe('Ada Example')
    optional.forEach((f, i) => expect(p.rows[0][f[2] as 'dob' | 'mobile' | 'ticket' | 'email']).toBe(mask & (1 << i) ? f[3] : null))
    expect(JSON.stringify(p)).not.toContain('PRIVATE')
  })
  it('never treats customer names as children', () => {
    expect(parsePebbleSheet([['Customer name', 'Customer mobile'], ['Parent Example', '07700900001']]).error).toMatch(/child-name/)
  })
  it('normalises header whitespace, casing and separators', () => {
    const p = parsePebbleSheet([[' CHILD NAME ', 'Customer_mobile', 'DATE OF BIRTH:'], ['Ada Example', '07700900001', '05/08/2016']])
    expect(p.rows[0]).toMatchObject({ name: 'Ada Example', mobile: '07700900001', dob: '2016-08-05' })
  })
})


describe('session time formats', () => {
  it.each([
    ['3:30pm', '15:30'], ['3:30 PM', '15:30'], ['12:00am', '00:00'],
    ['12:00PM', '12:00'], ['9:05am', '09:05'], ['15:30', '15:30'], ['15:30:00', '15:30'], ['3:30:00pm', '15:30'], ['3:30:75', null],
    ['3:30pm - 5:00pm', '15:30'], ['25:00', null], ['3:75pm', null],
    ['13:30pm', null], ['3:300', null], ['3:30potato', null],
  ])('%s parses as %s', (value, expected) => {
    expect(parsePebbleSheet([['Time of session', value], ['Child'], ['Synthetic Student']]).meta.time).toBe(expected)
  })
})
