-- Check numbers on pay entries. Adds one column; changes no existing data. Safe to run twice.
ALTER TABLE payroll_records ADD COLUMN IF NOT EXISTS check_number TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS payroll_records_check_number_key ON payroll_records(check_number);
