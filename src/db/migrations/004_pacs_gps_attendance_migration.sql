-- Idempotent migration for PACS Visit GPS Tracking & Employee Attendance Management
-- Safe to run multiple times on existing PostgreSQL databases (zero data loss).

ALTER TABLE calls
  ADD COLUMN IF NOT EXISTS visit_id integer,
  ADD COLUMN IF NOT EXISTS check_in_lat double precision,
  ADD COLUMN IF NOT EXISTS check_in_lng double precision,
  ADD COLUMN IF NOT EXISTS check_in_accuracy double precision,
  ADD COLUMN IF NOT EXISTS check_in_gps_at timestamp,
  ADD COLUMN IF NOT EXISTS check_in_gps_status text DEFAULT '',
  ADD COLUMN IF NOT EXISTS check_out_lat double precision,
  ADD COLUMN IF NOT EXISTS check_out_lng double precision,
  ADD COLUMN IF NOT EXISTS check_out_accuracy double precision,
  ADD COLUMN IF NOT EXISTS check_out_gps_at timestamp,
  ADD COLUMN IF NOT EXISTS check_out_gps_status text DEFAULT '';

CREATE INDEX IF NOT EXISTS calls_visit_id_idx ON calls (visit_id);

ALTER TABLE customer_visits
  ADD COLUMN IF NOT EXISTS check_in_at timestamp,
  ADD COLUMN IF NOT EXISTS check_out_at timestamp,
  ADD COLUMN IF NOT EXISTS check_in_accuracy double precision,
  ADD COLUMN IF NOT EXISTS check_out_lat double precision,
  ADD COLUMN IF NOT EXISTS check_out_lng double precision,
  ADD COLUMN IF NOT EXISTS check_out_accuracy double precision,
  ADD COLUMN IF NOT EXISTS visit_duration_minutes integer,
  ADD COLUMN IF NOT EXISTS call_log_id integer;

CREATE INDEX IF NOT EXISTS visits_call_log_id_idx ON customer_visits (call_log_id);

ALTER TABLE attendance
  ADD COLUMN IF NOT EXISTS check_in_accuracy double precision,
  ADD COLUMN IF NOT EXISTS check_in_gps_status text DEFAULT '',
  ADD COLUMN IF NOT EXISTS check_out_accuracy double precision,
  ADD COLUMN IF NOT EXISTS check_out_gps_status text DEFAULT '';
