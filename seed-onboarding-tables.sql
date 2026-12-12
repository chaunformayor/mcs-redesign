-- Online new-hire paperwork and private document storage.
-- Adds three tables; changes nothing that already exists. Safe to run twice.

CREATE TABLE IF NOT EXISTS onboarding_invites (
  id           SERIAL NOT NULL,
  employee_id  INTEGER NOT NULL,
  token_hash   TEXT NOT NULL,
  expires_at   TIMESTAMP(3) NOT NULL,
  completed_at TIMESTAMP(3),
  created_at   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT onboarding_invites_pkey PRIMARY KEY (id),
  CONSTRAINT onboarding_invites_employee_id_fkey FOREIGN KEY (employee_id)
    REFERENCES employees(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS tax_forms (
  id            SERIAL NOT NULL,
  employee_id   INTEGER NOT NULL,
  form_type     TEXT NOT NULL,
  tax_year      INTEGER NOT NULL,
  data          JSONB NOT NULL,
  tin_encrypted TEXT NOT NULL,
  tin_last4     TEXT NOT NULL,
  signed_name   TEXT NOT NULL,
  signed_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  signer_ip     TEXT,
  user_agent    TEXT,
  CONSTRAINT tax_forms_pkey PRIMARY KEY (id),
  CONSTRAINT tax_forms_employee_id_fkey FOREIGN KEY (employee_id)
    REFERENCES employees(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS employee_files (
  id          SERIAL NOT NULL,
  employee_id INTEGER NOT NULL,
  file_name   TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  content     BYTEA NOT NULL,
  created_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT employee_files_pkey PRIMARY KEY (id),
  CONSTRAINT employee_files_employee_id_fkey FOREIGN KEY (employee_id)
    REFERENCES employees(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS onboarding_invites_token_hash_key ON onboarding_invites(token_hash);
CREATE INDEX IF NOT EXISTS onboarding_invites_employee_id_idx ON onboarding_invites(employee_id);
CREATE INDEX IF NOT EXISTS tax_forms_employee_id_idx ON tax_forms(employee_id);
CREATE INDEX IF NOT EXISTS employee_files_employee_id_idx ON employee_files(employee_id);
