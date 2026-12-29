-- Vendor portal: jobs the office assigns, invoices vendors send in, and their W-9 / insurance files.
-- Adds three tables and three vendor permissions; changes no existing data. Safe to run twice.
-- Run seed-portal-tables.sql first (these tables point at portal_users).

CREATE TABLE IF NOT EXISTS vendor_files (
  id         SERIAL NOT NULL,
  vendor_id  INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  file_name  TEXT NOT NULL,
  mime_type  TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  expires_on DATE,
  content    BYTEA NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT vendor_files_pkey PRIMARY KEY (id),
  CONSTRAINT vendor_files_vendor_id_fkey FOREIGN KEY (vendor_id)
    REFERENCES portal_users(id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS vendor_jobs (
  id          SERIAL NOT NULL,
  vendor_id   INTEGER,
  title       TEXT NOT NULL,
  po_number   TEXT,
  address     TEXT,
  description TEXT,
  status      TEXT NOT NULL DEFAULT 'assigned',
  start_date  DATE,
  due_date    DATE,
  amount      DECIMAL(10,2),
  created_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP(3) NOT NULL,
  CONSTRAINT vendor_jobs_pkey PRIMARY KEY (id),
  CONSTRAINT vendor_jobs_vendor_id_fkey FOREIGN KEY (vendor_id)
    REFERENCES portal_users(id) ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS vendor_invoices (
  id             SERIAL NOT NULL,
  vendor_id      INTEGER NOT NULL,
  job_id         INTEGER,
  file_id        INTEGER,
  invoice_number TEXT,
  invoice_date   DATE NOT NULL,
  amount         DECIMAL(10,2) NOT NULL,
  description    TEXT,
  status         TEXT NOT NULL DEFAULT 'submitted',
  admin_note     TEXT,
  decided_at     TIMESTAMP(3),
  paid_on        DATE,
  paid_method    TEXT,
  paid_reference TEXT,
  created_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP(3) NOT NULL,
  CONSTRAINT vendor_invoices_pkey PRIMARY KEY (id),
  CONSTRAINT vendor_invoices_vendor_id_fkey FOREIGN KEY (vendor_id)
    REFERENCES portal_users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT vendor_invoices_job_id_fkey FOREIGN KEY (job_id)
    REFERENCES vendor_jobs(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT vendor_invoices_file_id_fkey FOREIGN KEY (file_id)
    REFERENCES vendor_files(id) ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS vendor_files_vendor_id_idx ON vendor_files(vendor_id);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_jobs_po_number_key ON vendor_jobs(po_number);
CREATE INDEX IF NOT EXISTS vendor_jobs_vendor_id_idx ON vendor_jobs(vendor_id);
CREATE INDEX IF NOT EXISTS vendor_invoices_vendor_id_idx ON vendor_invoices(vendor_id);
CREATE INDEX IF NOT EXISTS vendor_invoices_job_id_idx ON vendor_invoices(job_id);
CREATE INDEX IF NOT EXISTS vendor_invoices_status_idx ON vendor_invoices(status);

-- What vendors may do by default (the office can switch each off under Portal logins > Roles & permissions).
INSERT INTO role_permissions (role, permission) VALUES
  ('vendor', 'jobs.view_own'),
  ('vendor', 'invoices.submit'),
  ('vendor', 'vendor_docs.manage_own')
ON CONFLICT DO NOTHING;
