import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'

// Verifies db/migrations_pending_2026-12-01/005_missing_outcomes_rls_helpers.sql:
// the consolidated can_access_centre / can_access_student return exactly
// the same booleans as the 2026-10-14 versions for every caller/centre/
// student combination that matters, and get_missing_outcomes returns
// exactly the same rows (under real RLS, as an instructor and as an admin)
// before and after the swap. The RPC function itself is not changed by
// 005 — its SQL is already the fastest measured shape — so the second
// half of this test pins that nothing about its output moves.
const root = new URL('../../', import.meta.url)
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8')
const db = new PGlite()
await db.exec(read('db/tests/fixtures/session_history_schema.sql'))

const id = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0')
const centreA = id(10), centreB = id(11), centreC = id(12) // A/B robothink, C creative_iq
const admin = id(201), instA = id(211), instAB = id(212), instCIQ = id(213), mgmt = id(214)
const ghost = id(299)
const sA = id(50), sB = id(51), sC = id(52), sNull = id(53), sMismatch = id(54), sMissing = id(59)

// The OLD helpers, copied verbatim from the repo files they came from:
// is_admin / is_instructor from db/robothink_rls.sql, is_management from
// db/migrations_applied_2026-09-15/001_add_management_role.sql, and
// current_app_brand / can_access_centre / can_access_student from
// db/migrations_pending_2026-10-14/001_brand_switch_and_student_isolation.sql.
await db.exec(`
  drop function if exists can_access_centre(uuid);
  drop function if exists can_access_student(uuid);
  alter table profiles add column if not exists active_brand text not null default 'robothink';
  alter table students add column if not exists brand text not null default 'robothink';
  create table centres(id uuid primary key, brand text not null default 'robothink');
  create table staff_centres(staff_id uuid not null, centre_id uuid not null, primary key (staff_id, centre_id));
  create table attendance(
    id uuid primary key default gen_random_uuid(),
    student_id uuid references students(id),
    centre_id uuid,
    date date,
    status text,
    session_type text not null default 'regular'
  );
  create or replace function public.is_admin() returns boolean language sql stable as $$
    select exists(select 1 from public.profiles p where p.auth_id = auth.uid()::uuid and p.role = 'admin');
  $$;
  create or replace function public.is_instructor() returns boolean language sql stable as $$
    select exists(select 1 from public.profiles p where p.auth_id = auth.uid()::uuid and p.role = 'instructor');
  $$;
  create or replace function public.is_management()
   returns boolean language sql stable security definer set search_path to 'public'
  as $$ select exists (select 1 from public.profiles p where p.auth_id = auth.uid() and p.role = 'management'); $$;
  create or replace function public.current_app_brand()
  returns text language sql stable security definer set search_path=public
  as $$ select p.active_brand from public.profiles p where p.auth_id=auth.uid() limit 1 $$;
  create or replace function public.can_access_centre(in_centre uuid)
  returns boolean language sql stable security definer set search_path=public as $$
    select in_centre is not null and exists (
      select 1 from public.centres c
      where c.id=in_centre and c.brand=public.current_app_brand()
        and (public.is_admin() or exists (
          select 1 from public.profiles p
          join public.staff_centres sc on sc.staff_id=p.id
          where p.auth_id=auth.uid() and sc.centre_id=c.id
        ))
    );
  $$;
  create or replace function public.can_access_student(in_student uuid)
  returns boolean language sql stable security definer set search_path=public
  as $$
    select coalesce((select s.brand=public.current_app_brand() and case
      when s.centre_id is null then public.is_admin()
      else public.can_access_centre(s.centre_id) end
      from public.students s where s.id=in_student), false);
  $$;
`)

await db.exec(`
  insert into centres(id, brand) values
    ('${centreA}','robothink'), ('${centreB}','robothink'), ('${centreC}','creative_iq');
  insert into profiles(id, auth_id, role, active_brand) values
    ('${admin}','${admin}','admin','robothink'),
    ('${instA}','${instA}','instructor','robothink'),
    ('${instAB}','${instAB}','instructor','robothink'),
    ('${instCIQ}','${instCIQ}','instructor','creative_iq'),
    ('${mgmt}','${mgmt}','management','robothink');
  insert into staff_centres(staff_id, centre_id) values
    ('${instA}','${centreA}'),
    ('${instAB}','${centreA}'), ('${instAB}','${centreB}'),
    ('${instCIQ}','${centreA}');
  insert into students(id,current_level_id,centre_id,brand) values
    ('${sA}',30,'${centreA}','robothink'),
    ('${sB}',30,'${centreB}','robothink'),
    ('${sC}',30,'${centreC}','creative_iq'),
    ('${sNull}',30,null,'robothink'),
    ('${sMismatch}',30,'${centreA}','creative_iq');
`)

// One caller per entry: the auth claim set for that caller, then the two
// helpers asked about every centre and every student.
const callers = [
  ['admin', admin], ['instA', instA], ['instAB', instAB], ['instCIQ', instCIQ],
  ['mgmt', mgmt], ['ghost', ghost], ['anon', ''],
]
const centres = [['A', centreA], ['B', centreB], ['C', centreC], ['null', null], ['missing', id(99)]]
const students = [['sA', sA], ['sB', sB], ['sC', sC], ['sNull', sNull], ['sMismatch', sMismatch], ['missing', sMissing]]
// Hand-computed from the access rules: admins see their brand's centres
// (and centre-less students); instructors see only assigned centres of
// their active brand; management sees nothing without an assignment;
// a caller with no profile and a signed-out caller see nothing.
const expectedCentre = {
  admin: { A: true, B: true, C: false, null: false, missing: false },
  instA: { A: true, B: false, C: false, null: false, missing: false },
  instAB: { A: true, B: true, C: false, null: false, missing: false },
  instCIQ: { A: false, B: false, C: false, null: false, missing: false },
  mgmt: { A: false, B: false, C: false, null: false, missing: false },
  ghost: { A: false, B: false, C: false, null: false, missing: false },
  anon: { A: false, B: false, C: false, null: false, missing: false },
}
const expectedStudent = {
  admin: { sA: true, sB: true, sC: false, sNull: true, sMismatch: false, missing: false },
  instA: { sA: true, sB: false, sC: false, sNull: false, sMismatch: false, missing: false },
  instAB: { sA: true, sB: true, sC: false, sNull: false, sMismatch: false, missing: false },
  instCIQ: { sA: false, sB: false, sC: false, sNull: false, sMismatch: false, missing: false },
  mgmt: { sA: false, sB: false, sC: false, sNull: false, sMismatch: false, missing: false },
  ghost: { sA: false, sB: false, sC: false, sNull: false, sMismatch: false, missing: false },
  anon: { sA: false, sB: false, sC: false, sNull: false, sMismatch: false, missing: false },
}

const q = async (sql, args = []) => (await db.query(sql, args)).rows
const asCaller = (authId) => db.query("select set_config('request.jwt.claim.sub', $1, false)", [authId])
async function runMatrix() {
  const out = {}
  for (const [name, authId] of callers) {
    await asCaller(authId)
    const centre = {}
    for (const [key, c] of centres) {
      centre[key] = (await q('select public.can_access_centre($1) as v', [c]))[0].v
    }
    const student = {}
    for (const [key, s] of students) {
      student[key] = (await q('select public.can_access_student($1) as v', [s]))[0].v
    }
    out[name] = { centre, student }
  }
  return out
}

let passed = 0
async function test(name, fn) { await fn(); passed++; console.log('PASS', name) }

await test('old helpers match the hand-computed access rules', async () => {
  const old = await runMatrix()
  for (const [name] of callers) {
    assert.deepEqual(old[name].centre, expectedCentre[name], `centre ${name}`)
    assert.deepEqual(old[name].student, expectedStudent[name], `student ${name}`)
  }
})

// ---- get_missing_outcomes under real RLS, before and after 005 ---------
const missingSql = read('db/migrations_pending_2026-12-01/003_creative_week.sql')
  .slice(read('db/migrations_pending_2026-12-01/003_creative_week.sql')
    .lastIndexOf('CREATE OR REPLACE FUNCTION public.get_missing_outcomes'))
await db.exec(missingSql)
await db.exec(`
  alter table public.attendance enable row level security;
  alter table public.attended_sessions enable row level security;
  create policy attendance_select_staff on public.attendance for select using (
    (public.is_admin() or public.is_instructor() or public.is_management())
    and public.can_access_centre(centre_id) and public.can_access_student(student_id));
  create policy attended_sessions_select on public.attended_sessions for select using (
    (public.is_admin() or public.is_instructor() or public.is_management())
    and public.can_access_centre(centre_id) and public.can_access_student(student_id));
  grant select on all tables in schema public to authenticated;
  grant usage on schema auth to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
`)
const mark = (student, centre, date, status, type = 'regular') =>
  q('insert into attendance(student_id,centre_id,date,status,session_type) values($1,$2,$3,$4,$5)',
    [student, centre, date, status, type])
const session = (student, centre, date, outcome) =>
  q(`insert into attended_sessions(student_id,centre_id,date,session_number,actual_lesson_id,outcome)
     values($1,$2,$3,1,$4,$5)`, [student, centre, date, id(200), outcome])
await mark(sA, centreA, '2026-10-28', 'Arrived') // missing
await mark(sA, centreA, '2026-10-27', 'Completed')
await session(sA, centreA, '2026-10-27', 'completed') // recorded
await mark(sA, centreA, '2026-10-26', 'Arrived')
await session(sA, centreA, '2026-10-26', null) // null outcome counts as missing
await mark(sA, centreA, '2026-10-25', 'Absent')
await mark(sA, centreA, '2026-12-02', 'Arrived') // after today
await mark(sA, centreA, '2026-10-23', 'Completed')
await session(sA, centreB, '2026-10-23', 'completed') // outcome at another centre does not count
await mark(sA, centreA, '2026-12-01', 'Arrived', 'creative_week') // excluded
await mark(sA, centreA, '2026-11-30', 'Arrived', 'creative_week')
await session(sA, centreA, '2026-11-30', 'completed') // linked lesson: recorded anyway
await mark(sB, centreB, '2026-10-28', 'Arrived') // missing, other centre
const today = '2026-12-01'
const key = (row) => `${row.student_id}/${row.date.toISOString().slice(0, 10)}/${row.centre_id}`
async function missingAs(authId, centre, students) {
  await db.exec('set role authenticated')
  await asCaller(authId)
  try {
    return (await q('select * from get_missing_outcomes($1,$2,$3)', [centre, students, today])).map(key).sort()
  } finally {
    await db.exec('reset role')
  }
}
const beforeInstructor = await missingAs(instA, centreA, [sA, sB])
const beforeAdmin = await missingAs(admin, null, [sA, sB])

await test('get_missing_outcomes returns the expected rows before the swap', async () => {
  assert.deepEqual(beforeInstructor, [
    `${sA}/2026-10-23/${centreA}`,
    `${sA}/2026-10-26/${centreA}`,
    `${sA}/2026-10-28/${centreA}`,
  ])
  assert.deepEqual(beforeAdmin, [
    `${sA}/2026-10-23/${centreA}`,
    `${sA}/2026-10-26/${centreA}`,
    `${sA}/2026-10-28/${centreA}`,
    `${sB}/2026-10-28/${centreB}`,
  ])
})

// Apply the migration under test, then re-run everything.
await db.exec(read('db/migrations_pending_2026-12-01/005_missing_outcomes_rls_helpers.sql'))

await test('new helpers return exactly the old answers on the whole matrix', async () => {
  const fresh = await runMatrix()
  for (const [name] of callers) {
    assert.deepEqual(fresh[name].centre, expectedCentre[name], `centre ${name}`)
    assert.deepEqual(fresh[name].student, expectedStudent[name], `student ${name}`)
  }
})

await test('get_missing_outcomes returns identical rows after the swap', async () => {
  assert.deepEqual(await missingAs(instA, centreA, [sA, sB]), beforeInstructor)
  assert.deepEqual(await missingAs(admin, null, [sA, sB]), beforeAdmin)
})

console.log(`rlsHelpers: ${passed} passed`)
