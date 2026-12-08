-- Camp make-up sessions (review-only — NOT applied to the live database).
-- Apply in the Supabase SQL editor AFTER
-- db/migrations_pending_2026-12-01/003_creative_week.sql
-- (it replaces the session_type CHECK and the sync_attendance_catch_up
-- trigger that file sets; applying this file first and 003 afterwards
-- would drop the camp types from the CHECK again).
-- Safe to re-run: the CHECK is dropped by lookup first, and the trigger
-- function and get_missing_outcomes are CREATE OR REPLACE.
--
-- WHY THIS EXISTS: a student who misses a class can make it up at camp —
-- one missed class is half a camp session, two missed classes are a full
-- day at camp. Until now the only extra session types were catch_up and
-- special, and the attendance classifier pairs each extra session with
-- exactly one absence, so a full camp day could only ever cover one miss.
-- These two session types let staff record camp attendance for a student
-- and have it cover the right number of absences (see the classifier in
-- frontend/src/lib/attendanceStats.ts).
--
-- WHAT IT CHANGES:
--   1. attendance.session_type gains 'camp_full' and 'camp_half'.
--   2. The sync_attendance_catch_up trigger sets catch_up for camp rows
--      too — a camp session is an extra session, so it pairs with absences
--      and shows in the catch-up lists. Creative Week still does not set
--      catch_up: it counts as a normal session.
--   3. get_missing_outcomes excludes camp sessions as well as Creative
--      Week ones: a camp day has no lesson outcome, so it must never
--      appear in "Registers still to fill in".

-- ------------------------------------------------- 1. session_type ---------
-- The CHECK was created inline in
-- db/migrations_applied_2026-09-15/003_attendance_session_type_and_term_time_followups.sql,
-- so its name is the auto-generated attendance_session_type_check — but look
-- it up instead of assuming, so a re-run (or a drifted live name) still works.
DO $$
DECLARE
  cname text;
BEGIN
  SELECT conname INTO cname
  FROM pg_constraint
  WHERE conrelid = 'public.attendance'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%session_type%';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.attendance DROP CONSTRAINT %I', cname);
  END IF;
END $$;

ALTER TABLE public.attendance
  ADD CONSTRAINT attendance_session_type_check
  CHECK (session_type IN ('regular', 'catch_up', 'special', 'creative_week', 'camp_full', 'camp_half'));

-- A camp session is an extra session: it must set catch_up, like catch_up
-- and special do. A Creative Week session is a normal session and still
-- must not.
CREATE OR REPLACE FUNCTION public.sync_attendance_catch_up()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  NEW.catch_up := (NEW.session_type IN ('catch_up', 'special', 'camp_full', 'camp_half'));
  RETURN NEW;
END $$;

-- ------------------------------ 2. missing outcomes: skip camp sessions --
-- Same function as
-- db/migrations_pending_2026-12-01/003_creative_week.sql,
-- plus the camp exclusion: a camp day has no lesson outcome to record.
CREATE OR REPLACE FUNCTION public.get_missing_outcomes(
  p_centre_id uuid,
  p_student_ids uuid[],
  p_today date
)
RETURNS TABLE (centre_id uuid, student_id uuid, date date)
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path TO 'public'
AS $$
  SELECT a.centre_id, a.student_id, a.date
  FROM attendance a
  WHERE a.student_id = ANY (p_student_ids)
    AND a.status IN ('Arrived', 'Completed')
    AND a.date <= p_today
    AND (p_centre_id IS NULL OR a.centre_id = p_centre_id)
    AND a.session_type NOT IN ('creative_week', 'camp_full', 'camp_half')
    AND NOT EXISTS (
      SELECT 1
      FROM attended_sessions s
      WHERE s.centre_id = a.centre_id
        AND s.student_id = a.student_id
        AND s.date = a.date
        AND s.outcome IS NOT NULL
    )
  ORDER BY a.date DESC, a.student_id
$$;
