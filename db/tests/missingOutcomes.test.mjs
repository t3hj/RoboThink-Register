import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'

// Verifies db/migrations_pending_2026-11-30/002_dashboard_missing_outcomes_rpc.sql
// against the same rules the dashboard's client-side join used: a present
// attendance mark (Arrived/Completed, on or before today) with no recorded
// session outcome for the same centre + student + date is missing.
const root = new URL('../../', import.meta.url)
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8')
const db = new PGlite()
await db.exec(read('db/tests/fixtures/session_history_schema.sql'))
await db.exec(`
  create table attendance(
    id uuid primary key default gen_random_uuid(),
    student_id uuid references students(id),
    centre_id uuid,
    date date,
    status text
  );
`)
await db.exec(read('db/migrations_pending_2026-11-30/002_dashboard_missing_outcomes_rpc.sql'))
// The function is re-runnable.
await db.exec(read('db/migrations_pending_2026-11-30/002_dashboard_missing_outcomes_rpc.sql'))

const id = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0')
const centreA = id(10), centreB = id(11)
const student1 = id(50), student2 = id(51)
const today = '2026-10-29'
const q = async (sql, args = []) => (await db.query(sql, args)).rows

await db.query('insert into students(id,current_level_id,centre_id) values($1,30,$2)', [student1, centreA])
await db.query('insert into students(id,current_level_id,centre_id) values($1,30,$2)', [student2, centreA])

const mark = (student, centre, date, status) =>
  q('insert into attendance(student_id,centre_id,date,status) values($1,$2,$3,$4)', [student, centre, date, status])
const session = (student, centre, date, outcome) =>
  q('insert into attended_sessions(student_id,centre_id,date,session_number,actual_lesson_id,outcome) values($1,$2,$3,1,$4,$5)',
    [student, centre, date, id(200), outcome])

await mark(student1, centreA, '2026-10-28', 'Arrived') // missing: no session
await mark(student1, centreA, '2026-10-27', 'Completed')
await session(student1, centreA, '2026-10-27', 'completed') // outcome recorded
await mark(student1, centreA, '2026-10-26', 'Arrived')
await session(student1, centreA, '2026-10-26', null) // outcome null counts as missing
await mark(student1, centreA, '2026-10-25', 'Absent')
await mark(student1, centreA, '2026-10-24', 'Not Arrived')
await mark(student1, centreA, '2026-10-30', 'Arrived') // after today
await mark(student1, centreA, '2026-10-23', 'Completed')
await session(student1, centreB, '2026-10-23', 'completed') // outcome at another centre does not count
await mark(student2, centreA, '2026-10-28', 'Arrived') // missing, second student
await mark(student1, centreB, '2026-10-28', 'Arrived') // missing, other centre

const key = (row) => `${row.student_id}/${row.date.toISOString().slice(0, 10)}/${row.centre_id}`
const missing = async (centre, students) =>
  (await q('select * from get_missing_outcomes($1,$2,$3)', [centre, students, today])).map(key).sort()

let passed = 0
async function test(name, fn) { await fn(); passed++; console.log('PASS', name) }

await test('returns every missing outcome across centres when no centre is given', async () => {
  assert.deepEqual(await missing(null, [student1, student2]), [
    `${student1}/2026-10-23/${centreA}`,
    `${student1}/2026-10-26/${centreA}`,
    `${student1}/2026-10-28/${centreA}`,
    `${student1}/2026-10-28/${centreB}`,
    `${student2}/2026-10-28/${centreA}`,
  ])
})

await test('scopes to one centre when a centre is given', async () => {
  assert.deepEqual(await missing(centreA, [student1, student2]), [
    `${student1}/2026-10-23/${centreA}`,
    `${student1}/2026-10-26/${centreA}`,
    `${student1}/2026-10-28/${centreA}`,
    `${student2}/2026-10-28/${centreA}`,
  ])
})

await test('scopes to the given students only', async () => {
  assert.deepEqual(await missing(centreA, [student1]), [
    `${student1}/2026-10-23/${centreA}`,
    `${student1}/2026-10-26/${centreA}`,
    `${student1}/2026-10-28/${centreA}`,
  ])
})

await test('returns nothing for an empty student list', async () => {
  assert.deepEqual(await missing(null, []), [])
})

console.log(`missingOutcomes: ${passed} passed`)
