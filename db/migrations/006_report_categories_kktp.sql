BEGIN;

ALTER TABLE school_settings
  ADD COLUMN IF NOT EXISTS kktp INTEGER
  CHECK (kktp BETWEEN 0 AND 100);

ALTER TABLE subjects
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'general'
  CHECK (category IN ('general', 'local_content', 'school_specific'));

COMMIT;
