-- Dashboard performance indexes (review-only — NOT applied to the live database).
-- Apply in the Supabase SQL editor, outside teaching hours: plain CREATE INDEX
-- takes a brief write lock, so use CREATE INDEX CONCURRENTLY instead if staff
-- are using the register while it runs. Columns are taken from current
-- frontend queries (the live schema has drifted from db/ — see types.ts header).
-- The dashboard statement timeouts come from unbounded full-history scans plus
-- per-row RLS centre checks. These indexes let Postgres serve the remaining
-- scans from index scans instead of sequential scans. All are
-- CREATE INDEX IF NOT EXISTS, so re-running this file is safe.

-- Per-student date lookups: dashboard 14-day lookback + 90-day outcome scans,
-- Register session history, Reports/Management make-up matching.
CREATE INDEX IF NOT EXISTS idx_attendance_student_date ON attendance (student_id, date);
CREATE INDEX IF NOT EXISTS idx_attended_sessions_student_date ON attended_sessions (student_id, date);

-- Centre-scoped reads: dashboard attendance/sessions for today, centre-filtered scans.
CREATE INDEX IF NOT EXISTS idx_attendance_centre_date_status ON attendance (centre_id, date, status);
CREATE INDEX IF NOT EXISTS idx_attended_sessions_centre_date ON attended_sessions (centre_id, date);

-- Centre/student lookups for the dashboard + management student lists.
CREATE INDEX IF NOT EXISTS idx_students_brand_centre ON students (brand, centre_id);

-- compute_next_lesson() (used by the student_progress view) reads
-- lesson_records by student + level + completed status.
CREATE INDEX IF NOT EXISTS idx_lesson_records_student_level_status ON lesson_records (student_id, level_id, status);

-- Register roster slot lookup (day of week + active) and per-student
-- feedback / remediation reads.
CREATE INDEX IF NOT EXISTS idx_student_schedules_day_active ON student_schedules (day_of_week, active);
CREATE INDEX IF NOT EXISTS idx_feedback_sheets_student_status ON feedback_sheets (student_id, status);
CREATE INDEX IF NOT EXISTS idx_remediation_plans_student_status ON remediation_plans (student_id, status);

-- Reports assessments query is date-ranged over all students.
CREATE INDEX IF NOT EXISTS idx_assessments_date ON assessments (date);

ANALYZE attendance;
ANALYZE attended_sessions;
