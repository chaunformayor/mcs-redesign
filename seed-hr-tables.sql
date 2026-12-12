-- HR tables for Missouri Construction Service
-- Paste into Neon SQL Editor and run

CREATE TABLE IF NOT EXISTS employees (
  id               SERIAL PRIMARY KEY,
  first_name       TEXT NOT NULL,
  last_name        TEXT NOT NULL,
  email            TEXT,
  phone            TEXT,
  address          TEXT,
  position         TEXT,
  department       TEXT,
  employment_type  TEXT NOT NULL DEFAULT 'w2',    -- 'w2' | '1099'
  pay_type         TEXT NOT NULL DEFAULT 'hourly', -- 'hourly' | 'salary'
  pay_rate         NUMERIC(10,2) NOT NULL DEFAULT 0,
  hire_date        DATE,
  status           TEXT NOT NULL DEFAULT 'active', -- 'active' | 'inactive' | 'terminated'
  emergency_contact TEXT,
  emergency_phone  TEXT,
  notes            TEXT,
  created_at       TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payroll_records (
  id                   SERIAL PRIMARY KEY,
  employee_id          INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period_start         DATE,
  period_end           DATE,
  hours_regular        NUMERIC(6,2) NOT NULL DEFAULT 0,
  hours_overtime       NUMERIC(6,2) NOT NULL DEFAULT 0,
  gross_pay            NUMERIC(10,2) NOT NULL,
  deduction_ss         NUMERIC(10,2) NOT NULL DEFAULT 0,
  deduction_medicare   NUMERIC(10,2) NOT NULL DEFAULT 0,
  deduction_federal    NUMERIC(10,2) NOT NULL DEFAULT 0,
  deduction_state      NUMERIC(10,2) NOT NULL DEFAULT 0,
  deduction_other      NUMERIC(10,2) NOT NULL DEFAULT 0,
  deduction_other_label TEXT,
  net_pay              NUMERIC(10,2) NOT NULL,
  payment_date         DATE NOT NULL,
  payment_method       TEXT NOT NULL DEFAULT 'check',
  notes                TEXT,
  created_at           TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS employee_documents (
  id            SERIAL PRIMARY KEY,
  employee_id   INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  document_name TEXT NOT NULL,
  document_type TEXT NOT NULL DEFAULT 'other',
  file_url      TEXT NOT NULL,
  file_type     TEXT,
  uploaded_at   TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_payroll_employee ON payroll_records(employee_id);
CREATE INDEX IF NOT EXISTS idx_docs_employee ON employee_documents(employee_id);
