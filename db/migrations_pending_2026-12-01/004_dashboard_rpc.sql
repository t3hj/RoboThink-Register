-- Dashboard RPC (review-only — NOT applied to the live database).
-- Apply in the Supabase SQL editor AFTER
-- db/migrations_pending_2026-11-30/002_dashboard_missing_outcomes_rpc.sql
-- (the 003 replacement of that function has the same signature and works
-- the same way). Safe to re-run (CREATE OR REPLACE FUNCTION).
-- The frontend keeps working without it: it tries this function first and
-- falls back to the batched reads when PostgREST reports it missing.
--
-- WHY THIS EXISTS: the dashboard used to need ~17 separate requests before
-- it could render anything (students + schedules, the pending-request count,
-- then eight batched query groups for a big centre, plus the missing-outcomes
-- RPC). On a cold first load — nothing cached, cold connections — that batch
-- took 30-45 seconds for Stanmore. This function does the same reads in
-- Postgres and returns the whole dashboard payload in one call.
--
-- WHAT IT RETURNS: one JSON object with the same pieces the dashboard's
-- batched reads return today, under the same names the frontend already
-- uses: students (with their student_schedules), pending_requests,
-- attendance (today), sessions_today, recent_lessons (top 8 completed,
-- with profile/level names), progress (student_progress rows),
-- needs_action (students_requiring_assessment_action rows),
-- feedback_outstanding, recent_attendance (14-day window), and
-- missing_outcomes (from get_missing_outcomes, full history). The frontend
-- assembles the visible dashboard from these exactly as it does from the
-- batched reads, so nothing on screen changes.
--
-- SECURITY INVOKER is deliberate, same as get_missing_outcomes: the
-- function runs as the caller, so the same RLS policies that filter the
-- frontend's table reads filter every read inside this function too. A
-- SECURITY DEFINER function would bypass centre isolation and leak other
-- centres' rows. The student_progress and
-- students_requiring_assessment_action views are read as the caller as
-- well (security_invoker views), so their rows are filtered the same way.

CREATE OR REPLACE FUNCTION public.get_dashboard_data(
  p_centre_id uuid,
  p_brand text,
  p_today date
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path TO 'public'
AS $$
  WITH scope_students AS MATERIALIZED (
    SELECT s.*
    FROM students s
    WHERE s.brand = p_brand
      AND (p_centre_id IS NULL OR s.centre_id = p_centre_id)
  ),
  student_ids AS (
    SELECT COALESCE(array_agg(id), '{}'::uuid[]) AS ids FROM scope_students
  ),
  students_json AS (
    SELECT COALESCE(jsonb_agg(
      to_jsonb(s) || jsonb_build_object(
        'student_schedules',
        COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object(
              'day_of_week', ss.day_of_week,
              'start_time', ss.start_time,
              'active', ss.active
            ) ORDER BY ss.day_of_week, ss.start_time
          )
          FROM student_schedules ss
          WHERE ss.student_id = s.id
        ), '[]'::jsonb)
      ) ORDER BY s.full_name
    ), '[]'::jsonb) AS value
    FROM scope_students s
  )
  SELECT jsonb_build_object(
    'students', (SELECT value FROM students_json),
    'pending_requests', (
      SELECT count(*)::bigint
      FROM student_requests r
      WHERE r.status = 'pending'
        AND r.brand = p_brand
        AND (p_centre_id IS NULL OR r.centre_id = p_centre_id)
    ),
    'attendance', COALESCE((
      SELECT jsonb_agg(to_jsonb(a))
      FROM attendance a
      WHERE a.date = p_today
        AND a.student_id IN (SELECT id FROM scope_students)
        AND (p_centre_id IS NULL OR a.centre_id = p_centre_id)
    ), '[]'::jsonb),
    'sessions_today', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'student_id', s.student_id,
        'outcome', s.outcome,
        'actual_lesson_id', s.actual_lesson_id,
        'project_id', s.project_id
      ))
      FROM attended_sessions s
      WHERE s.date = p_today
        AND s.student_id IN (SELECT id FROM scope_students)
        AND (p_centre_id IS NULL OR s.centre_id = p_centre_id)
    ), '[]'::jsonb),
    'recent_lessons', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(lr) || jsonb_build_object(
          'profiles', (SELECT jsonb_build_object('name', p.name) FROM profiles p WHERE p.id = lr.instructor_id),
          'levels', (SELECT jsonb_build_object('name', l.name) FROM levels l WHERE l.id = lr.level_id)
        ) ORDER BY lr.created_at DESC
      )
      FROM (
        SELECT *
        FROM lesson_records
        WHERE status = 'completed'
          AND student_id IN (SELECT id FROM scope_students)
        ORDER BY created_at DESC
        LIMIT 8
      ) lr
    ), '[]'::jsonb),
    'progress', COALESCE((
      SELECT jsonb_agg(to_jsonb(p))
      FROM student_progress p
      WHERE p.student_id IN (SELECT id FROM scope_students)
    ), '[]'::jsonb),
    'needs_action', COALESCE((
      SELECT jsonb_agg(to_jsonb(x))
      FROM students_requiring_assessment_action x
      WHERE x.student_id IN (SELECT id FROM scope_students)
    ), '[]'::jsonb),
    'feedback_outstanding', (
      SELECT count(*)::bigint
      FROM feedback_sheets f
      WHERE f.student_id IN (SELECT id FROM scope_students)
        AND f.status <> 'given'
    ),
    'recent_attendance', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'student_id', a.student_id,
        'date', a.date
      ))
      FROM attendance a
      WHERE a.student_id IN (SELECT id FROM scope_students)
        AND a.date >= p_today - 14
        AND a.date <= p_today - 1
    ), '[]'::jsonb),
    'missing_outcomes', COALESCE((
      SELECT jsonb_agg(to_jsonb(m))
      FROM get_missing_outcomes(p_centre_id, (SELECT ids FROM student_ids), p_today) m
    ), '[]'::jsonb)
  )
$$;
