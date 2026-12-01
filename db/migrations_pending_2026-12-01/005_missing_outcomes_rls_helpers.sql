-- Missing-outcomes RPC speed: consolidate the RLS helpers (review-only —
-- NOT applied to the live database). Apply in the Supabase SQL editor.
-- Safe to re-run (CREATE OR REPLACE FUNCTION only; grants and ownership
-- are left exactly as they are).
--
-- BEFORE APPLYING, VERIFY THE LIVE HELPERS MATCH THE REPO. The repo's db/
-- has drifted from the live schema before, and this file replaces two
-- security-critical helpers. In the Supabase SQL editor, run
--   select pg_get_functiondef('public.can_access_centre(uuid)'::regprocedure);
--   select pg_get_functiondef('public.can_access_student(uuid)'::regprocedure);
-- and compare the bodies with the ORIGINAL versions quoted in the comments
-- below (taken from db/migrations_pending_2026-10-14/
-- 001_brand_switch_and_student_isolation.sql). If live differs from the
-- repo versions, STOP and reconcile first — do not apply this file blind.
--
-- WHY THIS EXISTS: the get_missing_outcomes RPC (002, replaced in 003) is
-- the slowest query per call in Query Performance — 22 calls in 24h, mean
-- 9.8s. Measured in PGlite at live scale (131 students, 1,632 attendance
-- rows, 1,204 sessions, real RLS policies, as an instructor and as an
-- admin), the function's own join is already the fastest shape available:
-- a bitmap/index scan on attendance plus a nested-loop anti-join probing
-- attended_sessions through idx_attended_sessions_centre_date. Rewriting
-- the anti-join made it slower, not faster — a MATERIALIZED recorded set
-- (+24% instructor / +26% admin) and EXCEPT (+27% / ~0%) both force a
-- full RLS-filtered scan of attended_sessions, where the correlated
-- NOT EXISTS only ever probes the 0–2 rows that can match. New covering
-- and partial indexes measured no improvement either, so none are added.
--
-- The cost is the RLS policy evaluation itself. One dashboard call pays
-- roughly 3,000 helper invocations as an instructor (about 8,000 as an
-- admin across all centres), because every attendance row and every
-- probed session row is checked by can_access_centre AND
-- can_access_student — and each of those runs two or three nested helper
-- queries of its own (current_app_brand, is_admin, and the staff_centres
-- EXISTS). Consolidating each helper into a single query — one profiles
-- lookup, one centres lookup, one staff_centres lookup — cuts the
-- function to about 240ms from 380ms as an instructor (–35%) and about
-- 435ms from 500ms as an admin (–12%) in the same reproduction, with the
-- returned rows identical. It also speeds up every other RLS-filtered
-- read in the app, since the same two helpers back all the policies.
--
-- WHAT CHANGES: only the bodies of can_access_centre(uuid) and
-- can_access_student(uuid). Same signatures, same SECURITY DEFINER and
-- STABLE, same grants, same results on every input. The
-- get_missing_outcomes function itself is NOT changed — its SQL is
-- already the fastest measured form — and neither is student_progress.
--
-- EQUIVALENCE (also proved by db/tests/rlsHelpers.test.mjs):
--
-- can_access_centre, ORIGINAL (2026-10-14/001):
--   in_centre IS NOT NULL AND EXISTS (
--     SELECT 1 FROM centres c
--     WHERE c.id = in_centre AND c.brand = current_app_brand()
--       AND (is_admin() OR EXISTS (
--         SELECT 1 FROM profiles p
--         JOIN staff_centres sc ON sc.staff_id = p.id
--         WHERE p.auth_id = auth.uid() AND sc.centre_id = c.id)))
-- NEW: the same three facts in one query — the caller's profile row
-- (auth_id = auth.uid()), the centre row (id = in_centre and brand =
-- the profile's active_brand, which is exactly what current_app_brand()
-- returns), and (role = 'admin' OR a staff_centres row for that centre).
-- A caller with no profile matches no profiles row, so the result is
-- false, exactly as the original's NULL brand made it false.
--
-- can_access_student, ORIGINAL (2026-10-14/001):
--   COALESCE((SELECT s.brand = current_app_brand() AND CASE
--     WHEN s.centre_id IS NULL THEN is_admin()
--     ELSE can_access_centre(s.centre_id) END
--     FROM students s WHERE s.id = in_student), false)
-- NEW: brand match AND (centre NULL and admin, OR the centre passes the
-- same single-query centre check as can_access_centre). A missing
-- student still yields no row, so COALESCE gives false, as before.

CREATE OR REPLACE FUNCTION public.can_access_centre(in_centre uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT in_centre IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.centres c
      ON c.id = in_centre
     AND c.brand = p.active_brand
    LEFT JOIN public.staff_centres sc
      ON sc.staff_id = p.id
     AND sc.centre_id = c.id
    WHERE p.auth_id = auth.uid()
      AND (p.role = 'admin' OR sc.centre_id IS NOT NULL)
  );
$$;

CREATE OR REPLACE FUNCTION public.can_access_student(in_student uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT COALESCE((
    SELECT s.brand = p.active_brand AND (
      (s.centre_id IS NULL AND p.role = 'admin')
      OR EXISTS (
        SELECT 1
        FROM public.centres c
        LEFT JOIN public.staff_centres sc
          ON sc.staff_id = p.id
         AND sc.centre_id = c.id
        WHERE c.id = s.centre_id
          AND c.brand = p.active_brand
          AND (p.role = 'admin' OR sc.centre_id IS NOT NULL)
      )
    )
    FROM public.students s, public.profiles p
    WHERE s.id = in_student
      AND p.auth_id = auth.uid()
  ), false);
$$;
