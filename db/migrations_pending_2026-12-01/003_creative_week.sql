-- Creative Week (review-only — NOT applied to the live database).
-- Apply in the Supabase SQL editor AFTER
-- db/migrations_pending_2026-11-30/002_dashboard_missing_outcomes_rpc.sql
-- (it replaces the get_missing_outcomes function that file created).
-- Safe to re-run: every object is created IF NOT EXISTS / CREATE OR REPLACE /
-- DROP POLICY IF EXISTS first.
--
-- WHY THIS EXISTS: Creative Week is a themed week (Monday to Sunday) at the
-- start of each month, set up in advance by an admin, RoboThink only. During
-- the week instructors mark sessions as Creative Week instead of a normal
-- lesson; the next-lesson pointer does not move unless the instructor also
-- records a lesson the build completed. Daily winners are decided by
-- instructor vote, majority wins, per centre per day — one winner per level
-- (Junior Engineers, Engineers, Advanced Engineers, Coding), at least three
-- a day. Votes stay anonymous until the day's winners are finalised.
--
-- WHAT IT CHANGES:
--   1. attendance.session_type gains 'creative_week', and the
--      sync_attendance_catch_up trigger no longer sets catch_up for it —
--      a Creative Week session counts as a normal session, not an extra one.
--   2. Four new tables: creative_weeks, creative_week_notes,
--      creative_week_votes, creative_week_winners (RLS below).
--   3. get_missing_outcomes excludes creative_week sessions: a Creative
--      Week session needs no lesson outcome, so it must never appear in
--      "Registers still to fill in". (A Creative Week session that DID link
--      a lesson already has an attended_sessions outcome row, so the two
--      rules coincide — excluding the session_type is enough.)
--
-- Weeks are RoboThink-only by app gating (the Creative Week page and nav
-- only render for the RoboThink brand), not by a column — there is no
-- separate week per centre, and no Creative IQ week.
--
-- SECURITY: the same centre-scoping pattern as attendance/attended_sessions.
-- can_access_centre / can_access_student are SECURITY DEFINER helpers, so
-- the same RLS that filters the frontend's table reads filters these tables
-- too. Votes carry voter_id so an instructor can only ever cast (and
-- change) their own vote; winners are written when a day is finalised.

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
  CHECK (session_type IN ('regular', 'catch_up', 'special', 'creative_week'));

-- A Creative Week session is a normal session: it must NOT set catch_up.
-- Before this change the trigger set catch_up for every non-regular type,
-- which would have made Creative Week sessions count as extra/make-up
-- sessions in attendanceStats and Management analytics.
CREATE OR REPLACE FUNCTION public.sync_attendance_catch_up()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  NEW.catch_up := (NEW.session_type IN ('catch_up', 'special'));
  RETURN NEW;
END $$;

-- ------------------------------------------------- 2. creative_weeks ------
CREATE TABLE IF NOT EXISTS public.creative_weeks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  start_date date NOT NULL,
  end_date date NOT NULL,
  theme text NOT NULL,
  created_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_weeks_dates_check CHECK (start_date <= end_date)
);
CREATE INDEX IF NOT EXISTS creative_weeks_dates_idx
  ON public.creative_weeks(start_date, end_date);

ALTER TABLE public.creative_weeks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS creative_weeks_select ON public.creative_weeks;
CREATE POLICY creative_weeks_select ON public.creative_weeks
  FOR SELECT
  USING (public.is_admin() OR public.is_instructor() OR public.is_management());
DROP POLICY IF EXISTS creative_weeks_admin_write ON public.creative_weeks;
CREATE POLICY creative_weeks_admin_write ON public.creative_weeks
  FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.creative_weeks TO authenticated;
GRANT SELECT ON public.creative_weeks TO service_role;

-- ------------------------------------------- 3. creative_week_notes ------
-- One free-text note per student per Creative Week — for parent meetings,
-- assessments, and building on the work at the next Creative Week.
CREATE TABLE IF NOT EXISTS public.creative_week_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_week_id uuid NOT NULL REFERENCES public.creative_weeks(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  note text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_week_notes_one_per_student UNIQUE (creative_week_id, student_id)
);
CREATE INDEX IF NOT EXISTS creative_week_notes_week_student_idx
  ON public.creative_week_notes(creative_week_id, student_id);

ALTER TABLE public.creative_week_notes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS creative_week_notes_select ON public.creative_week_notes;
CREATE POLICY creative_week_notes_select ON public.creative_week_notes
  FOR SELECT
  USING (
    (public.is_admin() OR public.is_instructor() OR public.is_management())
    AND public.can_access_student(student_id)
  );
DROP POLICY IF EXISTS creative_week_notes_write ON public.creative_week_notes;
CREATE POLICY creative_week_notes_write ON public.creative_week_notes
  FOR INSERT
  WITH CHECK (
    (public.is_admin() OR public.is_instructor())
    AND public.can_access_student(student_id)
    AND (
      public.is_admin()
      OR updated_by = (SELECT id FROM public.profiles WHERE auth_id = auth.uid()::uuid)
    )
  );
DROP POLICY IF EXISTS creative_week_notes_update ON public.creative_week_notes;
CREATE POLICY creative_week_notes_update ON public.creative_week_notes
  FOR UPDATE
  USING (
    (public.is_admin() OR public.is_instructor())
    AND public.can_access_student(student_id)
  )
  WITH CHECK (
    (public.is_admin() OR public.is_instructor())
    AND public.can_access_student(student_id)
    AND (
      public.is_admin()
      OR updated_by = (SELECT id FROM public.profiles WHERE auth_id = auth.uid()::uuid)
    )
  );
DROP POLICY IF EXISTS creative_week_notes_delete_admin ON public.creative_week_notes;
CREATE POLICY creative_week_notes_delete_admin ON public.creative_week_notes
  FOR DELETE
  USING (public.is_admin());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.creative_week_notes TO authenticated;
GRANT SELECT ON public.creative_week_notes TO service_role;

-- ------------------------------------------- 4. creative_week_votes ------
-- One instructor's nomination for one level on one day. Round 1 is the
-- first vote; round 2 is the revote amongst only the tied candidates when
-- round 1 ties. The UNIQUE constraint is the one-vote-per-instructor rule:
-- the frontend upserts on these columns, so changing a vote updates the
-- same row instead of adding a second one.
CREATE TABLE IF NOT EXISTS public.creative_week_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_week_id uuid NOT NULL REFERENCES public.creative_weeks(id) ON DELETE CASCADE,
  date date NOT NULL,
  centre_id uuid NOT NULL REFERENCES public.centres(id),
  level text NOT NULL CHECK (level IN ('jr', 'eng', 'adv', 'coding')),
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  voter_id uuid REFERENCES public.profiles(id),
  round smallint NOT NULL DEFAULT 1 CHECK (round IN (1, 2)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_week_votes_one_per_voter
    UNIQUE (creative_week_id, date, centre_id, level, voter_id, round)
);
CREATE INDEX IF NOT EXISTS creative_week_votes_day_idx
  ON public.creative_week_votes(creative_week_id, date, centre_id);

ALTER TABLE public.creative_week_votes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS creative_week_votes_select ON public.creative_week_votes;
CREATE POLICY creative_week_votes_select ON public.creative_week_votes
  FOR SELECT
  USING (
    (public.is_admin() OR public.is_instructor() OR public.is_management())
    AND public.can_access_centre(centre_id)
  );
DROP POLICY IF EXISTS creative_week_votes_insert ON public.creative_week_votes;
CREATE POLICY creative_week_votes_insert ON public.creative_week_votes
  FOR INSERT
  WITH CHECK (
    (public.is_admin() OR public.is_instructor())
    AND public.can_access_centre(centre_id)
    AND (
      public.is_admin()
      OR centre_id = public.current_student_centre(student_id)
    )
    AND (
      public.is_admin()
      OR voter_id = (SELECT id FROM public.profiles WHERE auth_id = auth.uid()::uuid)
    )
  );
DROP POLICY IF EXISTS creative_week_votes_update_own ON public.creative_week_votes;
CREATE POLICY creative_week_votes_update_own ON public.creative_week_votes
  FOR UPDATE
  USING (
    (public.is_admin() OR public.is_instructor())
    AND public.can_access_centre(centre_id)
    AND (
      public.is_admin()
      OR voter_id = (SELECT id FROM public.profiles WHERE auth_id = auth.uid()::uuid)
    )
  )
  WITH CHECK (
    (public.is_admin() OR public.is_instructor())
    AND public.can_access_centre(centre_id)
    AND (
      public.is_admin()
      OR voter_id = (SELECT id FROM public.profiles WHERE auth_id = auth.uid()::uuid)
    )
  );
DROP POLICY IF EXISTS creative_week_votes_delete_admin ON public.creative_week_votes;
CREATE POLICY creative_week_votes_delete_admin ON public.creative_week_votes
  FOR DELETE
  USING (public.is_admin());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.creative_week_votes TO authenticated;
GRANT SELECT ON public.creative_week_votes TO service_role;

-- ----------------------------------------- 5. creative_week_winners ------
-- A finalised winner for one level on one day. Rows are written when the
-- day's winners are finalised — before that, winners are derived from the
-- votes. decided_by records how the level was settled: outright majority
-- ('vote'), revote amongst tied candidates ('revote'), or admin choice
-- after the revote also tied ('admin').
CREATE TABLE IF NOT EXISTS public.creative_week_winners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_week_id uuid NOT NULL REFERENCES public.creative_weeks(id) ON DELETE CASCADE,
  date date NOT NULL,
  centre_id uuid NOT NULL REFERENCES public.centres(id),
  level text NOT NULL CHECK (level IN ('jr', 'eng', 'adv', 'coding')),
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  decided_by text NOT NULL CHECK (decided_by IN ('vote', 'revote', 'admin')),
  finalised_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_week_winners_one_per_level
    UNIQUE (creative_week_id, date, centre_id, level)
);
CREATE INDEX IF NOT EXISTS creative_week_winners_day_idx
  ON public.creative_week_winners(creative_week_id, date, centre_id);

ALTER TABLE public.creative_week_winners ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS creative_week_winners_select ON public.creative_week_winners;
CREATE POLICY creative_week_winners_select ON public.creative_week_winners
  FOR SELECT
  USING (
    (public.is_admin() OR public.is_instructor() OR public.is_management())
    AND public.can_access_centre(centre_id)
  );
DROP POLICY IF EXISTS creative_week_winners_write ON public.creative_week_winners;
CREATE POLICY creative_week_winners_write ON public.creative_week_winners
  FOR ALL
  USING (
    (public.is_admin() OR public.is_instructor())
    AND public.can_access_centre(centre_id)
  )
  WITH CHECK (
    (public.is_admin() OR public.is_instructor())
    AND public.can_access_centre(centre_id)
    AND (
      public.is_admin()
      OR centre_id = public.current_student_centre(student_id)
    )
  );
GRANT SELECT, INSERT, UPDATE, DELETE ON public.creative_week_winners TO authenticated;
GRANT SELECT ON public.creative_week_winners TO service_role;

-- ------------------------------ 6. missing outcomes: skip Creative Week --
-- Same function as
-- db/migrations_pending_2026-11-30/002_dashboard_missing_outcomes_rpc.sql,
-- plus one line: a Creative Week session never needs a lesson outcome.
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
    AND a.session_type <> 'creative_week'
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
