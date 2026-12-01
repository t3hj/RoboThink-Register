import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'

// Verifies db/migrations_pending_2026-12-01/003_creative_week.sql:
//   - attendance.session_type gains 'creative_week', and the catch-up
//     trigger no longer sets catch_up for it (a Creative Week session
//     counts as a normal session, not an extra one);
//   - the four new tables exist with their one-per-... uniqueness rules;
//   - get_missing_outcomes skips creative_week sessions, which need no
//     lesson outcome.
const root = new URL('../../', import.meta.url)
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8')
const db = new PGlite()
await db.exec(read('db/tests/fixtures/session_history_schema.sql'))
await db.exec(`
  create table centres(id uuid primary key, brand text);
  create function is_admin() returns boolean language sql set search_path=public as $$select true$$;
  create function is_instructor() returns boolean language sql set search_path=public as $$select false$$;
  create function is_management() returns boolean language sql set search_path=public as $$select false$$;
  create function current_student_centre(uuid) returns uuid language sql set search_path=public as $$select centre_id from students where id=$1$$;
`)
await db.exec(`
  create table attendance(
    id uuid primary key default gen_random_uuid(),
    student_id uuid references students(id),
    centre_id uuid,
    date date,
    status text,
    catch_up boolean not null default false,
    session_type text not null default 'regular'
      check (session_type in ('regular','catch_up','special'))
  );
  create or replace function sync_attendance_catch_up()
   returns trigger language plpgsql set search_path to 'public' as $$
  begin
    new.catch_up := (new.session_type <> 'regular');
    return new;
  end $$;
  create trigger attendance_sync_catch_up
    before insert or update on attendance
    for each row execute function sync_attendance_catch_up();
`)
// The migration is re-runnable.
await db.exec(read('db/migrations_pending_2026-12-01/003_creative_week.sql'))
await db.exec(read('db/migrations_pending_2026-12-01/003_creative_week.sql'))

const id = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0')
const centreA = id(10)
const student1 = id(50), student2 = id(51)
const today = '2026-12-01'
const q = async (sql, args = []) => (await db.query(sql, args)).rows

await db.query(`insert into centres(id, brand) values ($1, 'robothink')`, [centreA])
await db.query('insert into students(id,current_level_id,centre_id) values($1,30,$2)', [student1, centreA])
await db.query('insert into students(id,current_level_id,centre_id) values($1,30,$2)', [student2, centreA])

const mark = (student, centre, date, status, sessionType = 'regular') =>
  q('insert into attendance(student_id,centre_id,date,status,session_type) values($1,$2,$3,$4,$5)', [student, centre, date, status, sessionType])
const session = (student, centre, date, outcome) =>
  q('insert into attended_sessions(student_id,centre_id,date,session_number,actual_lesson_id,outcome) values($1,$2,$3,1,$4,$5)',
    [student, centre, date, id(200), outcome])

// --- session_type: 'creative_week' is accepted, junk is not --------------
await mark(student1, centreA, '2026-11-30', 'Arrived', 'creative_week')
await assert.rejects(
  mark(student1, centreA, '2026-11-29', 'Arrived', 'not_a_type'),
  /check constraint|violates check constraint/,
)

// --- catch_up trigger: creative_week is a normal session ------------------
// Absent marks: the trigger still fires, and they are never missing
// outcomes, so they do not pollute the RPC assertion below.
const catchUpOf = async (student, date) =>
  (await q('select catch_up from attendance where student_id=$1 and date=$2', [student, date]))[0].catch_up
assert.equal(await catchUpOf(student1, '2026-11-30'), false)
await mark(student1, centreA, '2026-11-28', 'Absent', 'catch_up')
assert.equal(await catchUpOf(student1, '2026-11-28'), true)
await mark(student1, centreA, '2026-11-27', 'Absent', 'special')
assert.equal(await catchUpOf(student1, '2026-11-27'), true)
await mark(student1, centreA, '2026-11-26', 'Absent', 'regular')
assert.equal(await catchUpOf(student1, '2026-11-26'), false)

// --- get_missing_outcomes skips Creative Week sessions --------------------
const missing = async () =>
  q('select student_id, date from get_missing_outcomes($1, $2, $3)', [centreA, [student1, student2], today])
// A regular present mark with no session is missing.
await mark(student1, centreA, '2026-11-25', 'Arrived', 'regular')
// A Creative Week present mark with no session is NOT missing.
await mark(student2, centreA, '2026-11-25', 'Arrived', 'creative_week')
// A Creative Week mark that did link a lesson is not missing either.
await mark(student2, centreA, '2026-11-24', 'Arrived', 'creative_week')
await session(student2, centreA, '2026-11-24', 'completed')
// A regular mark with a session outcome is not missing.
await mark(student1, centreA, '2026-11-24', 'Arrived', 'regular')
await session(student1, centreA, '2026-11-24', 'completed')
assert.deepEqual(
  (await missing()).map((row) => ({ student_id: row.student_id, date: row.date.toISOString().slice(0, 10) })),
  [{ student_id: student1, date: '2026-11-25' }],
)

// --- the new tables: one-per-... uniqueness -------------------------------
const weekId = (await q(`insert into creative_weeks(start_date,end_date,theme) values('2026-11-30','2026-12-06','Big Bad Beast') returning id`))[0].id
await q('insert into creative_week_notes(creative_week_id,student_id,note) values($1,$2,$3)', [weekId, student1, 'Built a rolling beast.'])
await assert.rejects(
  q('insert into creative_week_notes(creative_week_id,student_id,note) values($1,$2,$3)', [weekId, student1, 'Again.']),
  /duplicate key|unique constraint/,
)
const vote = (level, student, voter, round) =>
  q('insert into creative_week_votes(creative_week_id,date,centre_id,level,student_id,voter_id,round) values($1,$2,$3,$4,$5,$6,$7)',
    [weekId, '2026-12-01', centreA, level, student, voter, round])
await vote('jr', student1, id(1), 1)
await assert.rejects(vote('jr', student2, id(1), 1), /duplicate key|unique constraint/)
await vote('jr', student1, id(1), 2) // the revote is a different round: allowed
await vote('jr', student1, id(2), 1) // another instructor: allowed
await q('insert into creative_week_winners(creative_week_id,date,centre_id,level,student_id,decided_by) values($1,$2,$3,$4,$5,$6)',
  [weekId, '2026-12-01', centreA, 'jr', student1, 'vote'])
await assert.rejects(
  q('insert into creative_week_winners(creative_week_id,date,centre_id,level,student_id,decided_by) values($1,$2,$3,$4,$5,$6)',
    [weekId, '2026-12-01', centreA, 'jr', student2, 'vote']),
  /duplicate key|unique constraint/,
)

console.log('creativeWeek migration: ok')
