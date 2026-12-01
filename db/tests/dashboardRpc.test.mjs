import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'

// Verifies db/migrations_pending_2026-12-01/004_dashboard_rpc.sql:
// get_dashboard_data returns the whole dashboard payload in one call —
// the same pieces the dashboard's batched reads return today, scoped to
// the given brand and centre (or all centres when none is given).
// The views it reads are stubbed here with the same shape the dashboard
// consumes; get_missing_outcomes is the real one from 002.
const root = new URL('../../', import.meta.url)
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8')
const db = new PGlite()
await db.exec(read('db/tests/fixtures/session_history_schema.sql'))
await db.exec(`
  alter table students add column brand text;
  alter table students add column full_name text;
  alter table students add column active boolean not null default true;
  alter table students add column preferred_day text;
  alter table students add column preferred_time text;
  alter table students add column date_joined date;
  alter table students add column attendance_pattern text;
  alter table students add column fortnight_anchor date;
  alter table profiles add column name text;
  alter table levels add column name text;
  update levels set name = 'Junior Engineer' where id = 30;
  create table student_schedules(
    student_id uuid references students(id),
    day_of_week text,
    start_time text,
    active boolean not null default true
  );
  create table student_requests(
    id uuid primary key default gen_random_uuid(),
    status text,
    brand text,
    centre_id uuid
  );
  create table attendance(
    id uuid primary key default gen_random_uuid(),
    student_id uuid references students(id),
    centre_id uuid,
    date date,
    status text
  );
`)
const id = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0')
const centreA = id(10), centreB = id(11)
const student1 = id(50), student2 = id(51), student3 = id(52), student4 = id(53), student5 = id(54)
const instructor = id(1)
await db.exec(`
  create view student_progress as
    select s.id as student_id, s.full_name, 1 as current_lesson_number from students s;
  create view students_requiring_assessment_action as
    select s.id as student_id, s.full_name, 'Junior Engineer' as current_level,
      'Review' as action, null::integer as remediation_lessons_completed
    from students s where s.id = '${student2}';
`)
await db.exec(read('db/migrations_pending_2026-11-30/002_dashboard_missing_outcomes_rpc.sql'))
// The function is re-runnable.
await db.exec(read('db/migrations_pending_2026-12-01/004_dashboard_rpc.sql'))
await db.exec(read('db/migrations_pending_2026-12-01/004_dashboard_rpc.sql'))

const today = '2026-10-29'
const q = async (sql, args = []) => (await db.query(sql, args)).rows
const payload = async (centre, brand) =>
  (await q('select get_dashboard_data($1,$2,$3) as payload', [centre, brand, today]))[0].payload

await db.query(`update profiles set name = 'Ina Instructor' where id = $1`, [instructor])
const student = (sid, centre, brand, name, active) =>
  q(`insert into students(id,current_level_id,centre_id,brand,full_name,active,preferred_day,preferred_time,date_joined)
     values($1,30,$2,$3,$4,$5,'Thursday','16:00','2026-10-01')`, [sid, centre, brand, name, active])
await student(student1, centreA, 'robothink', 'Amy Adams', true)
await student(student2, centreA, 'robothink', 'Ben Brooks', true)
await student(student3, centreB, 'robothink', 'Cara Chen', true)
await student(student4, centreA, 'creative_iq', 'Dan Diaz', true)
await student(student5, centreA, 'robothink', 'Eli Evans', false)
await q(`insert into student_schedules(student_id,day_of_week,start_time,active) values($1,'Thursday','16:00',true)`, [student1])
await q(`insert into student_schedules(student_id,day_of_week,start_time,active) values($1,'Thursday','16:00',true)`, [student2])

const request = (status, brand, centre) =>
  q('insert into student_requests(status,brand,centre_id) values($1,$2,$3)', [status, brand, centre])
await request('pending', 'robothink', centreA)
await request('pending', 'robothink', centreB)
await request('pending', 'creative_iq', centreA)
await request('resolved', 'robothink', centreA)

const mark = (sid, centre, date, status) =>
  q('insert into attendance(student_id,centre_id,date,status) values($1,$2,$3,$4)', [sid, centre, date, status])
await mark(student1, centreA, '2026-10-29', 'Arrived')
await mark(student2, centreA, '2026-10-29', 'Absent')
await mark(student3, centreB, '2026-10-29', 'Arrived')
await mark(student1, centreA, '2026-10-28', 'Completed') // missing outcome
await mark(student1, centreA, '2026-10-27', 'Completed') // outcome recorded
await mark(student1, centreA, '2026-10-15', 'Arrived') // missing, inside 14-day window
await mark(student1, centreA, '2026-10-14', 'Arrived') // missing, outside the window
await mark(student2, centreA, '2026-10-20', 'Arrived') // missing, inside the window
const session = (sid, centre, date, outcome, project) =>
  q(`insert into attended_sessions(student_id,centre_id,date,session_number,actual_lesson_id,project_id,outcome)
     values($1,$2,$3,1,$4,$5,$6)`, [sid, centre, date, id(200), project, outcome])
await session(student1, centreA, '2026-10-29', 'completed', null)
await session(student2, centreA, '2026-10-29', 'not_finished', id(201))
await session(student1, centreA, '2026-10-27', 'completed', null)

const lesson = (sid, number, date, created, status) =>
  q(`insert into lesson_records(student_id,level_id,lesson_number,lesson_id,date,instructor_id,status,created_at)
     values($1,30,$2,$3,$4,$5,$6,$7)`, [sid, number, id(300), date, instructor, status, created])
await lesson(student1, 1, '2026-10-28', '2026-10-28 10:00:00+00', 'completed')
await lesson(student1, 2, '2026-10-27', '2026-10-27 10:00:00+00', 'completed')
await lesson(student2, 1, '2026-10-26', '2026-10-26 10:00:00+00', 'completed')
await lesson(student2, 2, '2026-10-25', '2026-10-25 10:00:00+00', 'not_completed')

const sheet = (sid, status) =>
  q('insert into feedback_sheets(student_id,status) values($1,$2)', [sid, status])
await sheet(student1, 'not_written')
await sheet(student1, 'given')
await sheet(student2, 'written_not_taken')

let passed = 0
async function test(name, fn) { await fn(); passed++; console.log('PASS', name) }

await test('scopes students to the brand and centre, ordered by name, with schedules', async () => {
  const p = await payload(centreA, 'robothink')
  assert.deepEqual(p.students.map((s) => s.full_name), ['Amy Adams', 'Ben Brooks', 'Eli Evans'])
  assert.deepEqual(p.students[0].student_schedules, [{ day_of_week: 'Thursday', start_time: '16:00', active: true }])
  assert.deepEqual(p.students[2].student_schedules, [])
})

await test('counts only pending requests for the brand and centre', async () => {
  assert.equal((await payload(centreA, 'robothink')).pending_requests, 1)
  assert.equal((await payload(null, 'robothink')).pending_requests, 2)
  assert.equal((await payload(centreA, 'creative_iq')).pending_requests, 1)
})

await test('returns today’s attendance and sessions for the scoped students only', async () => {
  const p = await payload(centreA, 'robothink')
  assert.deepEqual(p.attendance.map((a) => [a.student_id, a.status]), [[student1, 'Arrived'], [student2, 'Absent']])
  assert.deepEqual(p.sessions_today, [
    { student_id: student1, outcome: 'completed', actual_lesson_id: id(200), project_id: null },
    { student_id: student2, outcome: 'not_finished', actual_lesson_id: id(200), project_id: id(201) },
  ])
})

await test('returns the top 8 completed lessons, newest first, with names', async () => {
  const p = await payload(centreA, 'robothink')
  assert.deepEqual(p.recent_lessons.map((l) => l.date), ['2026-10-28', '2026-10-27', '2026-10-26'])
  for (const lesson of p.recent_lessons) {
    assert.deepEqual(lesson.profiles, { name: 'Ina Instructor' })
    assert.deepEqual(lesson.levels, { name: 'Junior Engineer' })
  }
})

await test('passes the progress and action views through for the scoped students', async () => {
  const p = await payload(centreA, 'robothink')
  assert.deepEqual(p.progress.map((row) => row.student_id), [student1, student2, student5])
  assert.deepEqual(p.needs_action, [{
    student_id: student2, full_name: 'Ben Brooks', current_level: 'Junior Engineer',
    action: 'Review', remediation_lessons_completed: null,
  }])
})

await test('counts feedback outstanding as every sheet not marked given', async () => {
  assert.equal((await payload(centreA, 'robothink')).feedback_outstanding, 2)
})

await test('returns the 14-day attendance window, yesterday back, for the scoped students', async () => {
  const p = await payload(centreA, 'robothink')
  assert.deepEqual(
    p.recent_attendance.map((a) => [a.student_id, a.date]).sort(),
    [[student1, '2026-10-15'], [student1, '2026-10-27'], [student1, '2026-10-28'], [student2, '2026-10-20']],
  )
})

await test('returns missing outcomes from get_missing_outcomes, full history', async () => {
  const p = await payload(centreA, 'robothink')
  assert.deepEqual(
    p.missing_outcomes.map((m) => [m.student_id, m.date]).sort(),
    [[student1, '2026-10-14'], [student1, '2026-10-15'], [student1, '2026-10-28'], [student2, '2026-10-20']],
  )
})

await test('returns empty lists and zero counts for an empty centre', async () => {
  const p = await payload(id(99), 'robothink')
  assert.deepEqual(p.students, [])
  assert.equal(p.pending_requests, 0)
  assert.deepEqual(p.attendance, [])
  assert.deepEqual(p.sessions_today, [])
  assert.deepEqual(p.recent_lessons, [])
  assert.deepEqual(p.progress, [])
  assert.deepEqual(p.needs_action, [])
  assert.equal(p.feedback_outstanding, 0)
  assert.deepEqual(p.recent_attendance, [])
  assert.deepEqual(p.missing_outcomes, [])
})

await test('combines centres when no centre is given, without mixing brands', async () => {
  const p = await payload(null, 'robothink')
  assert.deepEqual(p.students.map((s) => s.full_name), ['Amy Adams', 'Ben Brooks', 'Cara Chen', 'Eli Evans'])
  assert.equal((await payload(null, 'creative_iq')).students.length, 1)
})

console.log(`dashboardRpc: ${passed} passed`)
