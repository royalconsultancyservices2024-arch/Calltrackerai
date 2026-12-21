-- PACS Management Migration (Data-Safe, Idempotent)
-- Extends existing `customers` table in place (zero duplicate tables/fields).
-- Preserves all existing records and foreign keys from calls, followups, and customer_visits.

BEGIN;

-- 1. PACS Basic Details (reuses `customer_code` as PACS ID, `name` as PACS Name, `category` as Society Category, `status` as Society Status)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS short_name text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS registration_number text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS registration_date text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS pacs_type text DEFAULT 'Multipurpose PACS';

-- 2. PACS Address Details (reuses `address`, `area`, `city` as Village/Town, `district`, `pin_code`)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS door_number text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS street text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS taluk text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS state text DEFAULT '';

-- 3. PACS Contact Details (reuses `mobile` as Official Mobile, `alt_mobile` as Alternative Mobile)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS email text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS website text DEFAULT '';

-- 4. PACS Legal & Tax Details
ALTER TABLE customers ADD COLUMN IF NOT EXISTS pan_number text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS gst_number text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tan_number text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS coop_cert_number text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS license_details text DEFAULT '';

-- 5. PACS Management Details
ALTER TABLE customers ADD COLUMN IF NOT EXISTS president_name text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS secretary_name text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS ceo_name text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_person_name text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_person_mobile text DEFAULT '';

-- 6. PACS Bank Details
ALTER TABLE customers ADD COLUMN IF NOT EXISTS bank_name text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS branch_name text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_holder_name text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS account_number text DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS ifsc_code text DEFAULT '';

-- 7. PACS Documents
ALTER TABLE customers ADD COLUMN IF NOT EXISTS documents_json jsonb DEFAULT '[]'::jsonb;

-- 8. Link Employees and Attendance to PACS (nullable, preserves all existing records)
ALTER TABLE employees ADD COLUMN IF NOT EXISTS pacs_id integer;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS pacs_id integer REFERENCES customers(id) ON DELETE SET NULL;

-- 9. Performance indexes
CREATE INDEX IF NOT EXISTS customers_district_idx ON customers (district);
CREATE INDEX IF NOT EXISTS customers_reg_no_idx ON customers (registration_number);
CREATE INDEX IF NOT EXISTS employees_pacs_idx ON employees (pacs_id);
CREATE INDEX IF NOT EXISTS attendance_pacs_idx ON attendance (pacs_id);

-- 10. Non-destructive legacy code prefix migration (CUS-0001 -> PACS-0001) only when target code does not exist
UPDATE customers c
SET customer_code = 'PACS-' || substring(c.customer_code FROM 5),
    updated_at = NOW()
WHERE c.customer_code ~ '^CUS-[0-9]+$'
  AND NOT EXISTS (
    SELECT 1 FROM customers c2
    WHERE c2.customer_code = 'PACS-' || substring(c.customer_code FROM 5)
  );

-- 11. Normalize legacy `lead` status to `active` only if desired? Keep existing statuses untouched so zero data loss occurs.
-- (UI maps active/inactive clearly and allows editing.)

COMMIT;
