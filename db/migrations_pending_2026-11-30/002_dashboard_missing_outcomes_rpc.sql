-- Missing-outcomes RPC for the dashboard (review-only — NOT applied to the live database).
-- Apply in the Supabase SQL editor. Safe to re-run (CREATE OR REPLACE FUNCTION).
-- Depends on the round-1 indexes (db/migrations_pending_2026-11-30/001_dashboard_performance_indexes.sql),
-- which Tehj has already applied; without them this still returns the right rows, just slower.
--
-- WHY THIS EXISTS: the dashboard's "Registers still to fill in" list used to need two
-- full-history scans (every present attendance mark + every recorded session outcome,
-- joined client-side). Those scans are what timed out, so round 1 bounded them to 90 days
-- and the list lost older missing outcomes. This function does the same join in Postgres
-- and returns only the missing rows, so the dashboard gets its full history back in one
-- call instead of paging thousands of rows.
--
-- SECURITY INVOKER is deliberate: the function runs as the caller, so the same RLS
-- policies that filter the frontend's table reads filter this join too. A SECURITY
-- DEFINER function would bypass centre isolation and leak other centres' rows.
-- Callers pass the dashboard's own student list, centre (null for All centres) and
-- today's date, exactly as the frontend scans did.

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
