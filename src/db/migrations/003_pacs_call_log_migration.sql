-- Idempotent migration for PACS Visit-based Call Log & Issue Resolution System
-- Adds Call Log Reason Master and extends existing `calls` table without deleting any data.

CREATE TABLE IF NOT EXISTS call_log_reasons (
  id serial PRIMARY KEY,
  reason_name text NOT NULL UNIQUE,
  description text DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  created_by text DEFAULT '',
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS call_log_reasons_status_idx ON call_log_reasons (status);

ALTER TABLE calls
  ADD COLUMN IF NOT EXISTS call_log_code text DEFAULT '',
  ADD COLUMN IF NOT EXISTS reason_id integer REFERENCES call_log_reasons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reason_name text DEFAULT '',
  ADD COLUMN IF NOT EXISTS check_in_at timestamp,
  ADD COLUMN IF NOT EXISTS check_out_at timestamp,
  ADD COLUMN IF NOT EXISTS check_out_time text DEFAULT '',
  ADD COLUMN IF NOT EXISTS visit_duration_minutes integer,
  ADD COLUMN IF NOT EXISTS start_attachment_url text DEFAULT '',
  ADD COLUMN IF NOT EXISTS solution text DEFAULT '',
  ADD COLUMN IF NOT EXISTS closing_remarks text DEFAULT '',
  ADD COLUMN IF NOT EXISTS close_attachment_url text DEFAULT '',
  ADD COLUMN IF NOT EXISTS closed_by_id integer,
  ADD COLUMN IF NOT EXISTS closed_by_name text DEFAULT '',
  ADD COLUMN IF NOT EXISTS closed_at timestamp,
  ADD COLUMN IF NOT EXISTS reopened_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reopened_by text DEFAULT '',
  ADD COLUMN IF NOT EXISTS reopened_at timestamp,
  ADD COLUMN IF NOT EXISTS reopen_reason text DEFAULT '',
  ADD COLUMN IF NOT EXISTS history_json jsonb DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS calls_customer_idx ON calls (customer_id);
CREATE INDEX IF NOT EXISTS calls_reason_idx ON calls (reason_id);
