-- Idempotent migration for PACS-wise Employee Management System
-- Extends existing `employees` table with zero duplicate tables or records.

ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS father_name text DEFAULT '',
  ADD COLUMN IF NOT EXISTS date_of_birth text DEFAULT '',
  ADD COLUMN IF NOT EXISTS gender text DEFAULT '',
  ADD COLUMN IF NOT EXISTS alt_mobile text DEFAULT '',
  ADD COLUMN IF NOT EXISTS aadhaar_number text DEFAULT '',
  ADD COLUMN IF NOT EXISTS pan_number text DEFAULT '',
  ADD COLUMN IF NOT EXISTS pacs_history_json jsonb DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS employees_designation_idx ON employees (designation);
CREATE INDEX IF NOT EXISTS employees_pacs_idx ON employees (pacs_id);
