import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  bindPostgresParameters,
  postgresConnectionDiagnostics,
  postgresSslOptions,
  preparePostgresConnectionString,
  selectDatabaseConnectionString
} from './postgres.js';

test('parameter binding converts positional placeholders in order', () => {
  assert.equal(
    bindPostgresParameters('SELECT * FROM students WHERE class_id = ? AND name = ?'),
    'SELECT * FROM students WHERE class_id = $1 AND name = $2'
  );
  assert.equal(bindPostgresParameters('SELECT CURRENT_TIMESTAMP'), 'SELECT CURRENT_TIMESTAMP');
});

test('database URLs cannot override enforced TLS configuration', () => {
  const result = new URL(
    preparePostgresConnectionString(
      'postgresql://user:secret@db.example.test/postgres?sslmode=disable&sslrootcert=unsafe.crt&application_name=rapor',
      false
    )
  );
  assert.equal(result.searchParams.has('sslmode'), false);
  assert.equal(result.searchParams.has('sslrootcert'), false);
  assert.equal(result.searchParams.get('application_name'), 'rapor');
  assert.throws(
    () => preparePostgresConnectionString('https://db.example.test', true),
    /DATABASE_URL/
  );
});

test('Vercel adds the Supabase pooler workaround exactly once and only for pooler hosts', () => {
  const poolerUrl =
    'postgresql://user:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres';
  const configured = new URL(
    preparePostgresConnectionString(`${poolerUrl}?workaround=old&workaround=duplicate`, true)
  );
  assert.deepEqual(configured.searchParams.getAll('workaround'), ['supabase-pooler.vercel']);
  assert.equal(
    preparePostgresConnectionString(configured.toString(), true),
    configured.toString()
  );

  const local = new URL(preparePostgresConnectionString(poolerUrl, false));
  assert.equal(local.searchParams.has('workaround'), false);

  const nonPooler = new URL(
    preparePostgresConnectionString('postgresql://user:secret@db.example.supabase.co/postgres', true)
  );
  assert.equal(nonPooler.searchParams.has('workaround'), false);

  const suffixLookalike = new URL(
    preparePostgresConnectionString(
      'postgresql://user:secret@aws-0.pooler.supabase.com.example.test/postgres',
      true
    )
  );
  assert.equal(suffixLookalike.searchParams.has('workaround'), false);
});

test('database runtime diagnostics expose only safe Vercel and pooler booleans', () => {
  const poolerUrl =
    'postgresql://user:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres';
  const preparedUrl = preparePostgresConnectionString(poolerUrl, true);
  const metadata = postgresConnectionDiagnostics(preparedUrl, true, false, 'POSTGRES_URL');

  assert.deepEqual(metadata, {
    vercelRuntime: true,
    supabasePoolerHostMatched: true,
    poolerWorkaroundPresent: true,
    connectionUrlSource: 'POSTGRES_URL',
    customCaConfigured: false
  });
  assert.equal('url' in metadata, false);
  assert.deepEqual(
    postgresConnectionDiagnostics(poolerUrl, false, true, 'DATABASE_URL'),
    {
      vercelRuntime: false,
      supabasePoolerHostMatched: true,
      poolerWorkaroundPresent: false,
      connectionUrlSource: 'DATABASE_URL',
      customCaConfigured: true
    }
  );
});

test('Postgres TLS uses an optional custom CA without disabling certificate validation', () => {
  assert.deepEqual(postgresSslOptions(undefined), { rejectUnauthorized: true });

  const expectedCa = '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----';
  for (const escapedNewline of ['\\n', '\\r\\n']) {
    const ca = `-----BEGIN CERTIFICATE-----${escapedNewline}ZmFrZQ==${escapedNewline}-----END CERTIFICATE-----`;
    assert.deepEqual(postgresSslOptions(ca), {
      rejectUnauthorized: true,
      ca: expectedCa
    });
  }
});

test('DATABASE_URL takes precedence, with native POSTGRES_URL as fallback', () => {
  assert.equal(
    selectDatabaseConnectionString(
      'postgresql://configured.example.test/db',
      'postgresql://native.example.test/db'
    ),
    'postgresql://configured.example.test/db'
  );
  assert.equal(
    selectDatabaseConnectionString(undefined, 'postgresql://native.example.test/db'),
    'postgresql://native.example.test/db'
  );
  assert.throws(() => selectDatabaseConnectionString(undefined, undefined), /POSTGRES_URL.*DATABASE_URL/);
});

test('Supabase schema migrations are repeatable, private from API roles, and preserve existing roles', async () => {
  const migration = await readFile(
    new URL('../db/migrations/001_initial_schema.sql', import.meta.url),
    'utf8'
  );
  const rolesMigration = await readFile(
    new URL('../db/migrations/002_user_roles_and_teaching_assignments.sql', import.meta.url),
    'utf8'
  );
  const attendanceMigration = await readFile(
    new URL('../db/migrations/003_manual_attendance_and_homeroom_classes.sql', import.meta.url),
    'utf8'
  );
  const printMigration = await readFile(
    new URL('../db/migrations/004_printable_report_student_biodata.sql', import.meta.url),
    'utf8'
  );
  const workflowMigration = await readFile(
    new URL('../db/migrations/005_homeroom_workflow_and_extracurricular_grades.sql', import.meta.url),
    'utf8'
  );
  const reportSettingsMigration = await readFile(
    new URL('../db/migrations/006_report_categories_kktp.sql', import.meta.url),
    'utf8'
  );
  const database = new PGlite();
  try {
    await database.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    await database.exec(migration);
    await database.exec(migration);
    await database.exec(
      `INSERT INTO users (name, username, password_hash, role)
       VALUES ('Guru', 'teacher', 'hash', 'subject_teacher')`
    );
    await database.exec(rolesMigration);
    await database.exec(rolesMigration);
    await database.exec(
      `INSERT INTO users (name, username, password_hash, role)
       VALUES ('Wali Kelas', 'homeroom', 'hash', 'homeroom_teacher');
       INSERT INTO user_roles (user_id, role)
       SELECT id, 'homeroom_teacher' FROM users WHERE username = 'homeroom';
       INSERT INTO classes (name, grade, phase, homeroom_teacher)
       VALUES ('1A', 1, 'A', 'Wali Kelas')`
    );
    await database.exec(attendanceMigration);
    await database.exec(attendanceMigration);
    await database.exec(printMigration);
    await database.exec(printMigration);
    await database.exec(workflowMigration);
    await database.exec(workflowMigration);
    await database.exec(reportSettingsMigration);
    await database.exec(reportSettingsMigration);
    await database.exec(
      `INSERT INTO students (student_code, name, class_id, nisn, birth_place)
       VALUES ('NIS-1', 'Murid', 1, 'NISN-1', 'Kota');
       INSERT INTO academic_terms (academic_year, semester, starts_on, ends_on)
       VALUES ('2026/2027', 1, '2026-07-01', '2026-12-31');
       INSERT INTO subjects (name, grade, phase) VALUES ('Bahasa Indonesia', 1, 'A');
       INSERT INTO report_sections (student_id, term_id, section_key, content, updated_by)
       VALUES (1, 1, 'catatan_wali_kelas', 'Catatan untuk dicetak',
         (SELECT id FROM users WHERE username = 'homeroom'));
       INSERT INTO extracurricular_assessments
         (student_id, term_id, activity, predicate, description, updated_by)
       VALUES (1, 1, 'Pramuka', 'baik', 'Aktif mengikuti kegiatan',
         (SELECT id FROM users WHERE username = 'homeroom'))`
    );

    const settings = await database.query<{ count: number }>(
      'SELECT COUNT(*)::integer AS count FROM public.school_settings'
    );
    const students = await database.query<{ count: number }>(
      'SELECT COUNT(*)::integer AS count FROM public.students'
    );
    const access = await database.query<{ anon_usage: boolean; anon_select: boolean }>(
      `SELECT has_schema_privilege('anon', 'public', 'USAGE') AS anon_usage,
              has_table_privilege('anon', 'public.students', 'SELECT') AS anon_select`
    );
    const rls = await database.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class
       WHERE oid = 'public.students'::regclass`
    );
    const migratedRoles = await database.query<{ role: string }>(
      `SELECT user_roles.role FROM public.user_roles
       JOIN public.users ON users.id = user_roles.user_id
       WHERE users.username = 'teacher'`
    );
    const privateRoles = await database.query<{ anon_select: boolean }>(
      `SELECT has_table_privilege('anon', 'public.user_roles', 'SELECT') AS anon_select`
    );
    const homeroomAssignment = await database.query<{ count: number }>(
      `SELECT COUNT(*)::integer AS count FROM homeroom_class_assignments
       JOIN users ON users.id = homeroom_class_assignments.user_id
       WHERE users.username = 'homeroom'`
    );
    const attendanceRls = await database.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class
       WHERE oid = 'public.attendance_summaries'::regclass`
    );
    const printFields = await database.query<{ count: number }>(
      `SELECT COUNT(*)::integer AS count FROM information_schema.columns
       WHERE table_schema = 'public' AND
         ((table_name = 'students' AND column_name IN ('nisn', 'birth_date', 'photo_data'))
          OR (table_name = 'school_settings' AND column_name IN ('npsn', 'postal_code', 'email')))`
    );
    const homeroomNotes = await database.query<{ content: string }>(
      `SELECT content FROM report_sections WHERE section_key = 'catatan_wali_kelas'`
    );
    const extracurricular = await database.query<{ predicate: string }>(
      `SELECT predicate FROM extracurricular_assessments WHERE activity = 'Pramuka'`
    );
    const extracurricularAccess = await database.query<{ anon_select: boolean }>(
      `SELECT has_table_privilege('anon', 'public.extracurricular_assessments', 'SELECT') AS anon_select`
    );
    const extracurricularRls = await database.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class
       WHERE oid = 'public.extracurricular_assessments'::regclass`
    );
    const reportSettings = await database.query<{ kktp: number | null; category: string }>(
      `SELECT school_settings.kktp, subjects.category
       FROM school_settings CROSS JOIN subjects WHERE subjects.name = 'Bahasa Indonesia'`
    );

    assert.equal(settings.rows[0]?.count, 1);
    assert.equal(students.rows[0]?.count, 1);
    assert.deepEqual(access.rows[0], { anon_usage: false, anon_select: false });
    assert.equal(rls.rows[0]?.relrowsecurity, true);
    assert.deepEqual(migratedRoles.rows, [{ role: 'subject_teacher' }]);
    assert.deepEqual(privateRoles.rows[0], { anon_select: false });
    assert.deepEqual(homeroomAssignment.rows[0], { count: 1 });
    assert.equal(attendanceRls.rows[0]?.relrowsecurity, true);
    assert.deepEqual(printFields.rows[0], { count: 6 });
    assert.deepEqual(homeroomNotes.rows, [{ content: 'Catatan untuk dicetak' }]);
    assert.deepEqual(extracurricular.rows, [{ predicate: 'baik' }]);
    assert.deepEqual(extracurricularAccess.rows[0], { anon_select: false });
    assert.equal(extracurricularRls.rows[0]?.relrowsecurity, true);
    assert.deepEqual(reportSettings.rows[0], { kktp: null, category: 'general' });
    await database.query('UPDATE school_settings SET kktp = 75 WHERE id = 1');
    await database.query(`UPDATE subjects SET category = 'school_specific' WHERE name = 'Bahasa Indonesia'`);
    await assert.rejects(
      database.query('UPDATE school_settings SET kktp = 101 WHERE id = 1'),
      { code: '23514' }
    );
    await assert.rejects(
      database.query(`UPDATE subjects SET category = 'invalid' WHERE name = 'Bahasa Indonesia'`),
      { code: '23514' }
    );
    await assert.rejects(
      database.query(
        `INSERT INTO public.users (name, username, password_hash, role)
         VALUES ('Test', 'invalid-role', 'hash', 'student')`
      ),
      { code: '23514' }
    );
    await assert.rejects(
      database.query(
        `INSERT INTO public.extracurricular_assessments
           (student_id, term_id, activity, predicate)
         VALUES (1, 1, 'Melukis', 'invalid')`
      ),
      { code: '23514' }
    );
  } finally {
    await database.close();
  }
});

test('report category migration upgrades an existing database with constrained defaults', async () => {
  const migration = await readFile(
    new URL('../db/migrations/006_report_categories_kktp.sql', import.meta.url),
    'utf8'
  );
  const database = new PGlite();
  try {
    await database.exec(
      `CREATE TABLE school_settings (id INTEGER PRIMARY KEY);
       CREATE TABLE subjects (id INTEGER PRIMARY KEY, name TEXT NOT NULL);`
    );
    await database.exec(migration);
    await database.exec(migration);
    await database.exec(
      `INSERT INTO school_settings (id) VALUES (1);
       INSERT INTO subjects (id, name) VALUES (1, 'Bahasa Indonesia');`
    );
    const upgraded = await database.query<{ kktp: number | null; category: string }>(
      `SELECT school_settings.kktp, subjects.category
       FROM school_settings CROSS JOIN subjects`
    );
    assert.deepEqual(upgraded.rows, [{ kktp: null, category: 'general' }]);
    await assert.rejects(
      database.query('UPDATE school_settings SET kktp = 101 WHERE id = 1'),
      { code: '23514' }
    );
    await assert.rejects(
      database.query(`UPDATE subjects SET category = 'invalid' WHERE id = 1`),
      { code: '23514' }
    );
  } finally {
    await database.close();
  }
});
