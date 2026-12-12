BEGIN;

CREATE TABLE IF NOT EXISTS homeroom_class_assignments (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id INTEGER NOT NULL REFERENCES classes(id),
  PRIMARY KEY (user_id, class_id)
);

INSERT INTO homeroom_class_assignments (user_id, class_id)
SELECT users.id, classes.id
FROM users
JOIN classes
  ON lower(trim(classes.homeroom_teacher)) = lower(trim(users.name))
JOIN user_roles ON user_roles.user_id = users.id AND user_roles.role = 'homeroom_teacher'
WHERE classes.homeroom_teacher IS NOT NULL AND trim(classes.homeroom_teacher) <> ''
ON CONFLICT (user_id, class_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS attendance_summaries (
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  term_id INTEGER NOT NULL REFERENCES academic_terms(id) ON DELETE CASCADE,
  effective_days INTEGER NOT NULL CHECK (effective_days > 0),
  alpha_days INTEGER NOT NULL CHECK (alpha_days >= 0),
  excused_days INTEGER NOT NULL CHECK (excused_days >= 0),
  sick_days INTEGER NOT NULL CHECK (sick_days >= 0),
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (student_id, term_id),
  CHECK (alpha_days + excused_days + sick_days <= effective_days)
);

CREATE INDEX IF NOT EXISTS homeroom_class_assignments_class_idx
  ON homeroom_class_assignments (class_id);
CREATE INDEX IF NOT EXISTS attendance_summaries_term_idx
  ON attendance_summaries (term_id);

ALTER TABLE homeroom_class_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_summaries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE homeroom_class_assignments, attendance_summaries
  FROM anon, authenticated, service_role, PUBLIC;

COMMIT;
