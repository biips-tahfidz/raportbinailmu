BEGIN;

ALTER TABLE school_settings
  ADD COLUMN IF NOT EXISTS npsn TEXT,
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS postal_code TEXT,
  ADD COLUMN IF NOT EXISTS village TEXT,
  ADD COLUMN IF NOT EXISTS district TEXT,
  ADD COLUMN IF NOT EXISTS regency TEXT,
  ADD COLUMN IF NOT EXISTS province TEXT,
  ADD COLUMN IF NOT EXISTS website TEXT,
  ADD COLUMN IF NOT EXISTS email TEXT;

ALTER TABLE students
  ADD COLUMN IF NOT EXISTS nisn TEXT,
  ADD COLUMN IF NOT EXISTS birth_place TEXT,
  ADD COLUMN IF NOT EXISTS birth_date DATE,
  ADD COLUMN IF NOT EXISTS gender TEXT,
  ADD COLUMN IF NOT EXISTS religion TEXT,
  ADD COLUMN IF NOT EXISTS previous_education TEXT,
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS father_name TEXT,
  ADD COLUMN IF NOT EXISTS mother_name TEXT,
  ADD COLUMN IF NOT EXISTS father_occupation TEXT,
  ADD COLUMN IF NOT EXISTS mother_occupation TEXT,
  ADD COLUMN IF NOT EXISTS parent_street TEXT,
  ADD COLUMN IF NOT EXISTS parent_village TEXT,
  ADD COLUMN IF NOT EXISTS parent_district TEXT,
  ADD COLUMN IF NOT EXISTS parent_city TEXT,
  ADD COLUMN IF NOT EXISTS parent_province TEXT,
  ADD COLUMN IF NOT EXISTS guardian_name TEXT,
  ADD COLUMN IF NOT EXISTS guardian_occupation TEXT,
  ADD COLUMN IF NOT EXISTS guardian_address TEXT,
  ADD COLUMN IF NOT EXISTS photo_data TEXT;

ALTER TABLE report_sections
  DROP CONSTRAINT IF EXISTS report_sections_section_key_check;
ALTER TABLE report_sections
  ADD CONSTRAINT report_sections_section_key_check
  CHECK (section_key IN ('kokurikuler', 'profil', 'ekstrakurikuler', 'catatan_wali_kelas'));

COMMIT;
