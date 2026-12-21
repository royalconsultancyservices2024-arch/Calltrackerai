-- Non-destructive PostgreSQL upgrade migration for CallTracker Enterprise
-- Safe to run on an existing production database: preserves all existing rows and tables.
-- Recommended: Take a pg_dump backup before applying to Render PostgreSQL.

BEGIN;

CREATE TABLE IF NOT EXISTS roles (
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permissions (
  id SERIAL PRIMARY KEY,
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  module TEXT NOT NULL,
  can_view BOOLEAN NOT NULL DEFAULT FALSE,
  can_create BOOLEAN NOT NULL DEFAULT FALSE,
  can_edit BOOLEAN NOT NULL DEFAULT FALSE,
  can_delete BOOLEAN NOT NULL DEFAULT FALSE,
  can_export BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (role_id, module)
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT DEFAULT '',
  role_id INTEGER REFERENCES roles(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMP DEFAULT NOW(),
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admins (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  mobile TEXT DEFAULT '',
  password_hash TEXT DEFAULT '',
  role_id INTEGER REFERENCES roles(id) ON DELETE SET NULL,
  firebase_uid TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  last_login_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS employees (
  id SERIAL PRIMARY KEY,
  employee_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  mobile TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  address TEXT DEFAULT '',
  date_of_joining TEXT DEFAULT '',
  department TEXT DEFAULT 'Field Sales',
  designation TEXT DEFAULT 'Executive',
  password_hash TEXT DEFAULT '',
  profile_photo TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  emergency_contact TEXT DEFAULT '',
  documents_json JSONB DEFAULT '[]'::jsonb,
  basic_salary DOUBLE PRECISION NOT NULL DEFAULT 0,
  default_allowances DOUBLE PRECISION NOT NULL DEFAULT 0,
  role_id INTEGER REFERENCES roles(id) ON DELETE SET NULL,
  firebase_uid TEXT UNIQUE,
  last_login_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  customer_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  mobile TEXT NOT NULL,
  alt_mobile TEXT DEFAULT '',
  address TEXT DEFAULT '',
  area TEXT DEFAULT '',
  city TEXT DEFAULT '',
  district TEXT DEFAULT '',
  pin_code TEXT DEFAULT '',
  category TEXT DEFAULT 'Regular',
  status TEXT NOT NULL DEFAULT 'active',
  remarks TEXT DEFAULT '',
  assigned_employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS calls (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_mobile TEXT NOT NULL,
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  call_date TEXT NOT NULL,
  call_time TEXT NOT NULL,
  call_type TEXT NOT NULL DEFAULT 'Outbound',
  call_purpose TEXT DEFAULT '',
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Pending',
  next_followup_date TEXT DEFAULT '',
  next_followup_time TEXT DEFAULT '',
  remarks TEXT DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS followups (
  id SERIAL PRIMARY KEY,
  call_id INTEGER REFERENCES calls(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  followup_date TEXT NOT NULL,
  followup_time TEXT DEFAULT '10:00',
  priority TEXT NOT NULL DEFAULT 'Normal',
  status TEXT NOT NULL DEFAULT 'Pending',
  notes TEXT DEFAULT '',
  completed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customer_visits (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT DEFAULT '',
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  location_address TEXT DEFAULT '',
  visit_date TEXT NOT NULL,
  visit_time TEXT NOT NULL,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  purpose TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Completed',
  remarks TEXT DEFAULT '',
  photo_url TEXT DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS attendance (
  id SERIAL PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  attendance_date TEXT NOT NULL,
  check_in_time TEXT DEFAULT '',
  check_out_time TEXT DEFAULT '',
  check_in_lat DOUBLE PRECISION,
  check_in_lng DOUBLE PRECISION,
  check_out_lat DOUBLE PRECISION,
  check_out_lng DOUBLE PRECISION,
  working_hours DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Present',
  is_late BOOLEAN NOT NULL DEFAULT FALSE,
  is_early_checkout BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, attendance_date)
);

CREATE TABLE IF NOT EXISTS leave_requests (
  id SERIAL PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type TEXT NOT NULL,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  days_count DOUBLE PRECISION NOT NULL DEFAULT 1,
  reason TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Pending',
  reviewed_by TEXT DEFAULT '',
  reviewed_at TIMESTAMP,
  review_note TEXT DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS salary (
  id SERIAL PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  month INTEGER NOT NULL,
  year INTEGER NOT NULL,
  basic_salary DOUBLE PRECISION NOT NULL DEFAULT 0,
  allowances DOUBLE PRECISION NOT NULL DEFAULT 0,
  incentives DOUBLE PRECISION NOT NULL DEFAULT 0,
  deductions DOUBLE PRECISION NOT NULL DEFAULT 0,
  advance_salary DOUBLE PRECISION NOT NULL DEFAULT 0,
  other_payments DOUBLE PRECISION NOT NULL DEFAULT 0,
  working_days DOUBLE PRECISION NOT NULL DEFAULT 26,
  present_days DOUBLE PRECISION NOT NULL DEFAULT 0,
  half_days DOUBLE PRECISION NOT NULL DEFAULT 0,
  absent_days DOUBLE PRECISION NOT NULL DEFAULT 0,
  attendance_deduction DOUBLE PRECISION NOT NULL DEFAULT 0,
  net_salary DOUBLE PRECISION NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'Pending',
  notes TEXT DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, month, year)
);

CREATE TABLE IF NOT EXISTS salary_payments (
  id SERIAL PRIMARY KEY,
  salary_id INTEGER NOT NULL REFERENCES salary(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL,
  payment_date TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'Bank Transfer',
  reference_no TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Completed',
  notes TEXT DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS employee_locations (
  id SERIAL PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  accuracy DOUBLE PRECISION,
  speed DOUBLE PRECISION,
  heading DOUBLE PRECISION,
  battery_level INTEGER,
  is_tracking BOOLEAN NOT NULL DEFAULT TRUE,
  address_label TEXT DEFAULT '',
  recorded_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS employee_sessions (
  id SERIAL PRIMARY KEY,
  user_type TEXT NOT NULL,
  admin_id INTEGER REFERENCES admins(id) ON DELETE CASCADE,
  employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
  email TEXT DEFAULT '',
  display_name TEXT DEFAULT '',
  token_id TEXT NOT NULL UNIQUE,
  ip_address TEXT DEFAULT '',
  user_agent TEXT DEFAULT '',
  login_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMP NOT NULL DEFAULT NOW(),
  logout_at TIMESTAMP,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  recipient_type TEXT NOT NULL DEFAULT 'all',
  recipient_id INTEGER,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'info',
  link_module TEXT DEFAULT '',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  actor_type TEXT NOT NULL DEFAULT 'system',
  actor_id INTEGER,
  actor_email TEXT DEFAULT '',
  actor_name TEXT DEFAULT '',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT DEFAULT '',
  details TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_settings (
  id SERIAL PRIMARY KEY,
  setting_key TEXT NOT NULL UNIQUE,
  setting_value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS employees_status_idx ON employees (status);
CREATE INDEX IF NOT EXISTS employees_dept_idx ON employees (department);
CREATE INDEX IF NOT EXISTS customers_mobile_idx ON customers (mobile);
CREATE INDEX IF NOT EXISTS customers_city_idx ON customers (city);
CREATE INDEX IF NOT EXISTS calls_date_idx ON calls (call_date);
CREATE INDEX IF NOT EXISTS calls_status_idx ON calls (status);
CREATE INDEX IF NOT EXISTS calls_emp_idx ON calls (employee_id);
CREATE INDEX IF NOT EXISTS visits_date_idx ON customer_visits (visit_date);
CREATE INDEX IF NOT EXISTS visits_emp_idx ON customer_visits (employee_id);
CREATE INDEX IF NOT EXISTS attendance_date_idx ON attendance (attendance_date);
CREATE INDEX IF NOT EXISTS emp_locations_emp_time_idx ON employee_locations (employee_id, recorded_at);
CREATE INDEX IF NOT EXISTS sessions_active_idx ON employee_sessions (is_active);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at);

-- Seed base roles safely
INSERT INTO roles (slug, name, description, is_system) VALUES
  ('super_admin', 'Super Admin', 'Full unrestricted access', TRUE),
  ('admin', 'Admin', 'Operations administrator', TRUE),
  ('manager', 'Manager', 'Team supervisor', TRUE),
  ('employee', 'Employee', 'Field and calling executive', TRUE)
ON CONFLICT (slug) DO NOTHING;

COMMIT;
