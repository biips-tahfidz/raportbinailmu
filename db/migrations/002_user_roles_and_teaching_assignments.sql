BEGIN;

CREATE TABLE IF NOT EXISTS user_roles (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('subject_teacher', 'homeroom_teacher', 'principal')),
  PRIMARY KEY (user_id, role)
);

INSERT INTO user_roles (user_id, role)
SELECT id, role FROM users
ON CONFLICT (user_id, role) DO NOTHING;

CREATE TABLE IF NOT EXISTS teacher_assignments (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id INTEGER NOT NULL REFERENCES classes(id),
  subject_id INTEGER NOT NULL REFERENCES subjects(id),
  PRIMARY KEY (user_id, class_id, subject_id)
);

CREATE INDEX IF NOT EXISTS user_roles_role_idx ON user_roles (role);
CREATE INDEX IF NOT EXISTS teacher_assignments_class_idx ON teacher_assignments (class_id);
CREATE INDEX IF NOT EXISTS teacher_assignments_subject_idx ON teacher_assignments (subject_id);

ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE teacher_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE user_roles, teacher_assignments FROM anon, authenticated, service_role, PUBLIC;

COMMIT;
