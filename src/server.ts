import express, { type NextFunction, type Request, type Response } from 'express';
import ExcelJS from 'exceljs';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import {
  databaseConnectionMetadata,
  db,
  execute,
  many,
  one,
  transaction
} from './db.js';
import { safeDatabaseErrorMetadata } from './error-diagnostics.js';
import {
  assertDeletionAllowed,
  assertProtectedEditAllowed
} from './admin-edit-policy.js';
import {
  calculateSubjectScore,
  formatDate,
  phaseForGrade,
  type AssessmentKind,
  type AssessmentScore
} from './domain.js';
import { parseAttendanceWorkbook } from './attendance.js';
import {
  hasRole,
  parseHomeroomClassIds,
  parseRoles,
  parseTeachingAssignments,
  type Role,
  type TeachingAssignment
} from './user-roles.js';
import { validateLogoData } from './school-logo.js';
import { parseManualAttendance, presentDays } from './manual-attendance.js';

interface User {
  id: number;
  name: string;
  username: string;
  role: Role;
  roles: Role[];
}
interface AuthenticatedRequest extends Request {
  user?: User;
}

function optionalText(value: unknown, label: string, maxLength = 500): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > maxLength) {
    throw new Error(`${label} tidak valid (maksimal ${maxLength} karakter).`);
  }
  return value.trim() || null;
}

function optionalDate(value: unknown, label: string): string | null {
  if (value == null || value === '') return null;
  return safeDate(value, label);
}

class AuthenticationError extends Error {}

const app = express();
const port = Number(process.env.PORT ?? 3000);
const roleNames: Record<Role, string> = {
  subject_teacher: 'Guru mata pelajaran',
  homeroom_teacher: 'Wali kelas',
  principal: 'Kepala sekolah'
};

app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use(express.static(join(process.cwd(), 'public')));

function fail(res: Response, status: number, message: string): void {
  res.status(status).json({ error: message });
}

async function assertStudentClassAccess(user: User, classId: number): Promise<void> {
  if (hasRole(user.roles, 'principal')) return;
  if (
    (hasRole(user.roles, 'homeroom_teacher') &&
      await one(
        'SELECT 1 FROM homeroom_class_assignments WHERE user_id = ? AND class_id = ?',
        user.id,
        classId
      )) ||
    (hasRole(user.roles, 'subject_teacher') &&
      await one(
        'SELECT 1 FROM teacher_assignments WHERE user_id = ? AND class_id = ? LIMIT 1',
        user.id,
        classId
      ))
  ) {
    return;
  }
  throw new Error('Anda tidak memiliki akses ke biodata siswa pada rombel ini.');
}

function route(
  handler: (req: AuthenticatedRequest, res: Response) => void | Promise<void>
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => handler(req as AuthenticatedRequest, res))
      .catch(next);
  };
}

async function getUserFromCookie(req: Request): Promise<User | undefined> {
  const cookie = req.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('raport_session='));
  const token = cookie?.slice('raport_session='.length);
  if (!token) return undefined;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  return one<User>(
      `SELECT users.id, users.name, users.username, users.role,
              COALESCE(
                ARRAY_AGG(DISTINCT user_roles.role) FILTER (WHERE user_roles.role IS NOT NULL),
                ARRAY[users.role]
              ) AS roles
       FROM sessions JOIN users ON users.id = sessions.user_id
       LEFT JOIN user_roles ON user_roles.user_id = users.id
       WHERE sessions.token_hash = ? AND sessions.expires_at > CURRENT_TIMESTAMP
       GROUP BY users.id`,
      tokenHash
    );
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  void getUserFromCookie(req)
    .then((user) => {
      if (!user) {
        fail(res, 401, 'Silakan masuk terlebih dahulu.');
        return;
      }
      req.user = user;
      next();
    })
    .catch(next);
}

function requireRole(...roles: Role[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !roles.some((role) => hasRole(req.user!.roles, role))) {
      fail(res, 403, 'Aksi ini tidak diizinkan untuk peran Anda.');
      return;
    }
    next();
  };
}

function roleDescription(roles: readonly Role[]): string {
  return roles.map((role) => roleNames[role]).join(' · ');
}

async function audit(userId: number, action: string, entity: string, entityId?: number | string): Promise<void> {
  await execute('INSERT INTO audit_log (user_id, action, entity, entity_id) VALUES (?, ?, ?, ?)',
    userId,
    action,
    entity,
    entityId == null ? null : String(entityId)
  );
}

async function saveUserAccess(
  client: PoolClient,
  userId: number,
  roles: Role[],
  assignments: TeachingAssignment[],
  homeroomClassIds: number[]
): Promise<void> {
  if (assignments.length > 0 && !hasRole(roles, 'subject_teacher')) {
    throw new Error('Penugasan mata pelajaran hanya berlaku untuk guru mata pelajaran.');
  }
  if (homeroomClassIds.length > 0 && !hasRole(roles, 'homeroom_teacher')) {
    throw new Error('Penugasan kelas hanya berlaku untuk wali kelas.');
  }
  for (const assignment of assignments) {
    const match = await client.query(
      `SELECT classes.id FROM classes
       JOIN subjects ON subjects.id = $2
       WHERE classes.id = $1 AND classes.grade = subjects.grade AND classes.phase = subjects.phase`,
      [assignment.classId, assignment.subjectId]
    );
    if (!match.rows[0]) {
      throw new Error('Mata pelajaran harus sesuai dengan kelas/fase yang dipilih.');
    }
  }
  await client.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
  await client.query(
    'INSERT INTO user_roles (user_id, role) SELECT $1, unnest($2::text[])',
    [userId, roles]
  );
  await client.query('DELETE FROM teacher_assignments WHERE user_id = $1', [userId]);
  for (const classId of homeroomClassIds) {
    const match = await client.query('SELECT id FROM classes WHERE id = $1', [classId]);
    if (!match.rows[0]) throw new Error('Kelas wali tidak ditemukan.');
  }
  await client.query('DELETE FROM homeroom_class_assignments WHERE user_id = $1', [userId]);
  if (homeroomClassIds.length > 0) {
    await client.query(
      `INSERT INTO homeroom_class_assignments (user_id, class_id)
       SELECT $1, unnest($2::integer[])`,
      [userId, homeroomClassIds]
    );
  }
  if (assignments.length > 0) {
    await client.query(
      `INSERT INTO teacher_assignments (user_id, class_id, subject_id)
       SELECT $1, input.class_id, input.subject_id
       FROM UNNEST($2::integer[], $3::integer[]) AS input(class_id, subject_id)`,
      [
        userId,
        assignments.map((assignment) => assignment.classId),
        assignments.map((assignment) => assignment.subjectId)
      ]
    );
  }
}

async function assertHomeroomClassAccess(user: User, classId: number): Promise<void> {
  if (hasRole(user.roles, 'principal')) return;
  if (
    hasRole(user.roles, 'homeroom_teacher') &&
    (await one(
      'SELECT 1 FROM homeroom_class_assignments WHERE user_id = ? AND class_id = ?',
      user.id,
      classId
    ))
  ) {
    return;
  }
  throw new Error('Anda tidak ditugaskan sebagai wali kelas pada rombel ini.');
}

async function assertAssignedHomeroomClassAccess(user: User, classId: number): Promise<void> {
  if (
    hasRole(user.roles, 'homeroom_teacher') &&
    (await one(
      'SELECT 1 FROM homeroom_class_assignments WHERE user_id = ? AND class_id = ?',
      user.id,
      classId
    ))
  ) {
    return;
  }
  throw new Error('Anda tidak ditugaskan sebagai wali kelas pada rombel ini.');
}

async function assertTeachingAssignment(
  user: User,
  classId: number,
  subjectId: number
): Promise<void> {
  if (
    hasRole(user.roles, 'principal') ||
    (await one(
      `SELECT 1 FROM teacher_assignments
       WHERE user_id = ? AND class_id = ? AND subject_id = ?`,
      user.id,
      classId,
      subjectId
    ))
  ) {
    return;
  }
  throw new Error('Anda tidak ditugaskan mengajar mata pelajaran ini pada kelas tersebut.');
}

function requireText(value: unknown, label: string, maxLength = 200): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > maxLength) {
    throw new Error(`${label} wajib diisi (maksimal ${maxLength} karakter).`);
  }
  return value.trim();
}

function requireId(value: unknown, label: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error(`${label} tidak valid.`);
  return id;
}

function subjectCategory(value: unknown): 'general' | 'local_content' | 'school_specific' {
  const category = value ?? 'general';
  if (
    category !== 'general' &&
    category !== 'local_content' &&
    category !== 'school_specific'
  ) {
    throw new Error('Kategori mata pelajaran tidak valid.');
  }
  return category;
}

function safeDate(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} tidak valid.`);
  return formatDate(value);
}

async function createSession(userId: number, res: Response): Promise<void> {
  const token = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await execute(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, CURRENT_TIMESTAMP + INTERVAL '7 days')",
    tokenHash,
    userId
  );
  res.cookie('raport_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = scryptSync(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

async function issueToken(req: Request, res: Response): Promise<User> {
  const body = req.body as Record<string, unknown>;
  const username = requireText(body.username, 'Nama pengguna', 50).toLocaleLowerCase('id-ID');
  const password = requireText(body.password, 'Kata sandi', 200);
  const user = await one<User & { password_hash: string }>(
    'SELECT * FROM users WHERE username = ?',
    username
  );
  if (!user || !verifyPassword(password, user.password_hash)) {
    throw new AuthenticationError('Nama pengguna atau kata sandi tidak cocok.');
  }
  await createSession(user.id, res);
  const roles = await many<{ role: Role }>(
    'SELECT role FROM user_roles WHERE user_id = ? ORDER BY role',
    user.id
  );
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    roles: roles.length ? roles.map((item) => item.role) : [user.role]
  };
}

interface StudentRow {
  id: number;
  student_code: string;
  name: string;
  class_id: number;
  class_name: string;
  grade: number;
  phase: 'A' | 'B' | 'C';
}
interface ReportSubject {
  subjectId: number;
  name: string;
  category: 'general' | 'local_content' | 'school_specific';
  score: number | null;
  narrative: string | null;
  narrativeReviewed: boolean;
}

async function reportData(
  studentId: number,
  termId: number,
  includeExtracurricular = false
): Promise<{
  student: StudentRow;
  term: { id: number; academic_year: string; semester: number; starts_on: string; ends_on: string };
  subjects: ReportSubject[];
  sections: Record<string, string>;
  extracurricularAssessments: {
    id: number;
    activity: string;
    predicate: string;
    description: string;
  }[];
  attendance: Record<string, number>;
  state: string;
  issues: string[];
}> {
  const student = await one<StudentRow>(
      `SELECT students.id, students.student_code, students.name, students.class_id,
              classes.name AS class_name, classes.grade, classes.phase
       FROM students JOIN classes ON classes.id = students.class_id WHERE students.id = ?`,
      studentId
    );
  const term = await one<{
    id: number;
    academic_year: string;
    semester: number;
    starts_on: string;
    ends_on: string;
  }>('SELECT id, academic_year, semester, starts_on, ends_on FROM academic_terms WHERE id = ?', termId);
  if (!student || !term) throw new Error('Siswa atau periode tidak ditemukan.');

  const subjectRows = await many<{
    id: number;
    name: string;
    category: ReportSubject['category'];
  }>(
    'SELECT id, name, category FROM subjects WHERE grade = ? AND phase = ? ORDER BY name',
    student.grade,
    student.phase
  );
  const rules = await many<{
    subject_id: number;
    formative_weight: number;
    summative_weight: number;
  }>('SELECT subject_id, formative_weight, summative_weight FROM score_rules WHERE term_id = ?', termId);
  const ruleMap = new Map(
    rules.map((rule) => [
      rule.subject_id,
      { formativeWeight: rule.formative_weight, summativeWeight: rule.summative_weight }
    ])
  );
  const assessmentsBySubject = await many<{
    subject_id: number;
    kind: AssessmentKind;
    score: number;
    max_score: number;
  }>(
      `SELECT learning_objectives.subject_id, assessments.kind, assessments.score, assessments.max_score
       FROM assessments
       JOIN learning_objectives ON learning_objectives.id = assessments.objective_id
       WHERE assessments.student_id = ? AND assessments.term_id = ?`,
      studentId,
      termId
    );
  const narratives = await many<{
    subject_id: number;
    content: string;
    reviewed_at: string | null;
  }>(
    'SELECT subject_id, content, reviewed_at FROM narratives WHERE student_id = ? AND term_id = ?',
    studentId,
    termId
  );
  const narrativeMap = new Map(narratives.map((narrative) => [narrative.subject_id, narrative]));
  const subjects = subjectRows.map((subject) => {
    const scores = assessmentsBySubject
      .filter((assessment) => assessment.subject_id === subject.id)
      .map<AssessmentScore>((assessment) => ({
        kind: assessment.kind,
        score: assessment.score,
        maxScore: assessment.max_score
      }));
    const result = calculateSubjectScore(ruleMap.get(subject.id), scores);
    const narrative = narrativeMap.get(subject.id);
    return {
      subjectId: subject.id,
      name: subject.name,
      category: subject.category,
      score: result.score,
      narrative: narrative?.content ?? null,
      narrativeReviewed: Boolean(narrative?.reviewed_at)
    };
  });

  const sectionRows = await many<{ section_key: string; content: string }>(
    'SELECT section_key, content FROM report_sections WHERE student_id = ? AND term_id = ?',
    studentId,
    termId
  );
  const sections = Object.fromEntries(sectionRows.map((section) => [section.section_key, section.content]));
  const extracurricularAssessments = includeExtracurricular ? await many<{
    id: number;
    activity: string;
    predicate: string;
    description: string;
  }>(
    `SELECT id, activity, predicate, description FROM extracurricular_assessments
     WHERE student_id = ? AND term_id = ? ORDER BY activity`,
    studentId,
    termId
  ) : [];
  const counts = await many<{ status: string; count: string }>(
      `SELECT status, COUNT(*) AS count FROM attendance
       WHERE student_id = ? AND attendance_date BETWEEN ? AND ? GROUP BY status`,
      studentId,
      term.starts_on,
      term.ends_on
    );
  const attendance = { H: 0, A: 0, I: 0, S: 0 };
  for (const count of counts) attendance[count.status as keyof typeof attendance] = Number(count.count);
  const manualAttendance = await one<{
    effective_days: number;
    alpha_days: number;
    excused_days: number;
    sick_days: number;
  }>(
    `SELECT effective_days, alpha_days, excused_days, sick_days
     FROM attendance_summaries WHERE student_id = ? AND term_id = ?`,
    studentId,
    termId
  );
  if (manualAttendance) {
    attendance.H = presentDays(manualAttendance.effective_days, {
      alphaDays: manualAttendance.alpha_days,
      excusedDays: manualAttendance.excused_days,
      sickDays: manualAttendance.sick_days
    });
    attendance.A = manualAttendance.alpha_days;
    attendance.I = manualAttendance.excused_days;
    attendance.S = manualAttendance.sick_days;
  }

  const stateRow = await one<{ status: string }>(
    'SELECT status FROM report_states WHERE student_id = ? AND term_id = ?',
    studentId,
    termId
  );
  const issues: string[] = [];
  if (subjects.length === 0) issues.push('Belum ada mata pelajaran untuk kelas/fase ini.');
  for (const subject of subjects) {
    if (subject.score === null) issues.push(`Nilai ${subject.name} belum lengkap atau bobot belum diatur.`);
    if (!subject.narrative) issues.push(`Narasi ${subject.name} belum diisi.`);
    else if (!subject.narrativeReviewed) issues.push(`Narasi ${subject.name} belum ditinjau guru.`);
  }
  if (Object.values(attendance).reduce((sum, count) => sum + count, 0) === 0) {
    issues.push('Data kehadiran untuk periode ini belum diisi atau diimpor.');
  }

  return {
    student,
    term,
    subjects,
    sections,
    extracurricularAssessments,
    attendance,
    state: stateRow?.status ?? 'draft',
    issues
  };
}

async function assertReportDraft(studentId: number, termId: number): Promise<void> {
  const state = await one<{ status: string }>(
    'SELECT status FROM report_states WHERE student_id = ? AND term_id = ?',
    studentId,
    termId
  );
  if (state && state.status !== 'draft') {
    throw new Error('Data rapor dikunci setelah ditinjau wali kelas. Minta kepala sekolah mengembalikan rapor ke draf.');
  }
}

app.get(
  '/api/auth/status',
  route(async (_req, res) => {
    const userCount = await one<{ count: string }>('SELECT COUNT(*) AS count FROM users');
    res.json({
      needsSetup: Number(userCount?.count ?? 0) === 0,
      requiresSetupToken: process.env.NODE_ENV === 'production'
    });
  })
);

app.post(
  '/api/auth/setup',
  route(async (req, res) => {
    const currentCount = await one<{ count: string }>('SELECT COUNT(*) AS count FROM users');
    if (Number(currentCount?.count ?? 0) !== 0) {
      fail(res, 409, 'Pengaturan awal sudah selesai.');
      return;
    }
    if (process.env.NODE_ENV === 'production') {
      const expectedToken = process.env.INITIAL_SETUP_TOKEN;
      if (!expectedToken || expectedToken.length < 32) {
        fail(res, 503, 'Token setup awal minimal 32 karakter harus dikonfigurasi oleh operator.');
        return;
      }
      const submittedToken = typeof req.body.setupToken === 'string' ? req.body.setupToken : '';
      const expectedHash = createHash('sha256').update(expectedToken).digest();
      const submittedHash = createHash('sha256').update(submittedToken).digest();
      if (!timingSafeEqual(expectedHash, submittedHash)) {
        fail(res, 403, 'Token setup awal tidak valid.');
        return;
      }
    }
    const name = requireText(req.body.name, 'Nama kepala sekolah');
    const username = requireText(req.body.username, 'Nama pengguna', 50).toLocaleLowerCase('id-ID');
    const password = requireText(req.body.password, 'Kata sandi', 200);
    if (password.length < 12) throw new Error('Kata sandi harus memiliki minimal 12 karakter.');
    const userId = await transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [781246903]);
      const count = await client.query<{ count: string }>('SELECT COUNT(*) AS count FROM users');
      if (Number(count.rows[0]?.count ?? 0) !== 0) return null;
      const result = await client.query<{ id: number }>(
        'INSERT INTO users (name, username, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id',
        [name, username, hashPassword(password), 'principal']
      );
      const id = result.rows[0]!.id;
      await saveUserAccess(client, id, ['principal'], [], []);
      return id;
    });
    if (userId === null) {
      fail(res, 409, 'Pengaturan awal sudah selesai.');
      return;
    }
    await createSession(userId, res);
    res.status(201).json({
      user: { id: userId, name, username, role: 'principal', roles: ['principal'] },
      roleName: roleDescription(['principal'])
    });
  })
);

app.post(
  '/api/auth/login',
  route(async (req, res) => {
    try {
      const user = await issueToken(req, res);
      res.json({ user, roleName: roleDescription(user.roles) });
    } catch (error) {
      if (error instanceof AuthenticationError) {
        fail(res, 401, error.message);
        return;
      }
      throw error;
    }
  })
);

app.get(
  '/api/auth/me',
  requireAuth,
  route(async (req, res) => {
    res.json({ user: req.user, roleName: roleDescription(req.user!.roles) });
  })
);

app.post(
  '/api/auth/logout',
  requireAuth,
  route(async (req, res) => {
    const cookie = req.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('raport_session='));
    const token = cookie?.slice('raport_session='.length);
    if (token) {
      await execute('DELETE FROM sessions WHERE token_hash = ?',
        createHash('sha256').update(token).digest('hex')
      );
    }
    res.clearCookie('raport_session', { httpOnly: true, sameSite: 'lax', path: '/' });
    res.json({ ok: true });
  })
);

app.get(
  '/api/data',
  requireAuth,
  route(async (req, res) => {
    const user = req.user!;
    const restrictToTeachingAssignments =
      hasRole(user.roles, 'subject_teacher') && !hasRole(user.roles, 'principal');
    const classAccessChecks: string[] = [];
    const classAccessParameters: number[] = [];
    if (!hasRole(user.roles, 'principal') && hasRole(user.roles, 'homeroom_teacher')) {
      classAccessChecks.push(
        'EXISTS (SELECT 1 FROM homeroom_class_assignments WHERE user_id = ? AND class_id = classes.id)'
      );
      classAccessParameters.push(user.id);
    }
    if (!hasRole(user.roles, 'principal') && hasRole(user.roles, 'subject_teacher')) {
      classAccessChecks.push(
        'EXISTS (SELECT 1 FROM teacher_assignments WHERE user_id = ? AND class_id = classes.id)'
      );
      classAccessParameters.push(user.id);
    }
    const classFilter = classAccessChecks.length
      ? `WHERE (${classAccessChecks.join(' OR ')})`
      : '';
    const classes = await many(
      `SELECT classes.*, COUNT(students.id) AS student_count FROM classes
       LEFT JOIN students ON students.class_id = classes.id
       ${classFilter}
       GROUP BY classes.id ORDER BY grade, name`,
      ...classAccessParameters
    );
    const students = await many(
      `SELECT students.id, student_code, students.name, class_id, classes.name AS class_name,
              classes.grade, classes.phase FROM students JOIN classes ON classes.id = students.class_id
       ${classFilter}
       ORDER BY classes.grade, classes.name, students.name`,
      ...classAccessParameters
    );
    const subjects = await many(
      `SELECT * FROM subjects
       ${restrictToTeachingAssignments ? 'WHERE EXISTS (SELECT 1 FROM teacher_assignments WHERE user_id = ? AND subject_id = subjects.id)' : ''}
       ORDER BY grade, name`,
      ...(restrictToTeachingAssignments ? [user.id] : [])
    );
    const objectives = await many(
        `SELECT learning_objectives.*, subjects.name AS subject_name, subjects.grade, subjects.phase
         FROM learning_objectives JOIN subjects ON subjects.id = learning_objectives.subject_id
         ${restrictToTeachingAssignments ? 'WHERE EXISTS (SELECT 1 FROM teacher_assignments WHERE user_id = ? AND subject_id = subjects.id)' : ''}
         ORDER BY subjects.grade, subjects.name, learning_objectives.id`
         ,
        ...(restrictToTeachingAssignments ? [user.id] : [])
      );
    const terms = await many('SELECT * FROM academic_terms ORDER BY starts_on DESC');
    const rules = await many(
        `SELECT score_rules.*, subjects.name AS subject_name
         FROM score_rules JOIN subjects ON subjects.id = score_rules.subject_id`
      );
    const narratives = await many(
        `SELECT narratives.student_id, narratives.subject_id, narratives.term_id, narratives.content,
                narratives.reviewed_at, students.name AS student_name, subjects.name AS subject_name,
                academic_terms.academic_year, academic_terms.semester
         FROM narratives JOIN students ON students.id = narratives.student_id
         JOIN subjects ON subjects.id = narratives.subject_id
         JOIN academic_terms ON academic_terms.id = narratives.term_id
         ${restrictToTeachingAssignments ? 'WHERE EXISTS (SELECT 1 FROM teacher_assignments WHERE user_id = ? AND class_id = students.class_id AND subject_id = subjects.id)' : ''}
         ORDER BY narratives.updated_at DESC`,
        ...(restrictToTeachingAssignments ? [user.id] : [])
      );
    const assessments = hasRole(user.roles, 'subject_teacher')
      ? await many(
          `SELECT assessments.id, assessments.student_id, assessments.objective_id,
                  assessments.term_id, assessments.kind, assessments.title, assessments.score,
                  assessments.max_score, assessments.assessed_on,
                  learning_objectives.subject_id, learning_objectives.code AS objective_code,
                  subjects.name AS subject_name
           FROM assessments
           JOIN students ON students.id = assessments.student_id
           JOIN learning_objectives ON learning_objectives.id = assessments.objective_id
           JOIN subjects ON subjects.id = learning_objectives.subject_id
           ${restrictToTeachingAssignments ? 'WHERE EXISTS (SELECT 1 FROM teacher_assignments WHERE user_id = ? AND class_id = students.class_id AND subject_id = subjects.id)' : ''}
           ORDER BY assessments.assessed_on DESC, assessments.id DESC`,
          ...(restrictToTeachingAssignments ? [user.id] : [])
        )
      : [];
    const settings = await one(
      `SELECT name, logo_url, city, principal_name, npsn, address, postal_code,
              village, district, regency, province, website, email, kktp
       FROM school_settings WHERE id = 1`
    );
    const users =
      hasRole(user.roles, 'principal')
        ? await many(
            `SELECT users.id, users.name, users.username, users.role, users.created_at,
                    COALESCE(
                      ARRAY_AGG(DISTINCT user_roles.role) FILTER (WHERE user_roles.role IS NOT NULL),
                      ARRAY[users.role]
                    ) AS roles,
                    COALESCE(
                      JSON_AGG(DISTINCT JSONB_BUILD_OBJECT(
                        'classId', teacher_assignments.class_id,
                        'subjectId', teacher_assignments.subject_id
                      )) FILTER (WHERE teacher_assignments.class_id IS NOT NULL),
                      '[]'::json
                      ) AS teacher_assignments,
                      COALESCE(
                        (SELECT JSON_AGG(homeroom_class_assignments.class_id ORDER BY homeroom_class_assignments.class_id)
                         FROM homeroom_class_assignments
                         WHERE homeroom_class_assignments.user_id = users.id),
                        '[]'::json
                      ) AS homeroom_classes
             FROM users
             LEFT JOIN user_roles ON user_roles.user_id = users.id
             LEFT JOIN teacher_assignments ON teacher_assignments.user_id = users.id
             GROUP BY users.id ORDER BY users.name`
          )
        : [];
    const teacherAssignments = await many<TeachingAssignment>(
      'SELECT class_id AS "classId", subject_id AS "subjectId" FROM teacher_assignments WHERE user_id = ?',
      user.id
    );
    const homeroomClasses = await many<{ classId: number }>(
      'SELECT class_id AS "classId" FROM homeroom_class_assignments WHERE user_id = ?',
      user.id
    );
    const attendanceSummaries = await many(
      `SELECT attendance_summaries.student_id, attendance_summaries.term_id,
              attendance_summaries.effective_days, attendance_summaries.alpha_days,
              attendance_summaries.excused_days, attendance_summaries.sick_days,
              students.class_id
       FROM attendance_summaries JOIN students ON students.id = attendance_summaries.student_id
       JOIN classes ON classes.id = students.class_id
       ${classFilter}
       ORDER BY classes.grade, classes.name, students.name`
      ,
      ...classAccessParameters
    );
    const attendanceImports = await many(
      'SELECT imported_at, rows_added, rows_unchanged FROM attendance_imports ORDER BY id DESC LIMIT 5'
    );
    res.json({
      user: req.user,
      teacherAssignments,
      homeroomClasses: homeroomClasses.map((assignment) => assignment.classId),
      roleName: roleDescription(req.user!.roles),
      classes,
      students,
      subjects,
      objectives,
      terms,
      rules,
      assessments,
      narratives,
      settings,
      users,
      attendanceImports,
      attendanceSummaries
    });
  })
);

app.post(
  '/api/users',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const name = requireText(req.body.name, 'Nama lengkap');
    const username = requireText(req.body.username, 'Nama pengguna', 50).toLocaleLowerCase('id-ID');
    const password = requireText(req.body.password, 'Kata sandi', 200);
    const roles = parseRoles(
      req.body.roles ?? (typeof req.body.role === 'string' ? [req.body.role] : undefined)
    );
    const assignments = parseTeachingAssignments(req.body.teachingAssignments ?? []);
    const homeroomClassIds = parseHomeroomClassIds(req.body.homeroomClassIds ?? []);
    if (password.length < 12) throw new Error('Kata sandi harus memiliki minimal 12 karakter.');
    const userId = await transaction(async (client) => {
      const result = await client.query<{ id: number }>(
        'INSERT INTO users (name, username, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id',
        [name, username, hashPassword(password), roles[0]]
      );
      const id = result.rows[0]!.id;
      await saveUserAccess(client, id, roles, assignments, homeroomClassIds);
      return id;
    });
    await audit(req.user!.id, 'create_user', 'user', userId);
    res.status(201).json({ ok: true });
  })
);

app.put(
  '/api/users/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const userId = requireId(req.params.id, 'Pengguna');
    const name = requireText(req.body.name, 'Nama lengkap');
    const username = requireText(req.body.username, 'Nama pengguna', 50).toLocaleLowerCase('id-ID');
    const roles = parseRoles(
      req.body.roles ?? (typeof req.body.role === 'string' ? [req.body.role] : undefined)
    );
    const assignments = parseTeachingAssignments(req.body.teachingAssignments ?? []);
    const homeroomClassIds = parseHomeroomClassIds(req.body.homeroomClassIds ?? []);
    const password =
      typeof req.body.password === 'string' && req.body.password.length > 0
        ? requireText(req.body.password, 'Kata sandi', 200)
        : undefined;
    if (password && password.length < 12) throw new Error('Kata sandi harus memiliki minimal 12 karakter.');

    await transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [781246904]);
      const current = await client.query<{ role: Role }>(
        'SELECT role FROM users WHERE id = $1 FOR UPDATE',
        [userId]
      );
      if (!current.rows[0]) throw new Error('Pengguna tidak ditemukan.');
      const currentRoles = await client.query<{ role: Role }>(
        'SELECT role FROM user_roles WHERE user_id = $1',
        [userId]
      );
      const existingRoles = currentRoles.rows.length
        ? currentRoles.rows.map((item) => item.role)
        : [current.rows[0].role];
      if (hasRole(existingRoles, 'principal') && !hasRole(roles, 'principal')) {
        const principals = await client.query<{ count: string }>(
          "SELECT COUNT(*) AS count FROM user_roles WHERE role = 'principal'"
        );
        if (Number(principals.rows[0]?.count ?? 0) <= 1) {
          throw new Error('Tidak dapat mengubah peran kepala sekolah terakhir.');
        }
      }
      await client.query(
        `UPDATE users SET name = $1, username = $2, role = $3
         ${password ? ', password_hash = $4' : ''}
         WHERE id = $${password ? 5 : 4}`,
        password
          ? [name, username, roles[0], hashPassword(password), userId]
          : [name, username, roles[0], userId]
      );
      await saveUserAccess(client, userId, roles, assignments, homeroomClassIds);
      if (password) {
        const cookieToken = req.headers.cookie
          ?.split(';')
          .map((part) => part.trim())
          .find((part) => part.startsWith('raport_session='))
          ?.slice('raport_session='.length);
        const currentTokenHash =
          req.user!.id === userId && cookieToken
            ? createHash('sha256').update(cookieToken).digest('hex')
            : null;
        if (currentTokenHash) {
          await client.query(
            'DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2',
            [userId, currentTokenHash]
          );
        } else {
          await client.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
        }
      }
    });
    await audit(req.user!.id, 'update_user', 'user', userId);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/users/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const userId = requireId(req.params.id, 'Pengguna');
    await transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [781246904]);
      const current = await client.query<{ role: Role }>(
        'SELECT role FROM users WHERE id = $1 FOR UPDATE',
        [userId]
      );
      if (!current.rows[0]) throw new Error('Pengguna tidak ditemukan.');
      const related = await client.query(
        `SELECT 1 FROM sessions WHERE user_id = $1
         UNION ALL SELECT 1 FROM audit_log WHERE user_id = $1
         UNION ALL SELECT 1 FROM assessments WHERE created_by = $1
         UNION ALL SELECT 1 FROM attendance_imports WHERE imported_by = $1
         UNION ALL SELECT 1 FROM narratives WHERE reviewed_by = $1
         UNION ALL SELECT 1 FROM report_states WHERE homeroom_reviewed_by = $1
            OR approved_by = $1 OR finalized_by = $1
         LIMIT 1`,
        [userId]
      );
      assertDeletionAllowed('user', related.rows.length > 0);
      const currentRoles = await client.query<{ role: Role }>(
        'SELECT role FROM user_roles WHERE user_id = $1',
        [userId]
      );
      const existingRoles = currentRoles.rows.length
        ? currentRoles.rows.map((item) => item.role)
        : [current.rows[0].role];
      if (hasRole(existingRoles, 'principal')) {
        const principals = await client.query<{ count: string }>(
          "SELECT COUNT(*) AS count FROM user_roles WHERE role = 'principal'"
        );
        if (Number(principals.rows[0]?.count ?? 0) <= 1) {
          throw new Error('Kepala sekolah terakhir tidak dapat dihapus.');
        }
      }
      await client.query('DELETE FROM users WHERE id = $1', [userId]);
    });
    await audit(req.user!.id, 'delete_user', 'user', userId);
    res.json({ ok: true });
  })
);

app.post(
  '/api/settings',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const logoData = validateLogoData(req.body.logoData);
    const clearLogo = req.body.clearLogo === true || req.body.clearLogo === 'true';
    const currentSettings = await one<{ logo_url: string | null }>(
      'SELECT logo_url FROM school_settings WHERE id = 1'
    );
    const logoUrl = logoData ?? (clearLogo ? null : currentSettings?.logo_url ?? null);
    const rawKktp = req.body.kktp;
    const kktp = rawKktp == null || rawKktp === ''
      ? null
      : Number(rawKktp);
    if (kktp !== null && (!Number.isInteger(kktp) || kktp < 0 || kktp > 100)) {
      throw new Error('KKTP harus berupa bilangan bulat antara 0 dan 100.');
    }
    await execute(
      `UPDATE school_settings SET
         name = ?, logo_url = ?, city = ?, principal_name = ?, npsn = ?, address = ?,
         postal_code = ?, village = ?, district = ?, regency = ?, province = ?, website = ?, email = ?,
         kktp = ?
       WHERE id = 1`,
      optionalText(req.body.name, 'Nama sekolah', 250),
      logoUrl,
      optionalText(req.body.city, 'Kota', 250),
      optionalText(req.body.principalName, 'Nama kepala sekolah', 250),
      optionalText(req.body.npsn, 'NPSN', 30),
      optionalText(req.body.address, 'Alamat sekolah'),
      optionalText(req.body.postalCode, 'Kode pos', 20),
      optionalText(req.body.village, 'Desa/kelurahan', 150),
      optionalText(req.body.district, 'Kecamatan', 150),
      optionalText(req.body.regency, 'Kabupaten/kota', 150),
      optionalText(req.body.province, 'Provinsi', 150),
      optionalText(req.body.website, 'Website', 250),
      optionalText(req.body.email, 'E-mail', 250),
      kktp
    );
    await audit(req.user!.id, 'update_school_identity', 'school_settings');
    res.json({ ok: true });
  })
);

app.post(
  '/api/classes',
  requireAuth,
  requireRole('principal', 'homeroom_teacher'),
  route(async (req, res) => {
    const name = requireText(req.body.name, 'Nama rombel');
    const grade = Number(req.body.grade);
    const phase = phaseForGrade(grade);
    const teacher = req.body.homeroomTeacher
      ? requireText(req.body.homeroomTeacher, 'Nama wali kelas')
      : null;
    const classId = await transaction(async (client) => {
      const result = await client.query<{ id: number }>(
        'INSERT INTO classes (name, grade, phase, homeroom_teacher) VALUES ($1, $2, $3, $4) RETURNING id',
        [name, grade, phase, teacher]
      );
      const id = result.rows[0]!.id;
      if (hasRole(req.user!.roles, 'homeroom_teacher')) {
        await client.query(
          'INSERT INTO homeroom_class_assignments (user_id, class_id) VALUES ($1, $2)',
          [req.user!.id, id]
        );
      }
      return id;
    });
    await audit(req.user!.id, 'create_class', 'class', classId);
    res.status(201).json({ ok: true });
  })
);

app.put(
  '/api/classes/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const classId = requireId(req.params.id, 'Rombel');
    const name = requireText(req.body.name, 'Nama rombel');
    const grade = Number(req.body.grade);
    const phase = phaseForGrade(grade);
    const teacher = req.body.homeroomTeacher
      ? requireText(req.body.homeroomTeacher, 'Nama wali kelas')
      : null;
    const current = await one<{ name: string; grade: number }>(
      'SELECT name, grade FROM classes WHERE id = ?',
      classId
    );
    if (!current) throw new Error('Rombel tidak ditemukan.');
    if (
      (await one(
        `SELECT 1 FROM students JOIN report_states ON report_states.student_id = students.id
         WHERE students.class_id = ? AND report_states.status <> 'draft' LIMIT 1`,
        classId
      )) &&
      name !== current.name
    ) {
      assertProtectedEditAllowed('class-name', true);
    }
    if (current.grade !== grade) {
      assertProtectedEditAllowed(
        'class-grade',
        Boolean(await one(
          `SELECT 1 FROM students WHERE class_id = ?
           UNION ALL SELECT 1 FROM teacher_assignments WHERE class_id = ? LIMIT 1`,
          classId,
          classId
        ))
      );
    }
    await execute(
      'UPDATE classes SET name = ?, grade = ?, phase = ?, homeroom_teacher = ? WHERE id = ?',
      name,
      grade,
      phase,
      teacher,
      classId
    );
    await audit(req.user!.id, 'update_class', 'class', classId);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/classes/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const classId = requireId(req.params.id, 'Rombel');
    await transaction(async (client) => {
      const current = await client.query('SELECT id FROM classes WHERE id = $1 FOR UPDATE', [classId]);
      if (!current.rows[0]) throw new Error('Rombel tidak ditemukan.');
      const related = await client.query(
        `SELECT 1 FROM students WHERE class_id = $1
         UNION ALL SELECT 1 FROM teacher_assignments WHERE class_id = $1
         LIMIT 1`,
        [classId]
      );
      assertDeletionAllowed('class', related.rows.length > 0);
      await client.query('DELETE FROM classes WHERE id = $1', [classId]);
    });
    await audit(req.user!.id, 'delete_class', 'class', classId);
    res.json({ ok: true });
  })
);

app.post(
  '/api/students',
  requireAuth,
  requireRole('principal', 'homeroom_teacher'),
  route(async (req, res) => {
    const studentCode = requireText(req.body.studentCode, 'ID siswa', 50);
    const name = requireText(req.body.name, 'Nama siswa');
    const classId = Number(req.body.classId);
    if (!(await one('SELECT id FROM classes WHERE id = ?', classId))) {
      throw new Error('Rombel tidak ditemukan.');
    }
    await assertHomeroomClassAccess(req.user!, classId);
    const result = await one<{ id: number }>(
      'INSERT INTO students (student_code, name, class_id) VALUES (?, ?, ?) RETURNING id',
      studentCode,
      name,
      classId
    );
    await audit(req.user!.id, 'create_student', 'student', result!.id);
    res.status(201).json({ ok: true });
  })
);

app.get(
  '/api/students/:id/biodata',
  requireAuth,
  requireRole('principal', 'homeroom_teacher'),
  route(async (req, res) => {
    const studentId = requireId(req.params.id, 'Siswa');
    const student = await one(
      `SELECT students.id, students.student_code, students.name, students.class_id,
              students.nisn, students.birth_place, TO_CHAR(students.birth_date, 'YYYY-MM-DD') AS birth_date,
              students.gender, students.religion, students.previous_education, students.address,
              students.father_name, students.mother_name, students.father_occupation,
              students.mother_occupation, students.parent_street, students.parent_village,
              students.parent_district, students.parent_city, students.parent_province,
              students.guardian_name, students.guardian_occupation, students.guardian_address,
              students.photo_data,
              classes.name AS class_name, classes.grade, classes.phase
       FROM students JOIN classes ON classes.id = students.class_id WHERE students.id = ?`,
      studentId
    );
    if (!student) throw new Error('Siswa tidak ditemukan.');
    await assertHomeroomClassAccess(req.user!, Number(student.class_id));
    res.json({ student });
  })
);

app.put(
  '/api/students/:id/biodata',
  requireAuth,
  requireRole('principal', 'homeroom_teacher'),
  route(async (req, res) => {
    const studentId = requireId(req.params.id, 'Siswa');
    const current = await one<{ class_id: number; photo_data: string | null }>(
      'SELECT class_id, photo_data FROM students WHERE id = ?',
      studentId
    );
    if (!current) throw new Error('Siswa tidak ditemukan.');
    await assertHomeroomClassAccess(req.user!, current.class_id);
    const photoData = validateLogoData(req.body.photoData);
    const clearPhoto = req.body.clearPhoto === true || req.body.clearPhoto === 'true';
    await execute(
      `UPDATE students SET
         nisn = ?, birth_place = ?, birth_date = ?, gender = ?, religion = ?,
         previous_education = ?, address = ?, father_name = ?, mother_name = ?,
         father_occupation = ?, mother_occupation = ?, parent_street = ?, parent_village = ?,
         parent_district = ?, parent_city = ?, parent_province = ?, guardian_name = ?,
         guardian_occupation = ?, guardian_address = ?, photo_data = ?
       WHERE id = ?`,
      optionalText(req.body.nisn, 'NISN', 30),
      optionalText(req.body.birthPlace, 'Tempat lahir', 150),
      optionalDate(req.body.birthDate, 'Tanggal lahir'),
      optionalText(req.body.gender, 'Jenis kelamin', 30),
      optionalText(req.body.religion, 'Agama', 100),
      optionalText(req.body.previousEducation, 'Pendidikan sebelumnya', 200),
      optionalText(req.body.address, 'Alamat murid'),
      optionalText(req.body.fatherName, 'Nama ayah', 200),
      optionalText(req.body.motherName, 'Nama ibu', 200),
      optionalText(req.body.fatherOccupation, 'Pekerjaan ayah', 150),
      optionalText(req.body.motherOccupation, 'Pekerjaan ibu', 150),
      optionalText(req.body.parentStreet, 'Jalan orang tua'),
      optionalText(req.body.parentVillage, 'Desa/kelurahan orang tua', 150),
      optionalText(req.body.parentDistrict, 'Kecamatan orang tua', 150),
      optionalText(req.body.parentCity, 'Kabupaten/kota orang tua', 150),
      optionalText(req.body.parentProvince, 'Provinsi orang tua', 150),
      optionalText(req.body.guardianName, 'Nama wali', 200),
      optionalText(req.body.guardianOccupation, 'Pekerjaan wali', 150),
      optionalText(req.body.guardianAddress, 'Alamat wali'),
      photoData ?? (clearPhoto ? null : current.photo_data),
      studentId
    );
    await audit(req.user!.id, 'update_student_biodata', 'student', studentId);
    res.json({ ok: true });
  })
);

app.put(
  '/api/students/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const studentId = requireId(req.params.id, 'Siswa');
    const studentCode = requireText(req.body.studentCode, 'ID siswa', 50);
    const name = requireText(req.body.name, 'Nama siswa');
    const classId = requireId(req.body.classId, 'Rombel');
    const current = await one<{ class_id: number; student_code: string; name: string }>(
      'SELECT class_id, student_code, name FROM students WHERE id = ?',
      studentId
    );
    if (!current) throw new Error('Siswa tidak ditemukan.');
    if (!(await one('SELECT id FROM classes WHERE id = ?', classId))) {
      throw new Error('Rombel tidak ditemukan.');
    }
    if (current.class_id !== classId || current.student_code !== studentCode) {
      const hasHistory = Boolean(await one(
        `SELECT 1 FROM attendance WHERE student_id = ?
         UNION ALL SELECT 1 FROM assessments WHERE student_id = ?
         UNION ALL SELECT 1 FROM narratives WHERE student_id = ?
         UNION ALL SELECT 1 FROM report_states WHERE student_id = ? LIMIT 1`,
        studentId,
        studentId,
        studentId,
        studentId
      ));
      if (current.class_id !== classId) {
        assertProtectedEditAllowed('student-class', hasHistory);
      }
      if (current.student_code !== studentCode) {
        assertProtectedEditAllowed('student-code', hasHistory);
      }
    }
    if (
      current.name !== name &&
      (await one(
        "SELECT 1 FROM report_states WHERE student_id = ? AND status <> 'draft' LIMIT 1",
        studentId
      ))
    ) {
      assertProtectedEditAllowed('student-name', true);
    }
    await execute(
      'UPDATE students SET student_code = ?, name = ?, class_id = ? WHERE id = ?',
      studentCode,
      name,
      classId,
      studentId
    );
    await audit(req.user!.id, 'update_student', 'student', studentId);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/students/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const studentId = requireId(req.params.id, 'Siswa');
    await transaction(async (client) => {
      const current = await client.query('SELECT id FROM students WHERE id = $1 FOR UPDATE', [studentId]);
      if (!current.rows[0]) throw new Error('Siswa tidak ditemukan.');
      const related = await client.query(
        `SELECT 1 FROM attendance WHERE student_id = $1
         UNION ALL SELECT 1 FROM assessments WHERE student_id = $1
         UNION ALL SELECT 1 FROM narratives WHERE student_id = $1
         UNION ALL SELECT 1 FROM report_sections WHERE student_id = $1
         UNION ALL SELECT 1 FROM report_states WHERE student_id = $1
         LIMIT 1`,
        [studentId]
      );
      assertDeletionAllowed('student', related.rows.length > 0);
      await client.query('DELETE FROM students WHERE id = $1', [studentId]);
    });
    await audit(req.user!.id, 'delete_student', 'student', studentId);
    res.json({ ok: true });
  })
);

app.post(
  '/api/terms',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const academicYear = requireText(req.body.academicYear, 'Tahun ajaran', 20);
    const semester = Number(req.body.semester);
    if (![1, 2].includes(semester)) throw new Error('Semester harus 1 atau 2.');
    const startsOn = safeDate(req.body.startsOn, 'Tanggal mulai');
    const endsOn = safeDate(req.body.endsOn, 'Tanggal akhir');
    if (startsOn > endsOn) throw new Error('Tanggal mulai harus sebelum tanggal akhir.');
    const result = await one<{ id: number }>(
      'INSERT INTO academic_terms (academic_year, semester, starts_on, ends_on) VALUES (?, ?, ?, ?) RETURNING id',
      academicYear,
      semester,
      startsOn,
      endsOn
    );
    await audit(req.user!.id, 'create_term', 'term', result!.id);
    res.status(201).json({ ok: true });
  })
);

app.put(
  '/api/terms/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const termId = requireId(req.params.id, 'Periode');
    const academicYear = requireText(req.body.academicYear, 'Tahun ajaran', 20);
    const semester = Number(req.body.semester);
    if (![1, 2].includes(semester)) throw new Error('Semester harus 1 atau 2.');
    const startsOn = safeDate(req.body.startsOn, 'Tanggal mulai');
    const endsOn = safeDate(req.body.endsOn, 'Tanggal akhir');
    if (startsOn > endsOn) throw new Error('Tanggal mulai harus sebelum tanggal akhir.');
    const current = await one<{ starts_on: string; ends_on: string }>(
      'SELECT starts_on, ends_on FROM academic_terms WHERE id = ?',
      termId
    );
    if (!current) throw new Error('Periode tidak ditemukan.');
    const hasReferences = await one(
        `SELECT 1 FROM score_rules WHERE term_id = ?
         UNION ALL SELECT 1 FROM assessments WHERE term_id = ?
         UNION ALL SELECT 1 FROM narratives WHERE term_id = ?
         UNION ALL SELECT 1 FROM report_sections WHERE term_id = ?
         UNION ALL SELECT 1 FROM report_states WHERE term_id = ?
         UNION ALL SELECT 1 FROM attendance
           WHERE attendance_date BETWEEN ? AND ? OR attendance_date BETWEEN ? AND ?
         LIMIT 1`,
        termId,
        termId,
        termId,
        termId,
        termId,
        current.starts_on,
        current.ends_on,
        startsOn,
        endsOn
      );
    assertProtectedEditAllowed('term', Boolean(hasReferences));
    await execute(
      'UPDATE academic_terms SET academic_year = ?, semester = ?, starts_on = ?, ends_on = ? WHERE id = ?',
      academicYear,
      semester,
      startsOn,
      endsOn,
      termId
    );
    await audit(req.user!.id, 'update_term', 'term', termId);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/terms/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const termId = requireId(req.params.id, 'Periode');
    await transaction(async (client) => {
      const current = await client.query<{ starts_on: string; ends_on: string }>(
        'SELECT starts_on, ends_on FROM academic_terms WHERE id = $1 FOR UPDATE',
        [termId]
      );
      const term = current.rows[0];
      if (!term) throw new Error('Periode tidak ditemukan.');
      const related = await client.query(
        `SELECT 1 FROM score_rules WHERE term_id = $1
         UNION ALL SELECT 1 FROM assessments WHERE term_id = $1
         UNION ALL SELECT 1 FROM narratives WHERE term_id = $1
         UNION ALL SELECT 1 FROM report_sections WHERE term_id = $1
         UNION ALL SELECT 1 FROM report_states WHERE term_id = $1
         UNION ALL SELECT 1 FROM attendance
           WHERE attendance_date BETWEEN $2 AND $3
         LIMIT 1`,
        [termId, term.starts_on, term.ends_on]
      );
      assertDeletionAllowed('term', related.rows.length > 0);
      await client.query('DELETE FROM academic_terms WHERE id = $1', [termId]);
    });
    await audit(req.user!.id, 'delete_term', 'term', termId);
    res.json({ ok: true });
  })
);

app.post(
  '/api/subjects',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const name = requireText(req.body.name, 'Nama mata pelajaran');
    const grade = Number(req.body.grade);
    const phase = phaseForGrade(grade);
    const category = subjectCategory(req.body.category);
    if (
      await one(
          `SELECT 1 FROM students JOIN classes ON classes.id = students.class_id
           JOIN report_states ON report_states.student_id = students.id
           WHERE classes.grade = ? AND classes.phase = ? AND report_states.status <> 'draft' LIMIT 1`,
          grade,
          phase
        )
    ) {
      throw new Error('Mata pelajaran tidak dapat ditambah setelah rapor untuk kelas/fase ini mulai ditinjau.');
    }
    const result = await one<{ id: number }>(
      'INSERT INTO subjects (name, grade, phase, category) VALUES (?, ?, ?, ?) RETURNING id',
      name,
      grade,
      phase,
      category
    );
    await audit(req.user!.id, 'create_subject', 'subject', result!.id);
    res.status(201).json({ ok: true });
  })
);

app.put(
  '/api/subjects/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const subjectId = requireId(req.params.id, 'Mata pelajaran');
    const name = requireText(req.body.name, 'Nama mata pelajaran');
    const grade = Number(req.body.grade);
    const phase = phaseForGrade(grade);
    const category = subjectCategory(req.body.category);
    const current = await one<{ grade: number; phase: string; name: string }>(
      'SELECT grade, phase, name FROM subjects WHERE id = ?',
      subjectId
    );
    if (!current) throw new Error('Mata pelajaran tidak ditemukan.');
    if (
      current.name !== name &&
      (await one(
        `SELECT 1 FROM students JOIN classes ON classes.id = students.class_id
         JOIN report_states ON report_states.student_id = students.id
         WHERE classes.grade = ? AND classes.phase = ? AND report_states.status <> 'draft' LIMIT 1`,
        current.grade,
        current.phase
      ))
    ) {
      assertProtectedEditAllowed('subject-name', true);
    }
    if (current.grade !== grade) {
      const hasReferences = await one(
        `SELECT 1 FROM learning_objectives WHERE subject_id = ?
         UNION ALL SELECT 1 FROM score_rules WHERE subject_id = ?
         UNION ALL SELECT 1 FROM narratives WHERE subject_id = ?
         UNION ALL SELECT 1 FROM teacher_assignments WHERE subject_id = ? LIMIT 1`,
        subjectId,
        subjectId,
        subjectId,
        subjectId
      );
      assertProtectedEditAllowed('subject-grade', Boolean(hasReferences));
    }
    await execute(
      'UPDATE subjects SET name = ?, grade = ?, phase = ?, category = ? WHERE id = ?',
      name,
      grade,
      phase,
      category,
      subjectId
    );
    await audit(req.user!.id, 'update_subject', 'subject', subjectId);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/subjects/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const subjectId = requireId(req.params.id, 'Mata pelajaran');
    await transaction(async (client) => {
      const current = await client.query<{ grade: number; phase: string }>(
        'SELECT grade, phase FROM subjects WHERE id = $1 FOR UPDATE',
        [subjectId]
      );
      const subject = current.rows[0];
      if (!subject) throw new Error('Mata pelajaran tidak ditemukan.');
      const related = await client.query(
        `SELECT 1 FROM learning_objectives WHERE subject_id = $1
         UNION ALL SELECT 1 FROM score_rules WHERE subject_id = $1
         UNION ALL SELECT 1 FROM narratives WHERE subject_id = $1
         UNION ALL SELECT 1 FROM teacher_assignments WHERE subject_id = $1
         UNION ALL SELECT 1 FROM students
           JOIN classes ON classes.id = students.class_id
           JOIN report_states ON report_states.student_id = students.id
           WHERE classes.grade = $2 AND classes.phase = $3
         LIMIT 1`,
        [subjectId, subject.grade, subject.phase]
      );
      assertDeletionAllowed('subject', related.rows.length > 0);
      await client.query('DELETE FROM subjects WHERE id = $1', [subjectId]);
    });
    await audit(req.user!.id, 'delete_subject', 'subject', subjectId);
    res.json({ ok: true });
  })
);

app.post(
  '/api/objectives',
  requireAuth,
  requireRole('principal', 'subject_teacher'),
  route(async (req, res) => {
    const subjectId = Number(req.body.subjectId);
    const code = req.body.code ? requireText(req.body.code, 'Kode TP', 40) : null;
    const description = requireText(req.body.description, 'Deskripsi TP', 1000);
    if (!(await one('SELECT id FROM subjects WHERE id = ?', subjectId))) {
      throw new Error('Mata pelajaran tidak ditemukan.');
    }
    if (
      hasRole(req.user!.roles, 'subject_teacher') &&
      !hasRole(req.user!.roles, 'principal') &&
      !(await one(
        'SELECT 1 FROM teacher_assignments WHERE user_id = ? AND subject_id = ? LIMIT 1',
        req.user!.id,
        subjectId
      ))
    ) {
      throw new Error('Anda hanya dapat menambahkan TP untuk mata pelajaran yang ditugaskan.');
    }
    const result = await one<{ id: number }>(
      'INSERT INTO learning_objectives (subject_id, code, description) VALUES (?, ?, ?) RETURNING id',
      subjectId,
      code,
      description
    );
    await audit(req.user!.id, 'create_objective', 'objective', result!.id);
    res.status(201).json({ ok: true });
  })
);

app.put(
  '/api/objectives/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const objectiveId = requireId(req.params.id, 'Tujuan pembelajaran');
    const subjectId = requireId(req.body.subjectId, 'Mata pelajaran');
    const code = req.body.code ? requireText(req.body.code, 'Kode TP', 40) : null;
    const description = requireText(req.body.description, 'Deskripsi TP', 1000);
    const current = await one<{ subject_id: number; code: string | null; description: string }>(
      'SELECT subject_id, code, description FROM learning_objectives WHERE id = ?',
      objectiveId
    );
    if (!current) throw new Error('Tujuan pembelajaran tidak ditemukan.');
    if (!(await one('SELECT id FROM subjects WHERE id = ?', subjectId))) {
      throw new Error('Mata pelajaran tidak ditemukan.');
    }
    if (
      current.subject_id !== subjectId ||
      current.code !== code ||
      current.description !== description
    ) {
      assertProtectedEditAllowed(
        'objective',
        Boolean(await one('SELECT 1 FROM assessments WHERE objective_id = ? LIMIT 1', objectiveId))
      );
    }
    await execute(
      'UPDATE learning_objectives SET subject_id = ?, code = ?, description = ? WHERE id = ?',
      subjectId,
      code,
      description,
      objectiveId
    );
    await audit(req.user!.id, 'update_objective', 'objective', objectiveId);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/objectives/:id',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const objectiveId = requireId(req.params.id, 'Tujuan pembelajaran');
    await transaction(async (client) => {
      const current = await client.query(
        'SELECT id FROM learning_objectives WHERE id = $1 FOR UPDATE',
        [objectiveId]
      );
      if (!current.rows[0]) throw new Error('Tujuan pembelajaran tidak ditemukan.');
      const related = await client.query(
        'SELECT 1 FROM assessments WHERE objective_id = $1 LIMIT 1',
        [objectiveId]
      );
      assertDeletionAllowed('objective', related.rows.length > 0);
      await client.query('DELETE FROM learning_objectives WHERE id = $1', [objectiveId]);
    });
    await audit(req.user!.id, 'delete_objective', 'objective', objectiveId);
    res.json({ ok: true });
  })
);

app.post(
  '/api/score-rules',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const termId = Number(req.body.termId);
    const subjectId = Number(req.body.subjectId);
    const formativeWeight = Number(req.body.formativeWeight);
    const summativeWeight = Number(req.body.summativeWeight);
    if (
      !Number.isFinite(formativeWeight) ||
      !Number.isFinite(summativeWeight) ||
      formativeWeight < 0 ||
      summativeWeight < 0 ||
      formativeWeight + summativeWeight !== 100
    ) {
      throw new Error('Bobot formatif dan sumatif harus berjumlah tepat 100%.');
    }
    if (
      !(await one('SELECT id FROM academic_terms WHERE id = ?', termId)) ||
      !(await one('SELECT id FROM subjects WHERE id = ?', subjectId))
    ) {
      throw new Error('Periode atau mata pelajaran tidak ditemukan.');
    }
    if (
      await one(
          "SELECT 1 FROM report_states WHERE term_id = ? AND status <> 'draft' LIMIT 1"
          ,
          termId
        )
    ) {
      throw new Error('Bobot tidak dapat diubah setelah rapor periode ini mulai ditinjau.');
    }
    await execute(
      `INSERT INTO score_rules (term_id, subject_id, formative_weight, summative_weight)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(term_id, subject_id) DO UPDATE SET
         formative_weight = excluded.formative_weight,
         summative_weight = excluded.summative_weight,
         updated_at = CURRENT_TIMESTAMP`,
      termId,
      subjectId,
      formativeWeight,
      summativeWeight
    );
    await audit(req.user!.id, 'update_score_rule', 'score_rule', `${termId}:${subjectId}`);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/score-rules/:termId/:subjectId',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const termId = requireId(req.params.termId, 'Periode');
    const subjectId = requireId(req.params.subjectId, 'Mata pelajaran');
    await transaction(async (client) => {
      const current = await client.query(
        'SELECT term_id FROM score_rules WHERE term_id = $1 AND subject_id = $2 FOR UPDATE',
        [termId, subjectId]
      );
      if (!current.rows[0]) throw new Error('Bobot nilai tidak ditemukan.');
      const related = await client.query(
        "SELECT 1 FROM report_states WHERE term_id = $1 AND status <> 'draft' LIMIT 1",
        [termId]
      );
      assertDeletionAllowed('score-rule', related.rows.length > 0);
      await client.query(
        'DELETE FROM score_rules WHERE term_id = $1 AND subject_id = $2',
        [termId, subjectId]
      );
    });
    await audit(req.user!.id, 'delete_score_rule', 'score_rule', `${termId}:${subjectId}`);
    res.json({ ok: true });
  })
);

app.post(
  '/api/assessments',
  requireAuth,
  requireRole('subject_teacher'),
  route(async (req, res) => {
    const studentId = Number(req.body.studentId);
    const objectiveId = Number(req.body.objectiveId);
    const termId = Number(req.body.termId);
    const includeAssessment =
      req.body.includeAssessment === undefined ||
      req.body.includeAssessment === true ||
      req.body.includeAssessment === 'true';
    const narrative = optionalText(req.body.narrative, 'Narasi capaian', 2000);
    if (!includeAssessment && !narrative) {
      throw new Error('Isi narasi atau aktifkan pencatatan asesmen.');
    }
    let kind: AssessmentKind | undefined;
    let title: string | undefined;
    let score: number | undefined;
    let maxScore: number | undefined;
    let assessedOn: string | undefined;
    if (includeAssessment) {
      kind = req.body.kind as AssessmentKind;
      title = requireText(req.body.title, 'Nama penilaian', 150);
      score = Number(req.body.score);
      maxScore = Number(req.body.maxScore);
      assessedOn = safeDate(req.body.assessedOn, 'Tanggal penilaian');
      if (!['formative', 'summative'].includes(kind)) {
        throw new Error('Jenis penilaian tidak valid.');
      }
      if (
        req.body.score == null || req.body.score === '' ||
        req.body.maxScore == null || req.body.maxScore === '' ||
        !Number.isFinite(score) || !Number.isFinite(maxScore) ||
        score < 0 || score > maxScore
      ) {
        throw new Error('Nilai harus berada di antara 0 dan nilai maksimal.');
      }
    }
    const relationship = await one<{ id: number; class_id: number; subject_id: number }>(
      `SELECT students.id, students.class_id, learning_objectives.subject_id
       FROM students
       JOIN classes ON classes.id = students.class_id
       JOIN learning_objectives ON learning_objectives.id = ?
       JOIN subjects ON subjects.id = learning_objectives.subject_id
       WHERE students.id = ? AND classes.grade = subjects.grade AND classes.phase = subjects.phase`,
      objectiveId,
      studentId
    );
    if (!relationship) throw new Error('TP dan siswa harus berasal dari kelas/fase yang sama.');
    await assertTeachingAssignment(req.user!, relationship.class_id, relationship.subject_id);
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode tidak ditemukan.');
    }
    await assertReportDraft(studentId, termId);
    const assessmentId = await transaction(async (client) => {
      let id: number | null = null;
      if (includeAssessment) {
        await client.query('SELECT id FROM students WHERE id = $1 FOR UPDATE', [studentId]);
        const existingAssessment = await client.query(
          `SELECT id FROM assessments
           WHERE student_id = $1 AND objective_id = $2 AND term_id = $3
           LIMIT 1`,
          [studentId, objectiveId, termId]
        );
        if (existingAssessment.rows.length) {
          throw new Error(
            'Nilai untuk TP ini sudah diinput. Pilih Update pada nilai yang tercatat untuk mengoreksi nilai.'
          );
        }
        const result = await client.query<{ id: number }>(
          `INSERT INTO assessments
           (student_id, objective_id, term_id, kind, title, score, max_score, assessed_on, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [studentId, objectiveId, termId, kind, title, score, maxScore, assessedOn, req.user!.id]
        );
        id = result.rows[0]!.id;
      }
      if (narrative) {
        await client.query(
          `INSERT INTO narratives (student_id, subject_id, term_id, content, reviewed_by, reviewed_at)
           VALUES ($1, $2, $3, $4, NULL, NULL)
           ON CONFLICT(student_id, subject_id, term_id) DO UPDATE SET
             content = excluded.content, reviewed_by = NULL, reviewed_at = NULL,
             updated_at = CURRENT_TIMESTAMP`,
          [studentId, relationship.subject_id, termId, narrative]
        );
      }
      return id;
    });
    if (assessmentId !== null) {
      await audit(req.user!.id, 'record_assessment', 'assessment', assessmentId);
    }
    if (narrative) {
      await audit(
        req.user!.id,
        'save_narrative',
        'narrative',
        `${studentId}:${relationship.subject_id}:${termId}`
      );
    }
    res.status(201).json({ ok: true });
  })
);

app.put(
  '/api/assessments/:id',
  requireAuth,
  requireRole('subject_teacher'),
  route(async (req, res) => {
    const assessmentId = requireId(req.params.id, 'Asesmen');
    const studentId = requireId(req.body.studentId, 'Siswa');
    const objectiveId = requireId(req.body.objectiveId, 'Tujuan pembelajaran');
    const termId = requireId(req.body.termId, 'Periode');
    const includeAssessment =
      req.body.includeAssessment === undefined ||
      req.body.includeAssessment === true ||
      req.body.includeAssessment === 'true';
    const narrative = optionalText(req.body.narrative, 'Narasi capaian', 2000);
    if (!includeAssessment && !narrative) {
      throw new Error('Isi narasi atau aktifkan pencatatan asesmen.');
    }

    let kind: AssessmentKind | undefined;
    let title: string | undefined;
    let score: number | undefined;
    let maxScore: number | undefined;
    let assessedOn: string | undefined;
    if (includeAssessment) {
      kind = req.body.kind as AssessmentKind;
      title = requireText(req.body.title, 'Nama penilaian', 150);
      score = Number(req.body.score);
      maxScore = Number(req.body.maxScore);
      assessedOn = safeDate(req.body.assessedOn, 'Tanggal penilaian');
      if (!['formative', 'summative'].includes(kind)) {
        throw new Error('Jenis penilaian tidak valid.');
      }
      if (
        req.body.score == null || req.body.score === '' ||
        req.body.maxScore == null || req.body.maxScore === '' ||
        !Number.isFinite(score) || !Number.isFinite(maxScore) ||
        score < 0 || score > maxScore
      ) {
        throw new Error('Nilai harus berada di antara 0 dan nilai maksimal.');
      }
    }

    const existing = await one<{
      student_id: number;
      objective_id: number;
      term_id: number;
    }>(
      'SELECT student_id, objective_id, term_id FROM assessments WHERE id = ?',
      assessmentId
    );
    if (!existing) throw new Error('Asesmen tidak ditemukan.');
    if (
      existing.student_id !== studentId ||
      existing.objective_id !== objectiveId ||
      existing.term_id !== termId
    ) {
      throw new Error('Asesmen tidak sesuai dengan siswa, TP, atau periode yang dipilih.');
    }
    const relationship = await one<{ class_id: number; subject_id: number }>(
      `SELECT students.class_id, learning_objectives.subject_id
       FROM students
       JOIN classes ON classes.id = students.class_id
       JOIN learning_objectives ON learning_objectives.id = ?
       JOIN subjects ON subjects.id = learning_objectives.subject_id
       WHERE students.id = ? AND classes.grade = subjects.grade AND classes.phase = subjects.phase`,
      objectiveId,
      studentId
    );
    if (!relationship) throw new Error('TP dan siswa harus berasal dari kelas/fase yang sama.');
    await assertTeachingAssignment(req.user!, relationship.class_id, relationship.subject_id);
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode tidak ditemukan.');
    }
    await assertReportDraft(studentId, termId);

    await transaction(async (client) => {
      if (includeAssessment) {
        await client.query(
          `UPDATE assessments
           SET kind = $1, title = $2, score = $3, max_score = $4, assessed_on = $5
           WHERE id = $6`,
          [kind, title, score, maxScore, assessedOn, assessmentId]
        );
      }
      if (narrative) {
        await client.query(
          `INSERT INTO narratives (student_id, subject_id, term_id, content, reviewed_by, reviewed_at)
           VALUES ($1, $2, $3, $4, NULL, NULL)
           ON CONFLICT(student_id, subject_id, term_id) DO UPDATE SET
             content = excluded.content, reviewed_by = NULL, reviewed_at = NULL,
             updated_at = CURRENT_TIMESTAMP`,
          [studentId, relationship.subject_id, termId, narrative]
        );
      }
    });
    if (includeAssessment) {
      await audit(req.user!.id, 'update_assessment', 'assessment', assessmentId);
    }
    if (narrative) {
      await audit(
        req.user!.id,
        'save_narrative',
        'narrative',
        `${studentId}:${relationship.subject_id}:${termId}`
      );
    }
    res.json({ ok: true });
  })
);

app.post(
  '/api/narratives',
  requireAuth,
  requireRole('subject_teacher'),
  route(async (req, res) => {
    const studentId = Number(req.body.studentId);
    const subjectId = Number(req.body.subjectId);
    const termId = Number(req.body.termId);
    const content = requireText(req.body.content, 'Narasi', 2000);
    const relationship = await one<{ id: number; class_id: number; subject_id: number }>(
        `SELECT students.id, students.class_id, subjects.id AS subject_id
         FROM students JOIN classes ON classes.id = students.class_id
         JOIN subjects ON subjects.id = ? WHERE students.id = ?
         AND classes.grade = subjects.grade AND classes.phase = subjects.phase`,
        subjectId,
        studentId
      );
    if (!relationship) throw new Error('Siswa dan mata pelajaran harus berada pada kelas/fase yang sama.');
      await assertTeachingAssignment(req.user!, relationship.class_id, relationship.subject_id);
    await assertReportDraft(studentId, termId);
    await execute(
      `INSERT INTO narratives (student_id, subject_id, term_id, content, reviewed_by, reviewed_at)
       VALUES (?, ?, ?, ?, NULL, NULL)
       ON CONFLICT(student_id, subject_id, term_id) DO UPDATE SET
         content = excluded.content, reviewed_by = NULL, reviewed_at = NULL, updated_at = CURRENT_TIMESTAMP`,
      studentId,
      subjectId,
      termId,
      content
    );
    await audit(req.user!.id, 'save_narrative', 'narrative', `${studentId}:${subjectId}:${termId}`);
    res.json({ ok: true });
  })
);

app.post(
  '/api/narratives/:studentId/:subjectId/:termId/review',
  requireAuth,
  requireRole('subject_teacher'),
  route(async (req, res) => {
    const studentId = Number(req.params.studentId);
    const subjectId = Number(req.params.subjectId);
    const relationship = await one<{ class_id: number }>(
      `SELECT students.class_id FROM narratives
       JOIN students ON students.id = narratives.student_id
       WHERE narratives.student_id = ? AND narratives.subject_id = ? AND narratives.term_id = ?`,
      studentId,
      subjectId,
      Number(req.params.termId)
    );
    if (!relationship) throw new Error('Narasi belum tersedia untuk ditinjau.');
    await assertTeachingAssignment(req.user!, relationship.class_id, subjectId);
    const changes = await execute(
        `UPDATE narratives SET reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
         WHERE student_id = ? AND subject_id = ? AND term_id = ?`,
        req.user!.id,
        studentId,
        subjectId,
        Number(req.params.termId)
      );
    if (changes === 0) throw new Error('Narasi belum tersedia untuk ditinjau.');
    await audit(req.user!.id, 'review_narrative', 'narrative', `${req.params.studentId}:${req.params.subjectId}`);
    res.json({ ok: true });
  })
);

app.post(
  '/api/report-sections',
  requireAuth,
  requireRole('homeroom_teacher'),
  route(async (req, res) => {
    const studentId = Number(req.body.studentId);
    const termId = Number(req.body.termId);
    const sectionKey = req.body.sectionKey as string;
    if (!['kokurikuler', 'profil', 'ekstrakurikuler', 'catatan_wali_kelas'].includes(sectionKey)) {
      throw new Error('Bagian rapor tidak valid.');
    }
    const content =
      req.body.content === '' ? '' : requireText(req.body.content, 'Isi bagian rapor', 4000);
    if (
      !(await one('SELECT id FROM students WHERE id = ?', studentId)) ||
      !(await one('SELECT id FROM academic_terms WHERE id = ?', termId))
    ) {
      throw new Error('Siswa atau periode tidak ditemukan.');
    }
    const studentClass = await one<{ class_id: number }>(
      'SELECT class_id FROM students WHERE id = ?',
      studentId
    );
    if (!studentClass) throw new Error('Siswa tidak ditemukan.');
    await assertHomeroomClassAccess(req.user!, studentClass.class_id);
    await assertReportDraft(studentId, termId);
    await execute(
      `INSERT INTO report_sections (student_id, term_id, section_key, content, updated_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(student_id, term_id, section_key) DO UPDATE SET
         content = excluded.content, updated_by = excluded.updated_by,
         updated_at = CURRENT_TIMESTAMP`,
      studentId,
      termId,
      sectionKey,
      content,
      req.user!.id
    );
    await audit(req.user!.id, 'save_report_section', 'report_section', `${studentId}:${sectionKey}`);
    res.json({ ok: true });
  })
);

app.get(
  '/api/homeroom/notes',
  requireAuth,
  requireRole('homeroom_teacher'),
  route(async (req, res) => {
    const termId = requireId(req.query.termId, 'Periode');
    const classId = requireId(req.query.classId, 'Rombel');
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode akademik tidak ditemukan.');
    }
    await assertAssignedHomeroomClassAccess(req.user!, classId);
    const notes = await many(
      `SELECT students.id AS student_id, students.student_code, students.name AS student_name,
              students.class_id, classes.name AS class_name, report_sections.content,
              report_states.status
       FROM students
       JOIN classes ON classes.id = students.class_id
       LEFT JOIN report_sections
         ON report_sections.student_id = students.id
        AND report_sections.term_id = ?
        AND report_sections.section_key = 'catatan_wali_kelas'
       LEFT JOIN report_states
         ON report_states.student_id = students.id AND report_states.term_id = ?
       WHERE students.class_id = ?
       ORDER BY students.name`,
      termId,
      termId,
      classId
    );
    res.json({ notes });
  })
);

app.post(
  '/api/homeroom/notes',
  requireAuth,
  requireRole('homeroom_teacher'),
  route(async (req, res) => {
    const studentId = requireId(req.body.studentId, 'Siswa');
    const termId = requireId(req.body.termId, 'Periode');
    const content = optionalText(req.body.content, 'Catatan wali kelas', 4000);
    const student = await one<{ class_id: number }>(
      'SELECT class_id FROM students WHERE id = ?',
      studentId
    );
    if (!student) throw new Error('Siswa tidak ditemukan.');
    await assertAssignedHomeroomClassAccess(req.user!, student.class_id);
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode akademik tidak ditemukan.');
    }
    await assertReportDraft(studentId, termId);
    if (content) {
      await execute(
        `INSERT INTO report_sections
           (student_id, term_id, section_key, content, updated_by)
         VALUES (?, ?, 'catatan_wali_kelas', ?, ?)
         ON CONFLICT(student_id, term_id, section_key) DO UPDATE SET
           content = excluded.content, updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP`,
        studentId,
        termId,
        content,
        req.user!.id
      );
    } else {
      await execute(
        `DELETE FROM report_sections
         WHERE student_id = ? AND term_id = ? AND section_key = 'catatan_wali_kelas'`,
        studentId,
        termId
      );
    }
    await audit(req.user!.id, 'save_homeroom_note', 'report_section', `${studentId}:${termId}`);
    res.json({ ok: true });
  })
);

app.post(
  '/api/homeroom/notes/bulk',
  requireAuth,
  requireRole('homeroom_teacher'),
  route(async (req, res) => {
    const classId = requireId(req.body.classId, 'Rombel');
    const termId = requireId(req.body.termId, 'Periode');
    const content = requireText(req.body.content, 'Catatan wali kelas', 4000);
    await assertAssignedHomeroomClassAccess(req.user!, classId);
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode akademik tidak ditemukan.');
    }
    const savedCount = await transaction(async (client) => {
      const result = await client.query<{ student_id: number }>(
        `INSERT INTO report_sections
           (student_id, term_id, section_key, content, updated_by)
         SELECT students.id, $2, 'catatan_wali_kelas', $3, $4
         FROM students
         WHERE students.class_id = $1
           AND NOT EXISTS (
             SELECT 1 FROM report_sections
             WHERE report_sections.student_id = students.id
               AND report_sections.term_id = $2
               AND report_sections.section_key = 'catatan_wali_kelas'
               AND BTRIM(report_sections.content) <> ''
           )
           AND NOT EXISTS (
             SELECT 1 FROM report_states
             WHERE report_states.student_id = students.id
               AND report_states.term_id = $2
               AND report_states.status <> 'draft'
           )
         ON CONFLICT (student_id, term_id, section_key) DO UPDATE SET
           content = excluded.content, updated_by = excluded.updated_by,
           updated_at = CURRENT_TIMESTAMP
         WHERE BTRIM(report_sections.content) = ''
         RETURNING student_id`,
        [classId, termId, content, req.user!.id]
      );
      return result.rows.length;
    });
    if (savedCount) {
      await audit(
        req.user!.id,
        'bulk_save_homeroom_notes',
        'report_section',
        `${classId}:${termId}:${savedCount}`
      );
    }
    res.json({ ok: true, savedCount });
  })
);

app.get(
  '/api/extracurricular-assessments',
  requireAuth,
  requireRole('homeroom_teacher'),
  route(async (req, res) => {
    const termId = requireId(req.query.termId, 'Periode');
    const classId = requireId(req.query.classId, 'Rombel');
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode akademik tidak ditemukan.');
    }
    await assertAssignedHomeroomClassAccess(req.user!, classId);
    const assessments = await many(
      `SELECT extracurricular_assessments.id, extracurricular_assessments.student_id,
              students.name AS student_name, students.student_code, students.class_id,
              extracurricular_assessments.activity, extracurricular_assessments.predicate,
              extracurricular_assessments.description, report_states.status AS report_status
       FROM extracurricular_assessments
       JOIN students ON students.id = extracurricular_assessments.student_id
       LEFT JOIN report_states
         ON report_states.student_id = extracurricular_assessments.student_id
        AND report_states.term_id = extracurricular_assessments.term_id
       WHERE students.class_id = ? AND extracurricular_assessments.term_id = ?
       ORDER BY students.name, extracurricular_assessments.activity`,
      classId,
      termId
    );
    res.json({ assessments });
  })
);

app.post(
  '/api/extracurricular-assessments',
  requireAuth,
  requireRole('homeroom_teacher'),
  route(async (req, res) => {
    const id =
      req.body.id == null || req.body.id === ''
        ? null
        : requireId(req.body.id, 'Nilai ekstrakurikuler');
    const studentId = requireId(req.body.studentId, 'Siswa');
    const termId = requireId(req.body.termId, 'Periode');
    const activity = requireText(req.body.activity, 'Nama kegiatan', 120);
    const predicate = requireText(req.body.predicate, 'Predikat', 20);
    const description = optionalText(req.body.description, 'Keterangan', 1000) ?? '';
    if (!['sangat_baik', 'baik', 'cukup', 'kurang'].includes(predicate)) {
      throw new Error('Predikat ekstrakurikuler tidak valid.');
    }
    const student = await one<{ class_id: number }>(
      'SELECT class_id FROM students WHERE id = ?',
      studentId
    );
    if (!student) throw new Error('Siswa tidak ditemukan.');
    await assertAssignedHomeroomClassAccess(req.user!, student.class_id);
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode akademik tidak ditemukan.');
    }
    await assertReportDraft(studentId, termId);
    if (id) {
      const existing = await one<{ student_id: number; term_id: number }>(
        'SELECT student_id, term_id FROM extracurricular_assessments WHERE id = ?',
        id
      );
      if (!existing) throw new Error('Nilai ekstrakurikuler tidak ditemukan.');
      const existingStudent = await one<{ class_id: number }>(
        'SELECT class_id FROM students WHERE id = ?',
        existing.student_id
      );
      if (!existingStudent) throw new Error('Siswa tidak ditemukan.');
      await assertAssignedHomeroomClassAccess(req.user!, existingStudent.class_id);
      await assertReportDraft(existing.student_id, existing.term_id);
      await execute(
        `UPDATE extracurricular_assessments SET
           student_id = ?, term_id = ?, activity = ?, predicate = ?, description = ?,
           updated_by = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        studentId,
        termId,
        activity,
        predicate,
        description,
        req.user!.id,
        id
      );
    } else {
      await execute(
        `INSERT INTO extracurricular_assessments
           (student_id, term_id, activity, predicate, description, updated_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(student_id, term_id, activity) DO UPDATE SET
           predicate = excluded.predicate, description = excluded.description,
           updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`,
        studentId,
        termId,
        activity,
        predicate,
        description,
        req.user!.id
      );
    }
    await audit(
      req.user!.id,
      id ? 'edit_extracurricular_assessment' : 'save_extracurricular_assessment',
      'extracurricular_assessment',
      id ?? `${studentId}:${termId}:${activity}`
    );
    res.json({ ok: true });
  })
);

app.delete(
  '/api/extracurricular-assessments/:id',
  requireAuth,
  requireRole('homeroom_teacher'),
  route(async (req, res) => {
    const id = requireId(req.params.id, 'Nilai ekstrakurikuler');
    const existing = await one<{ student_id: number; term_id: number }>(
      'SELECT student_id, term_id FROM extracurricular_assessments WHERE id = ?',
      id
    );
    if (!existing) throw new Error('Nilai ekstrakurikuler tidak ditemukan.');
    const student = await one<{ class_id: number }>(
      'SELECT class_id FROM students WHERE id = ?',
      existing.student_id
    );
    if (!student) throw new Error('Siswa tidak ditemukan.');
    await assertAssignedHomeroomClassAccess(req.user!, student.class_id);
    await assertReportDraft(existing.student_id, existing.term_id);
    await execute('DELETE FROM extracurricular_assessments WHERE id = ?', id);
    await audit(req.user!.id, 'delete_extracurricular_assessment', 'extracurricular_assessment', id);
    res.json({ ok: true });
  })
);

app.post(
  '/api/attendance/manual',
  requireAuth,
  requireRole('principal', 'homeroom_teacher'),
  route(async (req, res) => {
    const classId = requireId(req.body.classId, 'Kelas');
    const termId = requireId(req.body.termId, 'Periode');
    const { effectiveDays, records } = parseManualAttendance(
      req.body.records,
      req.body.effectiveDays
    );
    await assertHomeroomClassAccess(req.user!, classId);
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode akademik tidak ditemukan.');
    }
    const classStudents = await many<{ id: number }>(
      'SELECT id FROM students WHERE class_id = ? ORDER BY id',
      classId
    );
    const expectedIds = classStudents.map((student) => student.id).sort((a, b) => a - b);
    const submittedIds = records.map((record) => record.studentId).sort((a, b) => a - b);
    if (
      expectedIds.length === 0 ||
      expectedIds.length !== submittedIds.length ||
      expectedIds.some((id, index) => id !== submittedIds[index])
    ) {
      throw new Error('Daftar absensi harus mencakup seluruh siswa yang terdaftar pada rombel.');
    }
    const lockedReport = await one(
      `SELECT 1 FROM report_states JOIN students ON students.id = report_states.student_id
       WHERE students.class_id = ? AND report_states.term_id = ?
         AND report_states.status <> 'draft' LIMIT 1`,
      classId,
      termId
    );
    if (lockedReport) {
      throw new Error('Absensi tidak dapat diubah karena ada rapor siswa yang sudah ditinjau.');
    }
    await transaction(async (client) => {
      for (const record of records) {
        await client.query(
          `INSERT INTO attendance_summaries
             (student_id, term_id, effective_days, alpha_days, excused_days, sick_days, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (student_id, term_id) DO UPDATE SET
             effective_days = excluded.effective_days,
             alpha_days = excluded.alpha_days,
             excused_days = excluded.excused_days,
             sick_days = excluded.sick_days,
             updated_by = excluded.updated_by,
             updated_at = CURRENT_TIMESTAMP`,
          [
            record.studentId,
            termId,
            effectiveDays,
            record.alphaDays,
            record.excusedDays,
            record.sickDays,
            req.user!.id
          ]
        );
      }
    });
    await audit(req.user!.id, 'save_manual_attendance', 'class', classId);
    res.json({ ok: true });
  })
);

app.post(
  '/api/attendance/import',
  requireAuth,
  requireRole('principal', 'homeroom_teacher'),
  express.raw({ type: 'application/octet-stream', limit: '10mb' }),
  route(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      fail(res, 400, 'Pilih file XLSX terlebih dahulu.');
      return;
    }
    const preview = await parseAttendanceWorkbook(req.body);
    const issues = [...preview.issues];
    const warnings = [...preview.warnings];
    const studentCodes = [...new Set(preview.rows.map((row) => row.studentCode))];
    const students = await many<{ id: number; student_code: string; name: string; class_name: string }>(
      `SELECT students.id, students.student_code, students.name, classes.name AS class_name
       FROM students JOIN classes ON classes.id = students.class_id
       WHERE students.student_code = ANY(?::text[])`,
      studentCodes
    );
    const studentsByCode = new Map(students.map((student) => [student.student_code, student]));
    const matchedPairs = preview.rows.flatMap((row) => {
      const student = studentsByCode.get(row.studentCode);
      return student ? [{ studentId: student.id, date: row.date }] : [];
    });
    const pairIds = matchedPairs.map((pair) => pair.studentId);
    const pairDates = matchedPairs.map((pair) => pair.date);
    const existingRows = matchedPairs.length
      ? await many<{ student_id: number; attendance_date: string; status: string }>(
          `SELECT attendance.student_id, attendance.attendance_date::text AS attendance_date, attendance.status
           FROM attendance
           JOIN UNNEST(?::integer[], ?::date[]) AS input(student_id, attendance_date)
             ON input.student_id = attendance.student_id AND input.attendance_date = attendance.attendance_date`,
          pairIds,
          pairDates
        )
      : [];
    const existingByKey = new Map(
      existingRows.map((row) => [`${row.student_id}\u0000${row.attendance_date}`, row.status])
    );
    const lockedRows = matchedPairs.length
      ? await many<{ student_id: number; attendance_date: string }>(
          `SELECT DISTINCT input.student_id, input.attendance_date::text AS attendance_date
           FROM UNNEST(?::integer[], ?::date[]) AS input(student_id, attendance_date)
           JOIN report_states ON report_states.student_id = input.student_id
             AND report_states.status <> 'draft'
           JOIN academic_terms ON academic_terms.id = report_states.term_id
             AND input.attendance_date BETWEEN academic_terms.starts_on AND academic_terms.ends_on`,
          pairIds,
          pairDates
        )
      : [];
    const lockedKeys = new Set(lockedRows.map((row) => `${row.student_id}\u0000${row.attendance_date}`));
    const validRows: typeof preview.rows = [];

    for (const row of preview.rows) {
      const student = studentsByCode.get(row.studentCode);
      if (!student) {
        issues.push({ row: row.row, message: 'ID_Siswa tidak ditemukan; data tidak dapat dicocokkan.' });
        continue;
      }
      if (student.class_name.trim().toLocaleLowerCase('id-ID') !== row.className.toLocaleLowerCase('id-ID')) {
        warnings.push({ row: row.row, message: 'Nama kelas berbeda; pencocokan tetap memakai ID_Siswa.' });
      }
      if (student.name.trim().toLocaleLowerCase('id-ID') !== row.name.toLocaleLowerCase('id-ID')) {
        warnings.push({ row: row.row, message: 'Nama berbeda; pencocokan tetap memakai ID_Siswa.' });
      }
      const key = `${student.id}\u0000${row.date}`;
      const currentStatus = existingByKey.get(key);
      if (currentStatus && currentStatus !== row.status) {
        issues.push({
          row: row.row,
          message: `Status bertentangan dengan data tersimpan (${currentStatus} vs ${row.status}).`
        });
        continue;
      }
      if (lockedKeys.has(key) && !currentStatus) {
        issues.push({
          row: row.row,
          message: 'Data baru tidak dapat ditambahkan ke periode yang rapornya sudah ditinjau.'
        });
        continue;
      }
      validRows.push(row);
    }

    if (issues.length > 0) {
      res.status(422).json({ error: 'Impor dibatalkan; perbaiki semua masalah sebelum mencoba lagi.', issues, warnings });
      return;
    }

    const rowsToAdd = validRows.filter((row) => {
      const student = studentsByCode.get(row.studentCode)!;
      return !existingByKey.has(`${student.id}\u0000${row.date}`);
    });
    const rowsUnchanged = validRows.length - rowsToAdd.length;
    const importId = await transaction(async (client) => {
      const importResult = await client.query<{ id: number }>(
        `INSERT INTO attendance_imports (file_hash, imported_by, rows_added, rows_unchanged)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [preview.fileHash, req.user!.id, rowsToAdd.length, rowsUnchanged]
      );
      const id = importResult.rows[0]!.id;
      if (rowsToAdd.length > 0) {
        await client.query(
          `INSERT INTO attendance (student_id, attendance_date, status, import_id)
           SELECT * FROM UNNEST($1::integer[], $2::date[], $3::text[], $4::integer[])`,
          [
            rowsToAdd.map((row) => studentsByCode.get(row.studentCode)!.id),
            rowsToAdd.map((row) => row.date),
            rowsToAdd.map((row) => row.status),
            rowsToAdd.map(() => id)
          ]
        );
      }
      return id;
    });
    await audit(req.user!.id, 'import_attendance', 'attendance_import', importId);
    res.json({
      ok: true,
      imported: rowsToAdd.length,
      unchanged: rowsUnchanged,
      warnings,
      statusMeanings: { A: 'Alfa', H: 'Hadir', I: 'Izin', S: 'Sakit' }
    });
  })
);

app.get(
  '/api/dashboard/progress',
  requireAuth,
  requireRole('homeroom_teacher', 'principal'),
  route(async (req, res) => {
    const termId = requireId(req.query.termId, 'Periode');
    if (!(await one('SELECT id FROM academic_terms WHERE id = ?', termId))) {
      throw new Error('Periode akademik tidak ditemukan.');
    }
    const isPrincipal = hasRole(req.user!.roles, 'principal');
    const assignmentFilter = isPrincipal
      ? ''
      : `WHERE EXISTS (
           SELECT 1 FROM homeroom_class_assignments
           WHERE homeroom_class_assignments.user_id = ?
             AND homeroom_class_assignments.class_id = classes.id
         )`;
    const assignmentParameters = isPrincipal ? [] : [req.user!.id];
    const teacherProgress = await many(
      `SELECT classes.id AS class_id, classes.name AS class_name,
              subjects.id AS subject_id, subjects.name AS subject_name,
              STRING_AGG(DISTINCT teachers.name, ', ' ORDER BY teachers.name) AS teacher_names,
              COUNT(DISTINCT students.id)::integer AS student_count,
              COUNT(DISTINCT CASE WHEN assessments.id IS NOT NULL THEN students.id END)::integer
                AS assessed_student_count,
              COUNT(DISTINCT CASE WHEN narratives.id IS NOT NULL THEN students.id END)::integer
                AS narrative_student_count,
              COUNT(DISTINCT CASE WHEN narratives.reviewed_at IS NOT NULL THEN students.id END)::integer
                AS reviewed_narrative_count
       FROM teacher_assignments
       JOIN users AS teachers ON teachers.id = teacher_assignments.user_id
       JOIN classes ON classes.id = teacher_assignments.class_id
       JOIN subjects ON subjects.id = teacher_assignments.subject_id
       LEFT JOIN students ON students.class_id = classes.id
       LEFT JOIN learning_objectives
         ON learning_objectives.subject_id = subjects.id
       LEFT JOIN assessments
         ON assessments.student_id = students.id
        AND assessments.objective_id = learning_objectives.id
        AND assessments.term_id = ?
       LEFT JOIN narratives
         ON narratives.student_id = students.id
        AND narratives.subject_id = subjects.id
        AND narratives.term_id = ?
       ${assignmentFilter}
       GROUP BY classes.id, classes.name, subjects.id, subjects.name
       ORDER BY classes.name, subjects.name`,
      termId,
      termId,
      ...assignmentParameters
    );
    const homeroomProgress = await many(
      `SELECT classes.id AS class_id, classes.name AS class_name,
              STRING_AGG(DISTINCT homeroom_teachers.name, ', ' ORDER BY homeroom_teachers.name)
                FILTER (WHERE homeroom_teachers.name IS NOT NULL) AS homeroom_teacher_names,
              COUNT(DISTINCT students.id)::integer AS student_count,
              COUNT(DISTINCT CASE WHEN NULLIF(BTRIM(report_sections.content), '') IS NOT NULL THEN students.id END)::integer
                AS note_count
       FROM classes
       LEFT JOIN homeroom_class_assignments
         ON homeroom_class_assignments.class_id = classes.id
       LEFT JOIN users AS homeroom_teachers
         ON homeroom_teachers.id = homeroom_class_assignments.user_id
       LEFT JOIN students ON students.class_id = classes.id
       LEFT JOIN report_sections
         ON report_sections.student_id = students.id
        AND report_sections.term_id = ?
        AND report_sections.section_key = 'catatan_wali_kelas'
       ${isPrincipal ? '' : assignmentFilter}
       GROUP BY classes.id, classes.name
       ORDER BY classes.name`,
      ...(isPrincipal ? [termId] : [termId, ...assignmentParameters])
    );
    res.json({ teacherProgress, homeroomProgress });
  })
);

app.get(
  '/api/reports',
  requireAuth,
  route(async (req, res) => {
    const termId = Number(req.query.termId);
    if (!Number.isInteger(termId)) {
      fail(res, 400, 'Pilih periode rapor.');
      return;
    }
    const classAccessChecks: string[] = [];
    const classAccessParameters: number[] = [];
    if (!hasRole(req.user!.roles, 'principal') && hasRole(req.user!.roles, 'homeroom_teacher')) {
      classAccessChecks.push(
        'EXISTS (SELECT 1 FROM homeroom_class_assignments WHERE user_id = ? AND class_id = students.class_id)'
      );
      classAccessParameters.push(req.user!.id);
    }
    if (!hasRole(req.user!.roles, 'principal') && hasRole(req.user!.roles, 'subject_teacher')) {
      classAccessChecks.push(
        'EXISTS (SELECT 1 FROM teacher_assignments WHERE user_id = ? AND class_id = students.class_id)'
      );
      classAccessParameters.push(req.user!.id);
    }
    const classFilter = classAccessChecks.length
      ? `WHERE (${classAccessChecks.join(' OR ')})`
      : '';
    const students = await many<{ id: number }>(
      `SELECT students.id FROM students
       ${classFilter}
       ORDER BY students.name`,
      ...classAccessParameters
    );
    const reports = [];
    for (const { id } of students) {
      const report = await reportData(id, termId);
      reports.push({
        student: report.student,
        status: report.state,
        ready: report.issues.length === 0,
        issues: report.issues,
        subjects: report.subjects,
        attendance: report.attendance,
        sections: report.sections
      });
    }
    res.json({ reports });
  })
);

app.post(
  '/api/reports/:studentId/reopen',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const studentId = requireId(req.params.studentId, 'Siswa');
    const term = requireId(String(req.body.termId), 'Periode');
    const report = await reportData(studentId, term);
    if (report.state === 'draft') throw new Error('Rapor sudah berada pada status Draf.');
    const reopened = await one<{ status: string }>(
      `UPDATE report_states SET status = 'draft',
         homeroom_reviewed_by = NULL, homeroom_reviewed_at = NULL,
         approved_by = NULL, approved_at = NULL,
         finalized_by = NULL, finalized_at = NULL
       WHERE student_id = ? AND term_id = ? AND status <> 'draft'
       RETURNING status`,
      studentId,
      term
    );
    if (!reopened) throw new Error('Rapor sudah berada pada status Draf.');
    await audit(req.user!.id, 'reopen_report', 'report', `${studentId}:${term}`);
    res.json({ ok: true });
  })
);

app.post(
  '/api/reports/:studentId/review',
  requireAuth,
  requireRole('homeroom_teacher'),
  route(async (req, res) => {
    const termId = Number(req.body.termId);
    const studentId = Number(req.params.studentId);
    const studentClass = await one<{ class_id: number }>(
      'SELECT class_id FROM students WHERE id = ?',
      studentId
    );
    if (!studentClass) throw new Error('Siswa tidak ditemukan.');
    await assertHomeroomClassAccess(req.user!, studentClass.class_id);
    const report = await reportData(studentId, termId);
    if (report.state !== 'draft') throw new Error('Rapor tidak berada pada status Draf.');
    if (report.issues.length > 0) throw new Error(`Rapor belum siap: ${report.issues.join(' ')}`);
    await execute(
      `INSERT INTO report_states (student_id, term_id, status, homeroom_reviewed_by, homeroom_reviewed_at)
       VALUES (?, ?, 'homeroom_review', ?, CURRENT_TIMESTAMP)
       ON CONFLICT(student_id, term_id) DO UPDATE SET status = 'homeroom_review',
         homeroom_reviewed_by = excluded.homeroom_reviewed_by,
         homeroom_reviewed_at = excluded.homeroom_reviewed_at`,
      studentId,
      termId,
      req.user!.id
    );
    await audit(req.user!.id, 'homeroom_review_report', 'report', `${studentId}:${termId}`);
    res.json({ ok: true });
  })
);

app.post(
  '/api/reports/:studentId/approve',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const termId = Number(req.body.termId);
    const studentId = Number(req.params.studentId);
    const report = await reportData(studentId, termId);
    if (report.state !== 'homeroom_review') throw new Error('Rapor harus ditinjau wali kelas terlebih dahulu.');
    if (report.issues.length > 0) throw new Error(`Rapor belum siap: ${report.issues.join(' ')}`);
    await execute(
      `UPDATE report_states SET status = 'principal_approval', approved_by = ?, approved_at = CURRENT_TIMESTAMP
       WHERE student_id = ? AND term_id = ?`,
      req.user!.id,
      studentId,
      termId
    );
    await audit(req.user!.id, 'approve_report', 'report', `${studentId}:${termId}`);
    res.json({ ok: true });
  })
);

app.post(
  '/api/reports/:studentId/finalize',
  requireAuth,
  requireRole('principal'),
  route(async (req, res) => {
    const termId = Number(req.body.termId);
    const studentId = Number(req.params.studentId);
    const report = await reportData(studentId, termId);
    if (report.state !== 'principal_approval') throw new Error('Rapor harus disetujui sebelum difinalisasi.');
    if (report.issues.length > 0) throw new Error(`Rapor belum siap: ${report.issues.join(' ')}`);
    await execute(
      `UPDATE report_states SET status = 'finalized', finalized_by = ?, finalized_at = CURRENT_TIMESTAMP
       WHERE student_id = ? AND term_id = ?`,
      req.user!.id,
      studentId,
      termId
    );
    await audit(req.user!.id, 'finalize_report', 'report', `${studentId}:${termId}`);
    res.json({ ok: true });
  })
);

app.get(
  '/api/print/student/:id',
  requireAuth,
  requireRole('principal', 'homeroom_teacher'),
  route(async (req, res) => {
    const studentId = requireId(req.params.id, 'Siswa');
    const student = await one(
      `SELECT students.id, students.student_code, students.name, students.class_id,
              students.nisn, students.birth_place, TO_CHAR(students.birth_date, 'YYYY-MM-DD') AS birth_date,
              students.gender, students.religion, students.previous_education, students.address,
              students.father_name, students.mother_name, students.father_occupation,
              students.mother_occupation, students.parent_street, students.parent_village,
              students.parent_district, students.parent_city, students.parent_province,
              students.guardian_name, students.guardian_occupation, students.guardian_address,
              students.photo_data,
              classes.name AS class_name, classes.grade, classes.phase
       FROM students JOIN classes ON classes.id = students.class_id WHERE students.id = ?`,
      studentId
    );
    if (!student) throw new Error('Siswa tidak ditemukan.');
    await assertHomeroomClassAccess(req.user!, Number(student.class_id));
    const homeroomTeacher = await one<{ name: string }>(
      `SELECT users.name FROM homeroom_class_assignments
       JOIN users ON users.id = homeroom_class_assignments.user_id
       WHERE homeroom_class_assignments.class_id = ? ORDER BY users.name LIMIT 1`,
      student.class_id
    );
    const settings = await one(
      `SELECT name, logo_url, city, principal_name, npsn, address, postal_code, village, district,
              regency, province, website, email
       FROM school_settings WHERE id = 1`
    );
    res.json({ student, settings, homeroomTeacher: homeroomTeacher?.name ?? '' });
  })
);

app.get(
  '/api/report/:studentId/export.xlsx',
  requireAuth,
  route(async (req, res) => {
    const studentId = requireId(req.params.studentId, 'Siswa');
    const termId = requireId(req.query.termId, 'Periode');
    const report = await reportData(studentId, termId, true);
    if (report.state !== 'finalized') {
      fail(res, 409, 'Rapor hanya dapat diekspor setelah disetujui dan difinalisasi.');
      return;
    }
    await assertStudentClassAccess(req.user!, report.student.class_id);
    const settings = await one<{ name: string | null; kktp: number | null }>(
      'SELECT name, kktp FROM school_settings WHERE id = 1'
    );
    const studentIdentity = await one<{ nisn: string | null }>(
      'SELECT nisn FROM students WHERE id = ?',
      studentId
    );
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Rapor Bina Ilmu';
    workbook.subject = `Rapor ${report.student.name}`;
    workbook.title = `Rapor ${report.student.name}`;
    const pageSetup = {
      paperSize: 9,
      orientation: 'landscape' as const,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.79, right: 0.59, top: 0.59, bottom: 0.59, header: 0, footer: 0 }
    };
    const styleSheet = (worksheet: ExcelJS.Worksheet): void => {
      worksheet.pageSetup = pageSetup;
      worksheet.views = [{ state: 'frozen', ySplit: 1 }];
      worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF315C43' } };
      worksheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      worksheet.getRow(1).height = 28;
      worksheet.eachRow((row, rowNumber) => {
        row.eachCell((cell) => {
          cell.alignment = { ...cell.alignment, vertical: 'top', wrapText: true };
          if (rowNumber > 1) {
            cell.border = {
              top: { style: 'thin', color: { argb: 'FF777777' } },
              left: { style: 'thin', color: { argb: 'FF777777' } },
              bottom: { style: 'thin', color: { argb: 'FF777777' } },
              right: { style: 'thin', color: { argb: 'FF777777' } }
            };
          }
        });
      });
    };
    const identity = workbook.addWorksheet('Identitas', { pageSetup });
    identity.columns = [{ width: 28 }, { width: 48 }];
    identity.addRows([
      ['Informasi', 'Rapor Peserta Didik'],
      ['Nama Peserta Didik', report.student.name],
      ['NIS / NISN', `${report.student.student_code} / ${studentIdentity?.nisn ?? '—'}`],
      ['Nama Sekolah', settings?.name ?? ''],
      ['Kelas', `${report.student.grade} (${report.student.class_name})`],
      ['Fase', report.student.phase],
      ['Semester', report.term.semester === 1 ? 'Ganjil' : 'Genap'],
      ['Tahun Pelajaran', report.term.academic_year],
      ['KKTP Satuan Pendidikan', settings?.kktp ?? '—']
    ]);
    styleSheet(identity);
    const scores = workbook.addWorksheet('Nilai dan Capaian', { pageSetup });
    scores.columns = [
      { header: 'Kategori', key: 'category', width: 28 },
      { header: 'Mata Pelajaran', key: 'subject', width: 36 },
      { header: 'Nilai Akhir', key: 'score', width: 14 },
      { header: 'Capaian Kompetensi', key: 'narrative', width: 100 }
    ];
    const categoryNames = {
      general: 'Mata Pelajaran Umum',
      local_content: 'Muatan Lokal',
      school_specific: 'Kekhasan Satuan Pendidikan'
    };
    report.subjects.forEach((subject) => {
      const row = scores.addRow({
        category: categoryNames[subject.category],
        subject: subject.name,
        score: subject.score,
        narrative: subject.narrative ?? ''
      });
      row.height = 48;
      if (subject.score !== null && settings?.kktp !== null && settings?.kktp !== undefined && subject.score < settings.kktp) {
        row.getCell('score').font = { color: { argb: 'FFC00000' }, bold: true };
      }
    });
    styleSheet(scores);
    const notes = workbook.addWorksheet('Catatan');
    notes.columns = [{ header: 'Bagian', key: 'section', width: 34 }, { header: 'Catatan', key: 'content', width: 100 }];
    Object.entries(report.sections).forEach(([section, content]) => {
      const row = notes.addRow({ section, content });
      row.height = 48;
    });
    styleSheet(notes);
    const extracurricular = workbook.addWorksheet('Ekstrakurikuler');
    extracurricular.columns = [
      { header: 'Kegiatan', key: 'activity', width: 36 },
      { header: 'Predikat', key: 'predicate', width: 22 },
      { header: 'Keterangan', key: 'description', width: 80 }
    ];
    report.extracurricularAssessments.forEach((assessment) => extracurricular.addRow(assessment));
    styleSheet(extracurricular);
    const attendance = workbook.addWorksheet('Kehadiran');
    attendance.columns = [{ header: 'Status', key: 'status', width: 30 }, { header: 'Jumlah Hari', key: 'days', width: 18 }];
    [
      ['Hadir', report.attendance.H],
      ['Sakit', report.attendance.S],
      ['Izin', report.attendance.I],
      ['Tanpa keterangan', report.attendance.A]
    ].forEach(([status, days]) => attendance.addRow({ status, days }));
    styleSheet(attendance);
    const safeName = report.student.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'rapor';
    res.attachment(`Rapor-${safeName}.xlsx`);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(await workbook.xlsx.writeBuffer()));
  })
);

app.get(
  '/api/report/:studentId',
  requireAuth,
  route(async (req, res) => {
    const studentId = requireId(req.params.studentId, 'Siswa');
    const termId = requireId(req.query.termId, 'Periode');
    const report = await reportData(studentId, termId, true);
    if (report.state !== 'finalized') {
      fail(res, 409, 'Rapor hanya dapat dicetak setelah disetujui dan difinalisasi.');
      return;
    }
    await assertStudentClassAccess(req.user!, report.student.class_id);
    const studentProfile = await one(
      `SELECT students.nisn, students.birth_place, TO_CHAR(students.birth_date, 'YYYY-MM-DD') AS birth_date,
              students.gender, students.religion, students.previous_education, students.address
       FROM students WHERE students.id = ?`,
      studentId
    );
    const homeroomTeacher = await one<{ name: string }>(
      `SELECT users.name FROM homeroom_class_assignments
       JOIN users ON users.id = homeroom_class_assignments.user_id
       WHERE homeroom_class_assignments.class_id = ? ORDER BY users.name LIMIT 1`,
      report.student.class_id
    );
    const settings = await one(
      `SELECT name, logo_url, city, principal_name, kktp, npsn, address, postal_code,
              village, district, regency, province, website, email
       FROM school_settings WHERE id = 1`
    );
    res.json({
      ...report,
      student: { ...report.student, ...studentProfile },
      homeroomTeacher: homeroomTeacher?.name ?? '',
      settings
    });
  })
);

app.get('/report', requireAuth, (req, res) => {
  res.redirect(302, req.originalUrl.replace(/^\/report/, '/report.html'));
});

app.get('/', (_req, res) => {
  res.sendFile(join(process.cwd(), 'public', 'index.html'));
});

app.use(
  (error: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    const code =
      typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code
        : undefined;
    if (code === '23505') {
      fail(res, 409, 'Data dengan nilai tersebut sudah ada.');
      return;
    }
    if (code?.startsWith('23')) {
      fail(res, 400, 'Data tidak memenuhi aturan penyimpanan.');
      return;
    }
    if (code?.startsWith('22')) {
      fail(res, 400, 'Format data tidak valid.');
      return;
    }
    if (code) {
      console.error('Permintaan database gagal.', {
        ...databaseConnectionMetadata,
        ...safeDatabaseErrorMetadata(error)
      });
      fail(res, 503, 'Penyimpanan tidak dapat diakses saat ini.');
      return;
    }
    const message = error instanceof Error ? error.message : 'Terjadi kesalahan.';
    fail(res, 400, message);
  }
);

export default app;

const server =
  process.env.VERCEL === '1'
    ? undefined
    : app.listen(port, '127.0.0.1', () => {
        console.log(`Raport Bina Ilmu berjalan di http://127.0.0.1:${port}`);
      });

function shutdown(): void {
  if (!server) {
    void db.end().then(() => process.exit(0));
    return;
  }
  server.close(() => {
    void db.end().then(() => process.exit(0));
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
