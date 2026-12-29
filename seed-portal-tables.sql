-- Portal: logins for admins, employees, clients and vendors, with roles and permissions.
-- Adds four tables and one column; changes no existing data. Safe to run twice.

CREATE TABLE IF NOT EXISTS portal_users (
  id            SERIAL NOT NULL,
  email         TEXT NOT NULL,
  name          TEXT NOT NULL,
  phone         TEXT,
  role          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'invited',
  password_hash TEXT,
  employee_id   INTEGER,
  last_login_at TIMESTAMP(3),
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until  TIMESTAMP(3),
  created_at    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP(3) NOT NULL,
  CONSTRAINT portal_users_pkey PRIMARY KEY (id),
  CONSTRAINT portal_users_employee_id_fkey FOREIGN KEY (employee_id)
    REFERENCES employees(id) ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS portal_tokens (
  id         SERIAL NOT NULL,
  user_id    INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMP(3) NOT NULL,
  used_at    TIMESTAMP(3),
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT portal_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT portal_tokens_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES portal_users(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role       TEXT NOT NULL,
  permission TEXT NOT NULL,
  CONSTRAINT role_permissions_pkey PRIMARY KEY (role, permission)
);

CREATE TABLE IF NOT EXISTS portal_events (
  id         SERIAL NOT NULL,
  user_id    INTEGER,
  actor      TEXT NOT NULL,
  event      TEXT NOT NULL,
  detail     TEXT,
  ip         TEXT,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT portal_events_pkey PRIMARY KEY (id)
);

ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS shared_with_employee BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS portal_users_email_key ON portal_users(email);
CREATE INDEX IF NOT EXISTS portal_users_employee_id_idx ON portal_users(employee_id);
CREATE UNIQUE INDEX IF NOT EXISTS portal_tokens_token_hash_key ON portal_tokens(token_hash);
CREATE INDEX IF NOT EXISTS portal_tokens_user_id_idx ON portal_tokens(user_id);
CREATE INDEX IF NOT EXISTS portal_events_user_id_idx ON portal_events(user_id);

-- Starting permissions. Only fills an empty table, so permissions an admin removed later stay removed.
INSERT INTO role_permissions (role, permission)
SELECT v.role, v.permission FROM (VALUES
  ('employee', 'paystubs.view_own'),
  ('employee', 'paperwork.view_own'),
  ('employee', 'documents.view_own'),
  ('employee', 'profile.edit_own'),
  ('client',   'profile.edit_own'),
  ('client',   'invoices.view_own'),
  ('vendor',   'profile.edit_own')
) AS v(role, permission)
WHERE NOT EXISTS (SELECT 1 FROM role_permissions);
