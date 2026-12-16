export {};

type Role = 'subject_teacher' | 'homeroom_teacher' | 'principal';
interface TeachingAssignment {
  classId: number;
  subjectId: number;
}
interface User {
  id: number;
  name: string;
  username: string;
  role: Role;
  roles: Role[];
}
interface UserRow extends Row {
  roles: Role[];
  teacher_assignments: TeachingAssignment[];
  homeroom_classes: number[];
}
interface Row {
  id: number;
  [key: string]: unknown;
}
interface AppData {
  user: User;
  roleName: string;
  classes: Row[];
  students: Row[];
  subjects: Row[];
  objectives: Row[];
  terms: Row[];
  rules: Row[];
  assessments: AssessmentRow[];
  narratives: Row[];
  settings: {
    name: string | null;
    logo_url: string | null;
    city: string | null;
    principal_name: string | null;
    npsn: string | null;
    address: string | null;
    postal_code: string | null;
    village: string | null;
    district: string | null;
    regency: string | null;
    province: string | null;
    website: string | null;
    email: string | null;
    kktp: number | null;
  };
  users: UserRow[];
  attendanceImports: Row[];
  attendanceSummaries: Row[];
  teacherAssignments: TeachingAssignment[];
  homeroomClasses: number[];
}
interface StudentBiodata extends Row {
  student_code: string;
  name: string;
  nisn: string | null;
  birth_place: string | null;
  birth_date: string | null;
  gender: string | null;
  religion: string | null;
  previous_education: string | null;
  address: string | null;
  father_name: string | null;
  mother_name: string | null;
  father_occupation: string | null;
  mother_occupation: string | null;
  parent_street: string | null;
  parent_village: string | null;
  parent_district: string | null;
  parent_city: string | null;
  parent_province: string | null;
  guardian_name: string | null;
  guardian_occupation: string | null;
  guardian_address: string | null;
  photo_data: string | null;
}
interface AssessmentRow extends Row {
  student_id: number;
  objective_id: number;
  term_id: number;
  kind: 'formative' | 'summative';
  title: string;
  score: number;
  max_score: number;
  assessed_on: string;
  subject_id: number;
  subject_name: string;
  objective_code: string | null;
}
interface ReportRow {
  student: { id: number; student_code: string; name: string; class_name: string };
  status: string;
  ready: boolean;
  issues: string[];
  subjects: {
    subjectId: number;
    name: string;
    score: number | null;
    narrative: string | null;
    narrativeReviewed: boolean;
  }[];
  attendance: Record<string, number>;
  sections: Record<string, string>;
}
interface HomeroomNoteRow extends Row {
  student_id: number;
  student_code: string;
  student_name: string;
  class_id: number;
  class_name: string;
  content: string | null;
  status: string | null;
}
interface ExtracurricularRow extends Row {
  student_id: number;
  student_name: string;
  student_code: string;
  class_id: number;
  activity: string;
  predicate: 'sangat_baik' | 'baik' | 'cukup' | 'kurang';
  description: string;
  report_status: string | null;
}
interface DashboardProgress {
  teacherProgress: {
    class_id: number;
    class_name: string;
    subject_id: number;
    subject_name: string;
    teacher_names: string;
    student_count: number;
    assessed_student_count: number;
    narrative_student_count: number;
    reviewed_narrative_count: number;
  }[];
  homeroomProgress: {
    class_id: number;
    class_name: string;
    homeroom_teacher_names: string | null;
    student_count: number;
    note_count: number;
  }[];
}

const appRoot = document.querySelector<HTMLDivElement>('#app')!;
const toast = document.querySelector<HTMLDivElement>('#toast')!;
const roleLabel: Record<Role, string> = {
  subject_teacher: 'Guru mata pelajaran',
  homeroom_teacher: 'Wali kelas',
  principal: 'Kepala sekolah'
};
const hasRole = (role: Role): boolean => Boolean(data?.user.roles.includes(role));
let data: AppData | null = null;
let screen = 'dashboard';
let activeTermId = '';
let attendanceClassId = '';
let studentBiodata: StudentBiodata | null = null;
let reportRows: ReportRow[] = [];
let dashboardProgress: DashboardProgress | null = null;
let homeroomNotes: HomeroomNoteRow[] = [];
let extracurricularRows: ExtracurricularRow[] = [];
let homeroomClassId = '';
let editingHomeroomNoteId: number | null = null;
let editingExtracurricularId: number | null = null;
let editingAssessmentId: number | null = null;
let dismissedAssessmentNoticeKey: string | null = null;
let bulkNotesOpen = false;
let toastTimer = 0;
let editing: { type: string; id: number } | null = null;

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const esc = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };
    return entities[character]!;
  });

async function localImageDataUrl(file: File, label: string): Promise<string> {
  if (file.size === 0 || file.size > 1024 * 1024) {
    throw new Error(`Pilih ${label} berukuran maksimal 1 MB.`);
  }
  const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const mimeType =
    signature.length >= 8 &&
    signature[0] === 0x89 &&
    signature[1] === 0x50 &&
    signature[2] === 0x4e &&
    signature[3] === 0x47 &&
    signature[4] === 0x0d &&
    signature[5] === 0x0a &&
    signature[6] === 0x1a &&
    signature[7] === 0x0a
      ? 'image/png'
      : signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff
        ? 'image/jpeg'
        : signature.length >= 12 &&
          String.fromCharCode(...signature.slice(0, 4)) === 'RIFF' &&
          String.fromCharCode(...signature.slice(8, 12)) === 'WEBP'
          ? 'image/webp'
          : undefined;
  if (!mimeType) throw new Error(`${label} harus berupa gambar PNG, JPEG, atau WebP yang valid.`);
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (typeof reader.result === 'string') {
        const base64 = reader.result.slice(reader.result.indexOf(',') + 1);
        resolve(`data:${mimeType};base64,${base64}`);
      } else {
        reject(new Error(`File ${label} tidak dapat dibaca.`));
      }
    });
    reader.addEventListener('error', () => reject(new Error(`File ${label} tidak dapat dibaca.`)));
    reader.readAsDataURL(new Blob([file], { type: mimeType }));
  });
}

function showToast(message: string, isError = false): void {
  toast.textContent = message;
  toast.classList.toggle('error-toast', isError);
  toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 3800);
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  const body = (await response.json()) as { error?: string };
  if (!response.ok) throw new ApiError(body.error ?? 'Permintaan gagal.', response.status);
  return body as T;
}

function post<T = { ok: boolean }>(url: string, body: Record<string, unknown>): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

async function boot(): Promise<void> {
  try {
    const status = await request<{ needsSetup: boolean; requiresSetupToken: boolean }>('/api/auth/status');
    if (status.needsSetup) {
      renderAuth(true, status.requiresSetupToken);
      return;
    }
    try {
      await request('/api/auth/me');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        renderAuth(false);
        return;
      }
      throw error;
    }
    await refresh();
  } catch (error) {
    showToast(error instanceof Error ? error.message : 'Aplikasi tidak dapat dimuat.', true);
  }
}

function renderAuth(needsSetup: boolean, requiresSetupToken = false): void {
  appRoot.innerHTML = `
    <main class="auth-shell">
      <section class="auth-intro">
        <div class="eyebrow">Rapor Bina Ilmu · Kurikulum Merdeka SD</div>
        <h1>Belajar tumbuh, laporan bermakna.</h1>
        <p>Kelola tujuan pembelajaran, asesmen, narasi, dan rapor semester dalam satu alur yang dapat ditinjau sebelum diterbitkan.</p>
        <p class="hint">Aplikasi lokal. Data tersimpan di komputer ini; buat akun kepala sekolah saat pertama kali menjalankan.</p>
      </section>
      <section class="auth-card">
        <div class="eyebrow">${needsSetup ? 'Pengaturan awal' : 'Akses sekolah'}</div>
        <h2>${needsSetup ? 'Buat akun kepala sekolah' : 'Selamat datang kembali'}</h2>
        <p>${needsSetup ? 'Akun ini menjadi administrator pertama. Tidak ada akun atau kata sandi bawaan.' : 'Masuk menggunakan akun sekolah Anda.'}</p>
        <form class="stack" data-action="${needsSetup ? 'setup' : 'login'}">
          ${needsSetup ? `<div class="field"><label>Nama kepala sekolah</label><input name="name" required autocomplete="name" /></div>` : ''}
          ${needsSetup && requiresSetupToken ? `<div class="field"><label>Token setup awal</label><input name="setupToken" type="password" required autocomplete="off" /></div>` : ''}
          <div class="field"><label>Nama pengguna</label><input name="username" required autocomplete="username" /></div>
          <div class="field">
            <label>Kata sandi${needsSetup ? ' (minimal 12 karakter)' : ''}</label>
            <input name="password" type="password" required ${needsSetup ? 'minlength="12"' : ''} autocomplete="${needsSetup ? 'new-password' : 'current-password'}" />
          </div>
          <button class="button primary" type="submit">${needsSetup ? 'Buat akun dan masuk' : 'Masuk'}</button>
        </form>
      </section>
    </main>`;
}

async function refresh(): Promise<void> {
  data = await request<AppData>('/api/data');
  if (!activeTermId && data.terms.length) activeTermId = String(data.terms[0]!.id);
  const attendanceClasses = data.user.roles.includes('principal')
    ? data.classes
    : data.classes.filter((room) => data!.homeroomClasses.includes(Number(room.id)));
  if (!attendanceClasses.some((room) => String(room.id) === attendanceClassId)) {
    attendanceClassId = String(attendanceClasses[0]?.id ?? '');
  }
  const assignedHomeroomClasses = data.classes.filter((room) =>
    data!.homeroomClasses.includes(Number(room.id))
  );
  if (!assignedHomeroomClasses.some((room) => String(room.id) === homeroomClassId)) {
    homeroomClassId = String(assignedHomeroomClasses[0]?.id ?? '');
  }
  if (screen === 'dashboard' && activeTermId &&
      (hasRole('principal') || hasRole('homeroom_teacher'))) {
    dashboardProgress = await request<DashboardProgress>(
      `/api/dashboard/progress?termId=${encodeURIComponent(activeTermId)}`
    );
  } else {
    dashboardProgress = null;
  }
  if (screen === 'homeroom-notes' && activeTermId && homeroomClassId) {
    const result = await request<{ notes: HomeroomNoteRow[] }>(
      `/api/homeroom/notes?termId=${encodeURIComponent(activeTermId)}&classId=${encodeURIComponent(homeroomClassId)}`
    );
    homeroomNotes = result.notes;
  } else {
    homeroomNotes = [];
  }
  if (screen === 'extracurricular' && activeTermId && homeroomClassId) {
    const result = await request<{ assessments: ExtracurricularRow[] }>(
      `/api/extracurricular-assessments?termId=${encodeURIComponent(activeTermId)}&classId=${encodeURIComponent(homeroomClassId)}`
    );
    extracurricularRows = result.assessments;
  } else {
    extracurricularRows = [];
  }
  if (screen === 'reports' && activeTermId) {
    const result = await request<{ reports: ReportRow[] }>(`/api/reports?termId=${encodeURIComponent(activeTermId)}`);
    reportRows = result.reports;
  }
  renderApp();
}

function selectedTerm(): Row | undefined {
  return data?.terms.find((term) => String(term.id) === activeTermId);
}

function termSelect(): string {
  if (!data) return '';
  return `<select class="top-select" id="term-select" aria-label="Periode rapor">
    ${data.terms.map((term) => `<option value="${esc(term.id)}" ${String(term.id) === activeTermId ? 'selected' : ''}>${esc(term.academic_year)} · Semester ${esc(term.semester)}</option>`).join('')}
  </select>`;
}

const navItems: [string, string][] = [
  ['dashboard', 'Ringkasan'],
  ['students', 'Kelas & siswa'],
  ['subjects', 'Mata pelajaran & TP'],
  ['assessment', 'Asesmen & narasi'],
  ['attendance', 'Impor kehadiran'],
  ['homeroom-notes', 'Catatan wali kelas'],
  ['extracurricular', 'Nilai ekstrakurikuler'],
  ['reports', 'Rapor & leger'],
  ['settings', 'Pengaturan']
];

function visibleNavItems(): [string, string][] {
  return navItems.filter(([key]) => {
    if (key === 'assessment') return hasRole('subject_teacher') || hasRole('principal');
    if (key === 'attendance') return hasRole('homeroom_teacher') || hasRole('principal');
    if (key === 'homeroom-notes' || key === 'extracurricular') return hasRole('homeroom_teacher');
    return true;
  });
}

function renderApp(): void {
  if (!data) return;
  const visibleItems = visibleNavItems();
  const title = screen === 'student-biodata'
    ? 'Biodata murid'
    : visibleItems.find(([key]) => key === screen)?.[1] ?? 'Ringkasan';
  appRoot.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <div class="brand">${data.settings.logo_url ? `<img class="brand-logo" src="${esc(data.settings.logo_url)}" alt="Logo sekolah" />` : '<div class="brand-mark">BI</div>'}<strong>${esc(data.settings.name || 'Rapor Bina Ilmu')}</strong><small>SD · Kurikulum Merdeka</small></div>
        <nav class="nav" aria-label="Navigasi utama">
          ${visibleItems.map(([key, label]) => `<button type="button" class="${key === screen ? 'active' : ''}" data-screen="${key}">${label}</button>`).join('')}
        </nav>
        <div class="sidebar-bottom">Data lokal di perangkat ini.<br />Belum ada fitur keasramaan.</div>
      </aside>
      <main class="main-area">
        <header class="topbar">
          <h1>${esc(title)}</h1>
          <div class="user-chip"><div><strong>${esc(data.user.name)}</strong>${esc(data.user.roles.map((role) => roleLabel[role]).join(' · '))}</div><div class="avatar">${esc(data.user.name.slice(0, 1).toUpperCase())}</div><button class="button secondary small" data-action="logout">Keluar</button></div>
        </header>
        <section class="content" id="content">${renderScreen()}</section>
      </main>
    </div>`;
  appRoot.querySelectorAll<HTMLFormElement>('form[data-action="assessment"]').forEach(syncLinkedChoices);
  appRoot.querySelectorAll<HTMLFormElement>('form[data-action="assessment"]').forEach(updateAssessmentRecords);
}

function pageHead(eyebrow: string, title: string, description: string, right = ''): string {
  return `<div class="content-head"><div><div class="eyebrow">${esc(eyebrow)}</div><h2>${esc(title)}</h2><p>${esc(description)}</p></div>${right}</div>`;
}

function stat(label: string, value: number | string, caption: string): string {
  return `<article class="card"><span class="stat-label">${esc(label)}</span><strong class="stat-value">${esc(value)}</strong><span class="stat-caption">${esc(caption)}</span></article>`;
}

function empty(message: string): string {
  return `<div class="empty">${esc(message)}</div>`;
}

function renderScreen(): string {
  if (!data) return '';
  if (screen === 'student-biodata') return renderStudentBiodata();
  if (screen === 'students') return renderStudents();
  if (screen === 'subjects') return renderSubjects();
  if (screen === 'assessment') return renderAssessments();
  if (screen === 'attendance') return renderAttendance();
  if (screen === 'homeroom-notes') return renderHomeroomNotes();
  if (screen === 'extracurricular') return renderExtracurricularGrades();
  if (screen === 'reports') return renderReports();
  if (screen === 'settings') return renderSettings();
  return renderDashboard();
}

function renderDashboard(): string {
  if (!data) return '';
  const currentTerm = selectedTerm();
  const progress = dashboardProgress;
  const progressMeter = (completed: number, total: number, label: string): string => {
    const percent = total ? Math.round((completed / total) * 100) : 0;
    const summary = total
      ? `${completed} / ${total} siswa · ${percent}%`
      : 'Belum ada data siswa';
    return `<div class="progress-meter"><progress max="100" value="${percent}" aria-label="${esc(label)}"></progress><span>${summary}</span></div>`;
  };
  return `
    ${pageHead('Semester berjalan', 'Ringkasan sekolah', 'Data awal hanya contoh sintetis. Atur bobot dan lengkapi data sebelum meninjau rapor.', termSelect())}
    <div class="grid cards">
      ${stat('Rombel', data.classes.length, 'Kelas yang terdaftar')}
      ${stat('Siswa', data.students.length, 'Data siswa sintetis / sekolah')}
      ${stat('Mata pelajaran', data.subjects.length, 'Dapat berbeda per kelas dan fase')}
      ${stat('Periode aktif', currentTerm ? `S${esc(currentTerm.semester)}` : '—', currentTerm ? String(currentTerm.academic_year) : 'Tambahkan periode')}
    </div>
    <div class="grid two">
      <article class="card">
        <h3 class="section-title">Mulai dari sini</h3>
        <div class="list">
          <div class="list-row"><div><strong>1. Siapkan kelas dan siswa</strong><small>Buat rombel, lalu masukkan siswa dengan ID sekolah yang stabil.</small></div><button class="button secondary small" data-screen="students">Buka</button></div>
          <div class="list-row"><div><strong>2. Atur mata pelajaran dan TP</strong><small>Konfigurasi per kelas/fase; kolom rapor mengikuti data ini.</small></div><button class="button secondary small" data-screen="subjects">Buka</button></div>
          <div class="list-row"><div><strong>3. Tentukan bobot nilai</strong><small>Tidak ada formula bawaan; kepala sekolah menyimpan bobot tiap periode/mapel.</small></div><button class="button secondary small" data-screen="subjects">Atur</button></div>
          <div class="list-row"><div><strong>4. Lengkapi asesmen dan narasi</strong><small>Guru mata pelajaran mencatat formatif/sumatif dan meninjau narasi.</small></div><button class="button secondary small" data-screen="assessment">Buka</button></div>
          <div class="list-row"><div><strong>5. Impor kehadiran lalu tinjau rapor</strong><small>Impor ekspor sistem sekolah; tidak ada pencatatan presensi di aplikasi ini.</small></div><button class="button secondary small" data-screen="attendance">Impor</button></div>
        </div>
      </article>
      <div class="stack">
        <article class="card">
          <h3 class="section-title">Alur penerbitan</h3>
          <div class="callout">Guru meninjau narasi → wali kelas meninjau rapor → kepala sekolah menyetujui dan memfinalkan. Rapor belum dapat dicetak sebelum final.</div>
          <p class="hint">Sistem menahan penerbitan bila bobot, capaian, narasi, atau data kehadiran periode belum lengkap.</p>
        </article>
        <article class="card">
          <h3 class="section-title">Impor kehadiran terakhir</h3>
          ${data.attendanceImports.length ? `<div class="list">${data.attendanceImports.map((item) => `<div class="list-row"><div>${esc(item.rows_added)} baris baru<small>${esc(item.imported_at)}</small></div><span class="badge">${esc(item.rows_unchanged)} tidak berubah</span></div>`).join('')}</div>` : empty('Belum ada impor.')}
        </article>
      </div>
    </div>
    ${progress && (hasRole('homeroom_teacher') || hasRole('principal')) ? `
      <article class="card dashboard-progress">
        <h3 class="section-title">Progres input nilai guru mata pelajaran</h3>
        <p class="hint">${hasRole('principal') ? 'Pemantauan seluruh kelas dan guru mapel.' : 'Pemantauan guru mapel pada rombel yang menjadi tanggung jawab Anda.'}</p>
        ${progress.teacherProgress.length ? `<div class="table-wrap"><table><thead><tr><th>Rombel</th><th>Mata pelajaran</th><th>Guru</th><th>Nilai asesmen</th><th>Narasi</th><th>Narasi ditinjau</th></tr></thead><tbody>
          ${progress.teacherProgress.map((row) => `<tr>
            <td>${esc(row.class_name)}</td><td>${esc(row.subject_name)}</td><td>${esc(row.teacher_names)}</td>
            <td>${progressMeter(row.assessed_student_count, row.student_count, 'asesmen')}</td>
            <td>${progressMeter(row.narrative_student_count, row.student_count, 'narasi')}</td>
            <td>${progressMeter(row.reviewed_narrative_count, row.narrative_student_count, 'narasi ditinjau')}</td>
          </tr>`).join('')}
        </tbody></table></div>` : empty('Belum ada penugasan guru mapel untuk kelas Anda.')}
      </article>
      <article class="card dashboard-progress">
        <div class="section-heading"><div><h3 class="section-title">Progres catatan wali kelas</h3><p class="hint">${hasRole('principal') ? 'Pemantauan catatan wali kelas pada seluruh rombel.' : 'Progres catatan untuk rombel yang Anda ampu.'}</p></div>${hasRole('homeroom_teacher') ? '<button class="button secondary small" data-screen="homeroom-notes">Buka catatan</button>' : ''}</div>
        ${progress.homeroomProgress.length ? `<div class="table-wrap"><table><thead><tr><th>Rombel</th><th>Wali kelas</th><th>Catatan terisi</th></tr></thead><tbody>
          ${progress.homeroomProgress.map((row) => `<tr><td>${esc(row.class_name)}</td><td>${esc(row.homeroom_teacher_names || 'Belum ditugaskan')}</td><td>${progressMeter(row.note_count, row.student_count, 'catatan wali kelas')}</td></tr>`).join('')}
        </tbody></table></div>` : empty('Belum ada rombel wali kelas.')}
      </article>` : ''}
    `;
}

function renderStudents(): string {
  if (!data) return '';
  const canEdit = hasRole('principal') || hasRole('homeroom_teacher');
  const canManage = hasRole('principal');
  const editingClass = editing?.type === 'class' ? data.classes.find((room) => Number(room.id) === editing!.id) : undefined;
  const editingStudent = editing?.type === 'student' ? data.students.find((student) => Number(student.id) === editing!.id) : undefined;
  return `
    ${pageHead('Data kelas', 'Kelas dan siswa', 'Rombel mengacu pada fase SD: kelas 1–2 fase A, 3–4 fase B, dan 5–6 fase C.')}
    <div class="grid two">
      <article class="card">
        <h3 class="section-title">Daftar rombel</h3>
        ${data.classes.length ? `<div class="table-wrap"><table><thead><tr><th>Rombel</th><th>Kelas / fase</th><th>Wali kelas</th><th>Siswa</th>${canManage ? '<th>Aksi</th>' : ''}</tr></thead><tbody>${data.classes.map((room) => `<tr><td><strong>${esc(room.name)}</strong></td><td>${esc(room.grade)} · Fase ${esc(room.phase)}</td><td>${esc(room.homeroom_teacher || '—')}</td><td>${esc(room.student_count)}</td>${canManage ? `<td><div class="actions"><button class="button secondary small" data-edit="class" data-id="${esc(room.id)}">Edit</button><button class="button danger small" data-delete="class" data-id="${esc(room.id)}">Hapus</button></div></td>` : ''}</tr>`).join('')}</tbody></table></div>` : empty('Belum ada rombel.')}
        ${editingClass ? `<hr class="divider" /><h3 class="section-title">Edit rombel</h3><form class="stack" data-action="editClass"><input type="hidden" name="id" value="${esc(editingClass.id)}" /><div class="form-grid"><div class="field"><label>Nama rombel</label><input name="name" value="${esc(editingClass.name)}" required /></div><div class="field"><label>Kelas</label><select name="grade" required>${[1, 2, 3, 4, 5, 6].map((grade) => `<option value="${grade}" ${Number(editingClass.grade) === grade ? 'selected' : ''}>Kelas ${grade} · Fase ${grade < 3 ? 'A' : grade < 5 ? 'B' : 'C'}</option>`).join('')}</select></div><div class="field full"><label>Nama wali kelas</label><input name="homeroomTeacher" value="${esc(editingClass.homeroom_teacher)}" /></div></div><p class="hint">Tingkat rombel hanya dapat diubah sebelum ada siswa; nama yang sudah tampil pada rapor yang ditinjau dikunci.</p><div class="actions"><button class="button primary" type="submit">Simpan perubahan</button><button class="button secondary" type="button" data-edit-cancel>Batal</button></div></form>` : ''}
        ${canEdit ? `<hr class="divider" /><h3 class="section-title">Tambah rombel</h3><form class="stack" data-action="class"><div class="form-grid"><div class="field"><label>Nama rombel</label><input name="name" placeholder="Contoh: 4A" required /></div><div class="field"><label>Kelas</label><select name="grade" required>${[1, 2, 3, 4, 5, 6].map((grade) => `<option value="${grade}">Kelas ${grade} · Fase ${grade < 3 ? 'A' : grade < 5 ? 'B' : 'C'}</option>`).join('')}</select></div><div class="field full"><label>Nama wali kelas</label><input name="homeroomTeacher" /></div></div><button class="button primary" type="submit">Simpan rombel</button></form>` : ''}
      </article>
      <article class="card">
        <h3 class="section-title">Daftar siswa</h3>
        ${data.students.length ? `<div class="table-wrap"><table><thead><tr><th>ID siswa</th><th>Nama</th><th>Rombel</th>${canManage || canEdit ? '<th>Aksi</th>' : ''}</tr></thead><tbody>${data.students.map((student) => `<tr><td>${esc(student.student_code)}</td><td><strong>${esc(student.name)}</strong></td><td>${esc(student.class_name)}</td>${canManage || canEdit ? `<td><div class="actions">${canEdit ? `<button class="button secondary small" data-edit-biodata="${esc(student.id)}">Biodata</button><button class="button secondary small" data-print-student="${esc(student.id)}" data-document="cover">Cover</button><button class="button secondary small" data-print-student="${esc(student.id)}" data-document="biodata">Cetak biodata</button>` : ''}${canManage ? `<button class="button secondary small" data-edit="student" data-id="${esc(student.id)}">Edit data dasar</button><button class="button danger small" data-delete="student" data-id="${esc(student.id)}">Hapus</button>` : ''}</div></td>` : ''}</tr>`).join('')}</tbody></table></div>` : empty('Belum ada siswa.')}
        ${editingStudent ? `<hr class="divider" /><h3 class="section-title">Edit siswa</h3><form class="stack" data-action="editStudent"><input type="hidden" name="id" value="${esc(editingStudent.id)}" /><div class="form-grid"><div class="field"><label>ID siswa</label><input name="studentCode" value="${esc(editingStudent.student_code)}" required /></div><div class="field"><label>Nama siswa</label><input name="name" value="${esc(editingStudent.name)}" required /></div><div class="field full"><label>Rombel</label><select name="classId" required>${data.classes.map((room) => `<option value="${esc(room.id)}" ${Number(editingStudent.class_id) === Number(room.id) ? 'selected' : ''}>${esc(room.name)} · Kelas ${esc(room.grade)}</option>`).join('')}</select></div></div><p class="hint">ID/rombel tidak dapat diubah setelah data digunakan; nama dikunci setelah rapor mulai ditinjau.</p><div class="actions"><button class="button primary" type="submit">Simpan perubahan</button><button class="button secondary" type="button" data-edit-cancel>Batal</button></div></form>` : ''}
        ${canEdit ? `<hr class="divider" /><h3 class="section-title">Tambah siswa</h3><form class="stack" data-action="student"><div class="form-grid"><div class="field"><label>ID siswa</label><input name="studentCode" required /></div><div class="field"><label>Nama siswa</label><input name="name" required /></div><div class="field full"><label>Rombel</label><select name="classId" required>${data.classes.map((room) => `<option value="${esc(room.id)}">${esc(room.name)} · Kelas ${esc(room.grade)}</option>`).join('')}</select></div></div><button class="button primary" type="submit" ${data.classes.length ? '' : 'disabled'}>Simpan siswa</button></form>` : ''}
      </article>
    </div>`;
}

function renderStudentBiodata(): string {
  if (!data || !studentBiodata) return empty('Pilih siswa dari daftar untuk mengisi biodata.');
  const student = studentBiodata;
  const field = (name: string, label: string, value: unknown, type = 'text'): string =>
    `<div class="field"><label>${label}</label><input name="${name}" type="${type}" value="${esc(value)}" /></div>`;
  const textarea = (name: string, label: string, value: unknown): string =>
    `<div class="field full"><label>${label}</label><textarea name="${name}" rows="2">${esc(value)}</textarea></div>`;
  return `
    ${pageHead('Data murid', 'Biodata murid', `${student.name} · ${student.student_code}`, '<button class="button secondary" type="button" data-screen="students">Kembali ke daftar siswa</button>')}
    <article class="card">
      <form class="stack" data-action="studentBiodata">
        <input type="hidden" name="id" value="${esc(student.id)}" />
        <div class="form-grid">
          ${field('nisn', 'NISN', student.nisn)}
          ${field('birthPlace', 'Tempat lahir', student.birth_place)}
          ${field('birthDate', 'Tanggal lahir', student.birth_date, 'date')}
          <div class="field"><label>Jenis kelamin</label><select name="gender"><option value="">Pilih</option><option value="Laki-laki" ${student.gender === 'Laki-laki' ? 'selected' : ''}>Laki-laki</option><option value="Perempuan" ${student.gender === 'Perempuan' ? 'selected' : ''}>Perempuan</option></select></div>
          ${field('religion', 'Agama', student.religion)}
          ${field('previousEducation', 'Pendidikan sebelumnya', student.previous_education)}
          ${textarea('address', 'Alamat murid', student.address)}
          ${field('fatherName', 'Nama ayah', student.father_name)}
          ${field('motherName', 'Nama ibu', student.mother_name)}
          ${field('fatherOccupation', 'Pekerjaan ayah', student.father_occupation)}
          ${field('motherOccupation', 'Pekerjaan ibu', student.mother_occupation)}
          ${field('parentStreet', 'Alamat orang tua — jalan', student.parent_street)}
          ${field('parentVillage', 'Alamat orang tua — desa/kelurahan', student.parent_village)}
          ${field('parentDistrict', 'Alamat orang tua — kecamatan', student.parent_district)}
          ${field('parentCity', 'Alamat orang tua — kabupaten/kota', student.parent_city)}
          ${field('parentProvince', 'Alamat orang tua — provinsi', student.parent_province)}
          ${field('guardianName', 'Nama wali murid', student.guardian_name)}
          ${field('guardianOccupation', 'Pekerjaan wali murid', student.guardian_occupation)}
          ${textarea('guardianAddress', 'Alamat wali murid', student.guardian_address)}
          <div class="field full"><label>Pas foto murid (PNG, JPEG, atau WebP · maks. 1 MB)</label><input name="photoFile" type="file" accept="image/png,image/jpeg,image/webp" />${student.photo_data ? `<img class="student-photo-preview" src="${esc(student.photo_data)}" alt="Pas foto murid" /><label class="check-option"><input name="clearPhoto" type="checkbox" value="true" /><span>Hapus pas foto</span></label>` : ''}</div>
        </div>
        <p class="hint">NIS mengikuti ID siswa. Foto dan biodata digunakan untuk lembar identitas dan cover cetak; data kosong akan dicetak sebagai garis kosong atau tanda pisah.</p>
        <div class="actions"><button class="button primary" type="submit">Simpan biodata</button><button class="button secondary" type="button" data-screen="students">Batal</button></div>
      </form>
    </article>`;
}

function renderSubjects(): string {
  if (!data) return '';
  const canAddSubject = hasRole('principal');
  const canAddObjective = hasRole('principal') || hasRole('subject_teacher');
  const canManage = hasRole('principal');
  const termId = activeTermId;
  const relevantSubjects = data.subjects.filter((subject) =>
    hasRole('principal') ||
    !hasRole('subject_teacher') ||
    data!.teacherAssignments.some((assignment) => assignment.subjectId === Number(subject.id))
  );
  const objectives = data.objectives;
  const scoreRules = data.rules;
  const editingSubject = editing?.type === 'subject' ? relevantSubjects.find((subject) => Number(subject.id) === editing!.id) : undefined;
  const editingObjective = editing?.type === 'objective' ? objectives.find((objective) => Number(objective.id) === editing!.id) : undefined;
  const initialRule = relevantSubjects.length
    ? scoreRules.find((item) => Number(item.subject_id) === Number(relevantSubjects[0]!.id) && Number(item.term_id) === Number(termId))
    : undefined;
  const categoryLabel = (category: unknown): string => ({
    general: 'A. Mata Pelajaran Umum',
    local_content: 'B. Muatan Lokal',
    school_specific: 'C. Kekhasan Satuan Pendidikan'
  }[String(category)] ?? 'A. Mata Pelajaran Umum');
  const categoryOptions = (category: unknown): string => `
    <option value="general" ${category === 'general' ? 'selected' : ''}>A. Mata Pelajaran Umum</option>
    <option value="local_content" ${category === 'local_content' ? 'selected' : ''}>B. Muatan Lokal</option>
    <option value="school_specific" ${category === 'school_specific' ? 'selected' : ''}>C. Mata Pelajaran Kekhasan Satuan Pendidikan</option>`;
  return `
    ${pageHead('Kurikulum', 'Mata pelajaran dan TP', 'Struktur fleksibel per kelas/fase. Atur bobot nilai per periode tanpa formula bawaan.', termSelect())}
    <div class="grid two">
      <div class="stack">
        <article class="card"><h3 class="section-title">Mata pelajaran</h3>
          ${relevantSubjects.length ? `<div class="table-wrap"><table><thead><tr><th>Mata pelajaran</th><th>Kelas</th><th>Kategori rapor</th><th>TP</th>${canManage ? '<th>Aksi</th>' : ''}</tr></thead><tbody>${relevantSubjects.map((subject) => `<tr><td><strong>${esc(subject.name)}</strong></td><td>${esc(subject.grade)} · Fase ${esc(subject.phase)}</td><td>${esc(categoryLabel(subject.category))}</td><td>${objectives.filter((objective) => Number(objective.subject_id) === Number(subject.id)).length}</td>${canManage ? `<td><div class="actions"><button class="button secondary small" data-edit="subject" data-id="${esc(subject.id)}">Edit</button><button class="button danger small" data-delete="subject" data-id="${esc(subject.id)}">Hapus</button></div></td>` : ''}</tr>`).join('')}</tbody></table></div>` : empty('Belum ada mata pelajaran.')}
          ${editingSubject ? `<hr class="divider" /><h3 class="section-title">Edit mata pelajaran</h3><form class="stack" data-action="editSubject"><input type="hidden" name="id" value="${esc(editingSubject.id)}" /><div class="form-grid"><div class="field"><label>Nama mata pelajaran</label><input name="name" value="${esc(editingSubject.name)}" required /></div><div class="field"><label>Kelas</label><select name="grade" required>${[1, 2, 3, 4, 5, 6].map((grade) => `<option value="${grade}" ${Number(editingSubject.grade) === grade ? 'selected' : ''}>Kelas ${grade} · Fase ${grade < 3 ? 'A' : grade < 5 ? 'B' : 'C'}</option>`).join('')}</select></div><div class="field full"><label>Kategori pada rapor</label><select name="category" required>${categoryOptions(editingSubject.category)}</select></div></div><p class="hint">Pilih A. Mata Pelajaran Umum, B. Muatan Lokal, atau C. Mata Pelajaran Kekhasan Satuan Pendidikan. Pengelompokan ini digunakan pada cetakan rapor.</p><div class="actions"><button class="button primary" type="submit">Simpan perubahan</button><button class="button secondary" type="button" data-edit-cancel>Batal</button></div></form>` : ''}
        </article>
        ${canAddSubject ? `<article class="card"><h3 class="section-title">Tambah mata pelajaran</h3><form class="stack" data-action="subject"><div class="form-grid"><div class="field"><label>Nama mata pelajaran</label><input name="name" required /></div><div class="field"><label>Kelas</label><select name="grade">${[1, 2, 3, 4, 5, 6].map((grade) => `<option value="${grade}">Kelas ${grade} · Fase ${grade < 3 ? 'A' : grade < 5 ? 'B' : 'C'}</option>`).join('')}</select></div><div class="field full"><label>Kategori pada rapor</label><select name="category" required>${categoryOptions('general')}</select></div></div><button class="button primary" type="submit">Simpan mata pelajaran</button></form></article>` : ''}
        ${canAddObjective ? `<article class="card"><h3 class="section-title">Tambah tujuan pembelajaran</h3><form class="stack" data-action="objective"><div class="form-grid"><div class="field"><label>Mata pelajaran</label><select name="subjectId" required>${relevantSubjects.map((subject) => `<option value="${esc(subject.id)}">${esc(subject.name)} · Kelas ${esc(subject.grade)}</option>`).join('')}</select></div><div class="field"><label>Kode TP (opsional)</label><input name="code" /></div><div class="field full"><label>Deskripsi tujuan pembelajaran</label><textarea name="description" required></textarea></div></div><button class="button primary" type="submit" ${relevantSubjects.length ? '' : 'disabled'}>Simpan TP</button></form></article>` : ''}
      </div>
      <div class="stack">
        <article class="card"><h3 class="section-title">Bobot per mata pelajaran</h3>
          <p class="hint">Nilai tiap jenis dirata-ratakan dalam skala 0–100, lalu dikalikan bobot yang ditentukan. Jika suatu jenis berbobot di atas 0 namun belum ada nilai, rapor belum lengkap.</p>
          ${hasRole('principal') ? `<form class="stack" data-action="weights"><div class="field"><label>Periode</label><select name="termId" required>${data.terms.map((term) => `<option value="${esc(term.id)}" ${String(term.id) === termId ? 'selected' : ''}>${esc(term.academic_year)} · Semester ${esc(term.semester)}</option>`).join('')}</select></div><div class="field"><label>Mata pelajaran</label><select name="subjectId" required>${relevantSubjects.map((subject) => { const rule = scoreRules.find((item) => Number(item.subject_id) === Number(subject.id) && Number(item.term_id) === Number(termId)); return `<option value="${esc(subject.id)}">${esc(subject.name)} · K${esc(subject.grade)}${rule ? ` (${esc(rule.formative_weight)} / ${esc(rule.summative_weight)})` : ' (belum diatur)'}</option>`; }).join('')}</select></div><div class="form-grid"><div class="field"><label>Formatif (%)</label><input name="formativeWeight" type="number" min="0" max="100" step="0.1" value="${esc(initialRule?.formative_weight ?? '')}" placeholder="0–100" required /></div><div class="field"><label>Sumatif (%)</label><input name="summativeWeight" type="number" min="0" max="100" step="0.1" value="${esc(initialRule?.summative_weight ?? '')}" placeholder="0–100" required /></div></div><div class="hint">Tidak ada bobot bawaan. Jumlah yang Anda pilih harus tepat 100%.</div><div class="actions"><button class="button primary" type="submit">Simpan bobot</button><button class="button danger" type="button" data-delete="score-rule" data-term-id="${esc(termId)}" data-subject-id="${esc(relevantSubjects[0]?.id)}" ${initialRule ? '' : 'hidden'}>Hapus bobot tersimpan</button></div></form>` : `<div class="callout warning">Hanya kepala sekolah yang dapat mengatur bobot.</div>`}
        </article>
        <article class="card"><h3 class="section-title">Tujuan pembelajaran</h3>${data.objectives.length ? `<div class="list">${data.objectives.map((objective) => `<div class="list-row"><div><strong>${esc(objective.code || 'TP')} · ${esc(objective.subject_name)}</strong><small>Kelas ${esc(objective.grade)} · Fase ${esc(objective.phase)} · ${esc(objective.description)}</small></div>${canManage ? `<div class="actions"><button class="button secondary small" data-edit="objective" data-id="${esc(objective.id)}">Edit</button><button class="button danger small" data-delete="objective" data-id="${esc(objective.id)}">Hapus</button></div>` : ''}</div>`).join('')}</div>` : empty('Tambahkan TP untuk mulai membuat asesmen.')}
          ${editingObjective ? `<hr class="divider" /><h3 class="section-title">Edit tujuan pembelajaran</h3><form class="stack" data-action="editObjective"><input type="hidden" name="id" value="${esc(editingObjective.id)}" /><div class="form-grid"><div class="field"><label>Mata pelajaran</label><select name="subjectId" required>${relevantSubjects.map((subject) => `<option value="${esc(subject.id)}" ${Number(editingObjective.subject_id) === Number(subject.id) ? 'selected' : ''}>${esc(subject.name)} · Kelas ${esc(subject.grade)}</option>`).join('')}</select></div><div class="field"><label>Kode TP (opsional)</label><input name="code" value="${esc(editingObjective.code)}" /></div><div class="field full"><label>Deskripsi tujuan pembelajaran</label><textarea name="description" required>${esc(editingObjective.description)}</textarea></div></div><p class="hint">TP dikunci setelah asesmen dibuat agar riwayat penilaian tidak berubah.</p><div class="actions"><button class="button primary" type="submit">Simpan perubahan</button><button class="button secondary" type="button" data-edit-cancel>Batal</button></div></form>` : ''}
        </article>
      </div>
    </div>`;
}

function renderAssessments(): string {
  if (!data) return '';
  const teacher = hasRole('subject_teacher');
  const restrictToAssignments = hasRole('subject_teacher') && !hasRole('principal');
  const teacherAssignments = data.teacherAssignments;
  const assignedClassIds = new Set(teacherAssignments.map((assignment) => assignment.classId));
  const students = data.students.filter((student) =>
    !restrictToAssignments || assignedClassIds.has(Number(student.class_id))
  );
  const classes = data.classes.filter((room) =>
    !restrictToAssignments || assignedClassIds.has(Number(room.id))
  );
  const initialStudent = students[0];
  const initialClass = classes.find((room) =>
    Number(room.id) === Number(initialStudent?.class_id)
  ) ?? classes[0];
  const initialSubject = data.subjects.find((subject) =>
    Number(subject.grade) === Number(initialClass?.grade) &&
    String(subject.phase) === String(initialClass?.phase) &&
    (!restrictToAssignments || teacherAssignments.some((assignment) =>
      assignment.classId === Number(initialClass?.id) &&
      assignment.subjectId === Number(subject.id)
    ))
  );
  const initialObjective = data.objectives.find((objective) =>
    Number(objective.subject_id) === Number(initialSubject?.id)
  );
  const termOptions = data.terms;
  const objectiveOptions = data.objectives;
  return `
    ${pageHead('Guru mata pelajaran', 'Asesmen dan narasi', 'Catat nilai dan narasi capaian dalam satu alur, lalu tinjau narasi sebelum rapor wali kelas.', termSelect())}
    ${teacher ? `<article class="card"><h3 class="section-title">Catatan asesmen & capaian</h3><form class="stack" data-action="assessment"><input type="hidden" name="assessmentId" value="" /><div class="form-grid">
        <div class="field"><label>Kelas</label><select name="classId" required>${classes.map((room) => `<option value="${esc(room.id)}" data-grade="${esc(room.grade)}" data-phase="${esc(room.phase)}" ${Number(room.id) === Number(initialClass?.id) ? 'selected' : ''}>${esc(room.name)} · Kelas ${esc(room.grade)}</option>`).join('')}</select></div>
        <div class="field"><label>Mata pelajaran</label><select name="subjectId" required>${data.subjects.map((subject) => `<option value="${esc(subject.id)}" data-grade="${esc(subject.grade)}" data-phase="${esc(subject.phase)}" ${Number(subject.id) === Number(initialSubject?.id) ? 'selected' : ''}>${esc(subject.name)} · K${esc(subject.grade)}</option>`).join('')}</select></div>
        <div class="field"><label>Siswa</label><select name="studentId" required>${students.map((student) => `<option value="${esc(student.id)}" data-grade="${esc(student.grade)}" data-phase="${esc(student.phase)}" data-class-id="${esc(student.class_id)}" ${Number(student.id) === Number(initialStudent?.id) ? 'selected' : ''}>${esc(student.name)} · ${esc(student.class_name)}</option>`).join('')}</select></div>
        <div class="field"><label>Periode</label><select name="termId" required>${termOptions.map((term) => `<option value="${esc(term.id)}" ${String(term.id) === activeTermId ? 'selected' : ''}>${esc(term.academic_year)} · S${esc(term.semester)}</option>`).join('')}</select></div>
        <div class="field full"><label>Tujuan pembelajaran</label><select name="objectiveId" required>${objectiveOptions.map((objective) => `<option value="${esc(objective.id)}" data-grade="${esc(objective.grade)}" data-phase="${esc(objective.phase)}" data-subject-id="${esc(objective.subject_id)}" ${Number(objective.id) === Number(initialObjective?.id) ? 'selected' : ''}>${esc(objective.code || 'TP')} · ${esc(objective.description)}</option>`).join('')}</select></div>
        <div class="field full"><label class="check-option"><input name="includeAssessment" type="checkbox" value="true" checked data-toggle-assessment /><span>Catat nilai asesmen juga</span></label></div>
        <fieldset class="assessment-fields" data-assessment-fields><legend>Data asesmen</legend><div class="form-grid">
          <div class="field"><label>Jenis</label><select name="kind" required><option value="summative" selected>Sumatif</option><option value="formative">Formatif</option></select></div>
          <div class="field"><label>Nama asesmen</label><input name="title" required /></div>
          <div class="field"><label>Nilai</label><input name="score" type="number" min="0" step="0.1" required /></div>
          <div class="field"><label>Nilai maksimal</label><input name="maxScore" type="number" min="0.1" step="0.1" value="100" required /></div>
          <div class="field full"><label>Tanggal</label><input name="assessedOn" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></div>
        </div></fieldset>
        <div class="field"><label>Narasi capaian (opsional)</label><textarea name="narrative" maxlength="2000" rows="4" placeholder="Jelaskan kekuatan dan hal yang dapat ditingkatkan secara spesifik."></textarea></div>
      </div>
      <p class="hint">Nilai asesmen yang sudah tersimpan ditampilkan terkunci; gunakan tombol Update pada rekap TP untuk mengoreksinya. Matikan centang nilai asesmen untuk menyimpan narasi saja. Saat mengedit asesmen, narasi kosong tidak mengubah narasi yang sudah tersimpan. Menyimpan ulang narasi akan menghapus tanda tinjauan agar diperiksa kembali.</p>
      <div class="actions"><button class="button primary" type="submit" data-assessment-submit ${students.length && objectiveOptions.length && termOptions.length ? '' : 'disabled'}>Simpan asesmen & narasi</button><button class="button secondary" type="button" data-cancel-assessment-edit hidden>Batal mengedit</button></div>
      <p class="hint" data-assessment-editing-status hidden></p>
      <div data-assessment-records></div></form></article>` : `<div class="callout warning">Pencatatan asesmen dan peninjauan narasi hanya tersedia bagi akun guru mata pelajaran.</div>`}
    ${teacher && data.narratives.length ? `<article class="card" style="margin-top:18px"><h3 class="section-title">Narasi untuk ditinjau</h3><div class="table-wrap"><table><thead><tr><th>Siswa</th><th>Mata pelajaran / periode</th><th>Narasi</th><th>Status</th></tr></thead><tbody>${data.narratives.map((narrative) => `<tr><td>${esc(narrative.student_name)}</td><td>${esc(narrative.subject_name)}<div class="hint">${esc(narrative.academic_year)} · S${esc(narrative.semester)}</div></td><td>${esc(narrative.content)}</td><td>${narrative.reviewed_at ? '<span class="badge good">Ditinjau</span>' : `<button class="button secondary small" data-review-narrative data-student="${esc(narrative.student_id)}" data-subject="${esc(narrative.subject_id)}" data-term="${esc(narrative.term_id)}">Tandai ditinjau</button>`}</td></tr>`).join('')}</tbody></table></div></article>` : ''}
    <article class="card" style="margin-top:18px"><h3 class="section-title">Alur kerja</h3><p class="hint">Gunakan siswa, kelas/fase, dan periode yang sesuai. Nilai dinormalisasi ke skala 100 per jenis asesmen, kemudian dihitung memakai bobot yang disimpan kepala sekolah untuk mata pelajaran dan periode tersebut. Nilai tidak otomatis diterbitkan.</p></article>`;
}

function renderAttendance(): string {
  if (!data) return '';
  const canImport = hasRole('principal') || hasRole('homeroom_teacher');
  const attendanceClasses = hasRole('principal')
    ? data.classes
    : data.classes.filter((room) => data!.homeroomClasses.includes(Number(room.id)));
  const summaries = data.attendanceSummaries.filter(
    (summary) => Number(summary.term_id) === Number(activeTermId) &&
      Number(summary.class_id) === Number(attendanceClassId)
  );
  const effectiveDays = summaries[0]?.effective_days ?? '';
  const students = data.students.filter((student) => Number(student.class_id) === Number(attendanceClassId));
  return `
    ${pageHead('Kehadiran', 'Kehadiran siswa', 'Isi jumlah hari efektif dan ketidakhadiran per siswa; hadir dihitung otomatis sebagai sisa hari efektif.')}
    <div class="grid two">
      <article class="card"><h3 class="section-title">Rekap manual per rombel</h3>
        ${canImport ? `<form class="stack" data-action="manualAttendance">
          <div class="form-grid">
            <div class="field"><label>Periode</label><select name="termId" required>${data.terms.map((term) => `<option value="${esc(term.id)}" ${String(term.id) === activeTermId ? 'selected' : ''}>${esc(term.academic_year)} · Semester ${esc(term.semester)}</option>`).join('')}</select></div>
            <div class="field"><label>Rombel</label><select name="classId" required>${attendanceClasses.map((room) => `<option value="${esc(room.id)}" ${String(room.id) === attendanceClassId ? 'selected' : ''}>${esc(room.name)} · Kelas ${esc(room.grade)}</option>`).join('')}</select></div>
            <div class="field"><label>Hari efektif</label><input name="effectiveDays" type="number" min="1" max="400" step="1" value="${esc(effectiveDays)}" required /></div>
          </div>
          <p class="hint">Isi Alpha, Izin, dan Sakit untuk setiap siswa. Jumlahnya tidak boleh melebihi hari efektif. Untuk menetapkan seluruh siswa hadir, gunakan tombol di bawah.</p>
          ${students.length ? `<div class="table-wrap"><table><thead><tr><th>Siswa</th><th>Alpha</th><th>Izin</th><th>Sakit</th></tr></thead><tbody>${students.map((student) => {
            const summary = summaries.find((item) => Number(item.student_id) === Number(student.id));
            return `<tr><td>${esc(student.name)}<div class="hint">${esc(student.student_code)}</div></td><td><input aria-label="Alpha ${esc(student.name)}" name="alpha-${esc(student.id)}" type="number" min="0" step="1" value="${esc(summary?.alpha_days ?? 0)}" required /></td><td><input aria-label="Izin ${esc(student.name)}" name="excused-${esc(student.id)}" type="number" min="0" step="1" value="${esc(summary?.excused_days ?? 0)}" required /></td><td><input aria-label="Sakit ${esc(student.name)}" name="sick-${esc(student.id)}" type="number" min="0" step="1" value="${esc(summary?.sick_days ?? 0)}" required /></td></tr>`;
          }).join('')}</tbody></table></div><div class="actions"><button class="button secondary" type="button" data-all-present>Semua hadir</button><button class="button primary" type="submit">Simpan rekap</button></div>` : `<div class="callout warning">Belum ada siswa pada rombel ini.</div>`}
        </form>` : `<div class="callout warning">Rekap manual hanya dapat diisi kepala sekolah atau wali kelas yang ditugaskan pada rombel.</div>`}
      </article>
      <div class="stack">
      <article class="card"><h3 class="section-title">Impor ekspor XLSX</h3>
        <div class="callout">Kolom wajib: <strong>Tanggal, ID_Siswa, Nama, Kelas, Status</strong>. Status yang diterima: A (alfa), H (hadir), I (izin), S (sakit). Status legacy L/M tidak diterjemahkan dan akan membatalkan seluruh impor.</div>
        <p class="hint">Jika nama/kelas berbeda, sistem memberi peringatan tetapi tetap mencocokkan berdasarkan ID_Siswa. Baris dengan ID tidak dikenal, status bertentangan, tanggal salah, atau konflik status akan membatalkan impor secara utuh. Impor ulang status identik tidak membuat duplikat.</p>
        ${canImport ? `<form class="stack" data-action="attendance" style="margin-top:18px"><div class="field"><label>File laporan harian (.xlsx)</label><input name="file" type="file" accept=".xlsx" required /></div><button class="button primary" type="submit">Validasi dan impor</button></form>` : `<div class="callout warning">Hanya kepala sekolah dan wali kelas yang dapat mengimpor data kehadiran.</div>`}
      </article>
      <article class="card"><h3 class="section-title">Riwayat impor</h3>${data.attendanceImports.length ? `<div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Baris baru</th><th>Tidak berubah</th></tr></thead><tbody>${data.attendanceImports.map((item) => `<tr><td>${esc(item.imported_at)}</td><td>${esc(item.rows_added)}</td><td>${esc(item.rows_unchanged)}</td></tr>`).join('')}</tbody></table></div>` : empty('Belum ada impor.')}</article>
      </div>
    </div>`;
}

function statusBadge(status: string): string {
  const labels: Record<string, string> = {
    draft: 'Draf',
    homeroom_review: 'Ditinjau wali kelas',
    principal_approval: 'Persetujuan kepala sekolah',
    finalized: 'Final'
  };
  const style = status === 'finalized' ? 'good' : status === 'draft' ? 'warn' : '';
  return `<span class="badge ${style}">${esc(labels[status] ?? status)}</span>`;
}

function renderReports(): string {
  if (!data) return '';
  const activeTerm = selectedTerm();
  const rows = reportRows;
  return `
    ${pageHead('Leger & rapor', 'Rapor semester', 'Tinjau kelengkapan data per siswa sebelum wali kelas dan kepala sekolah melanjutkan alur penerbitan.', termSelect())}
    <article class="card"><div class="table-wrap">
      ${rows.length ? `<table><thead><tr><th>Siswa / rombel</th><th>Nilai mapel</th><th>Kehadiran</th><th>Status</th><th>Kesiapan / tindakan</th></tr></thead><tbody>
      ${rows.map((row) => {
        const scoreCells = row.subjects.map((subject) => `<details><summary>${esc(subject.name)}: <strong>${subject.score === null ? '—' : esc(subject.score)}</strong></summary><div class="hint">${esc(subject.narrative || 'Narasi belum diisi.')}</div><span class="badge ${subject.narrativeReviewed ? 'good' : 'warn'}">${subject.narrativeReviewed ? 'Narasi ditinjau' : 'Narasi belum ditinjau'}</span></details>`).join('');
        const readyText = row.ready ? '<span class="badge good">Lengkap</span>' : `<span class="badge warn">${row.issues.length} hal perlu dilengkapi</span><div class="hint">${row.issues.map(esc).join('<br />')}</div>`;
        let action = '';
        if (row.ready && row.status === 'draft' && hasRole('homeroom_teacher')) action = `<button class="button primary small" data-report-action="review" data-student="${row.student.id}">Tinjau rapor</button>`;
        if (row.ready && row.status === 'homeroom_review' && hasRole('principal')) action = `<button class="button secondary small" data-report-action="approve" data-student="${row.student.id}">Setujui</button>`;
        if (row.ready && row.status === 'principal_approval' && hasRole('principal')) action = `<button class="button primary small" data-report-action="finalize" data-student="${row.student.id}">Finalkan</button>`;
        if (row.status === 'finalized') action = `<button class="button secondary small" data-report-action="print" data-student="${row.student.id}">Buka rapor</button>`;
        if (row.status !== 'draft' && hasRole('principal')) action += `<button class="button danger small" data-report-action="reopen" data-student="${row.student.id}">Periksa ulang</button>`;
        return `<tr><td><strong>${esc(row.student.name)}</strong><div class="hint">${esc(row.student.student_code)} · ${esc(row.student.class_name)}</div></td><td>${scoreCells || '—'}</td><td>H ${row.attendance.H} · A ${row.attendance.A} · I ${row.attendance.I} · S ${row.attendance.S}</td><td>${statusBadge(row.status)}</td><td>${readyText}<div class="actions" style="margin-top:8px">${action}</div></td></tr>`;
      }).join('')}
      </tbody></table>` : empty(activeTerm ? 'Belum ada data rapor untuk periode ini.' : 'Tambahkan periode rapor di Pengaturan.')}
    </div></article>
    <p class="hint">Rapor mensyaratkan bobot yang tersimpan, asesmen sesuai semua jenis berbobot, narasi yang sudah ditinjau guru, dan setidaknya satu data kehadiran dalam rentang periode. Isi kokurikuler, profil, dan ekstrakurikuler dapat dilengkapi wali kelas.</p>
    ${hasRole('homeroom_teacher') ? renderHomeroomReportForms(rows) : ''}`;
}

function renderHomeroomReportForms(rows: ReportRow[]): string {
  if (!data) return '';
  const homeroomStudents = hasRole('principal')
    ? data.students
    : data.students.filter((student) => data!.homeroomClasses.includes(Number(student.class_id)));
  const firstStudentId = homeroomStudents[0]?.id;
  const forms: [string, string, string, string][] = [
    ['kokurikuler', 'Kokurikuler', 'Tuliskan kegiatan/tema dan perkembangan murid yang akan dicetak.', 'Contoh: Ananda menunjukkan kolaborasi dan kreativitas dalam kegiatan ...'],
    ['ekstrakurikuler', 'Rincian kegiatan ekstrakurikuler', 'Satu kegiatan per baris dengan format Nama kegiatan | Keterangan.', 'Pramuka | Ananda berpartisipasi aktif dan bekerja sama dengan kelompok.'],
    ['profil', 'Perkembangan profil (opsional)', 'Bagian tambahan; isi bila sekolah menggunakannya.', '']
  ];
  return `<article class="card" style="margin-top:18px"><h3 class="section-title">Isian rapor wali kelas</h3><p class="hint">Bagian ini hanya tersedia untuk wali kelas. Lengkapi kokurikuler dan rincian kegiatan sebelum rapor difinalkan; nilai dan predikat ekstrakurikuler tersedia di menu khusus.</p>
    ${forms.map(([key, title, description, placeholder]) => {
     const current = rows.find((row) => row.student.id === Number(firstStudentId))?.sections[key] ?? '';
     return `<form class="stack report-section-form" data-action="section">
       <div class="field"><label>Siswa</label><select name="studentId" required>${homeroomStudents.map((student) => `<option value="${esc(student.id)}">${esc(student.name)} · ${esc(student.class_name)}</option>`).join('')}</select></div>
       <input type="hidden" name="sectionKey" value="${key}" />
       <input type="hidden" name="termId" value="${esc(activeTermId)}" />
       <div class="field"><label>${title}</label><textarea name="content" maxlength="4000" rows="${key === 'ekstrakurikuler' ? 4 : 3}" placeholder="${esc(placeholder)}">${esc(current)}</textarea><span class="hint">${description}</span></div>
       <button class="button secondary" type="submit" ${homeroomStudents.length ? '' : 'disabled'}>Simpan ${title.toLocaleLowerCase('id-ID')}</button>
     </form>`;
    }).join('')}
  </article>`;
}

function renderHomeroomNotes(): string {
  if (!data || !hasRole('homeroom_teacher')) {
    return '<div class="callout warning">Menu catatan hanya dapat diakses oleh wali kelas.</div>';
  }
  const classes = data.classes.filter((room) =>
    data!.homeroomClasses.includes(Number(room.id))
  );
  const currentClass = classes.find((room) => String(room.id) === homeroomClassId);
  return `
    ${pageHead('Khusus wali kelas', 'Catatan wali kelas', 'Rekap dan lengkapi catatan tiap murid sebelum rapor ditinjau.', `<div class="split">${termSelect()}<select class="top-select" id="homeroom-class-select" aria-label="Rombel wali kelas">${classes.map((room) => `<option value="${esc(room.id)}" ${String(room.id) === homeroomClassId ? 'selected' : ''}>${esc(room.name)} · Kelas ${esc(room.grade)}</option>`).join('')}</select></div>`)}
    <article class="card">
      <div class="section-heading">
        <div><h3 class="section-title">Rekapitulasi Catatan Wali Kelas</h3><p class="hint">${esc(currentClass?.name || 'Belum ada rombel yang ditugaskan')}</p></div>
        <button class="button secondary small" type="button" data-toggle-bulk-note ${classes.length ? '' : 'disabled'}>${bulkNotesOpen ? 'Tutup isi sekaligus' : 'Isi sekaligus'}</button>
      </div>
      ${bulkNotesOpen ? `<form class="stack bulk-note-form" data-action="bulkHomeroomNotes">
        <input type="hidden" name="classId" value="${esc(homeroomClassId)}" /><input type="hidden" name="termId" value="${esc(activeTermId)}" />
        <div class="field"><label>Catatan untuk siswa yang belum memiliki catatan</label><textarea name="content" rows="3" maxlength="4000" required placeholder="Catatan yang sama akan diisi hanya untuk baris kosong. Catatan yang sudah ada tidak akan ditimpa."></textarea></div>
        <div class="actions"><button class="button primary" type="submit">Isi catatan kosong</button><button class="button secondary" type="button" data-toggle-bulk-note>Batal</button></div>
      </form>` : ''}
      <div class="field note-search"><label for="homeroom-note-search">Cari nama murid</label><input id="homeroom-note-search" type="search" placeholder="Cari nama murid..." /></div>
      ${homeroomNotes.length ? `<div class="table-wrap"><table><thead><tr><th>No</th><th>Nama</th><th>Catatan</th><th>Aksi</th></tr></thead><tbody>
        ${homeroomNotes.map((row, index) => {
          const canEdit = !row.status || row.status === 'draft';
          const isEditing = editingHomeroomNoteId === Number(row.student_id);
          return `<tr data-note-row data-search="${esc(`${row.student_name} ${row.student_code}`.toLocaleLowerCase('id-ID'))}">
            <td>${index + 1}</td><td><strong>${esc(row.student_name)}</strong><div class="hint">${esc(row.student_code)}</div></td>
            <td>${isEditing ? `<form class="stack note-edit-form" data-action="homeroomNote"><input type="hidden" name="studentId" value="${esc(row.student_id)}" /><input type="hidden" name="termId" value="${esc(activeTermId)}" /><textarea name="content" rows="3" maxlength="4000">${esc(row.content)}</textarea><div class="actions"><button class="button primary small" type="submit">Simpan</button><button class="button secondary small" type="button" data-cancel-note>Batal</button></div></form>` : row.content ? `<div class="note-content">${esc(row.content)}</div>` : '<span class="hint"><em>Belum ada catatan</em></span>'}</td>
            <td>${!isEditing && canEdit ? `<button class="button secondary small" type="button" data-edit-note="${esc(row.student_id)}">Edit</button>` : !canEdit ? '<span class="badge">Rapor dikunci</span>' : ''}</td>
          </tr>`;
        }).join('')}
      </tbody></table></div>` : empty(currentClass ? 'Belum ada siswa pada rombel ini.' : 'Pilih rombel wali kelas terlebih dahulu.')}
      <p class="hint">Catatan pada rapor yang sudah ditinjau akan terkunci. Isi sekaligus hanya menambahkan catatan untuk siswa yang belum memiliki catatan dan rapornya masih draf.</p>
    </article>`;
}

function renderExtracurricularGrades(): string {
  if (!data || !hasRole('homeroom_teacher')) {
    return '<div class="callout warning">Menu nilai ekstrakurikuler hanya dapat diakses oleh wali kelas.</div>';
  }
  const classes = data.classes.filter((room) =>
    data!.homeroomClasses.includes(Number(room.id))
  );
  const students = data.students.filter((student) =>
    Number(student.class_id) === Number(homeroomClassId)
  );
  const editingRow = extracurricularRows.find(
    (row) => Number(row.id) === editingExtracurricularId
  );
  const labels: Record<ExtracurricularRow['predicate'], string> = {
    sangat_baik: 'Sangat Baik',
    baik: 'Baik',
    cukup: 'Cukup',
    kurang: 'Kurang'
  };
  return `
    ${pageHead('Khusus wali kelas', 'Nilai ekstrakurikuler', 'Catat predikat dan keterangan kegiatan ekstrakurikuler setiap murid.', `<div class="split">${termSelect()}<select class="top-select" id="homeroom-class-select" aria-label="Rombel wali kelas">${classes.map((room) => `<option value="${esc(room.id)}" ${String(room.id) === homeroomClassId ? 'selected' : ''}>${esc(room.name)} · Kelas ${esc(room.grade)}</option>`).join('')}</select></div>`)}
    <div class="grid two">
      <article class="card"><h3 class="section-title">${editingRow ? 'Edit nilai ekstrakurikuler' : 'Input nilai ekstrakurikuler'}</h3>
        <form class="stack" data-action="extracurricularAssessment">
          ${editingRow ? `<input type="hidden" name="id" value="${esc(editingRow.id)}" />` : ''}
          <input type="hidden" name="termId" value="${esc(activeTermId)}" />
          <div class="form-grid">
            <div class="field full"><label>Siswa</label><select name="studentId" required>${students.map((student) => `<option value="${esc(student.id)}" ${Number(editingRow?.student_id) === Number(student.id) ? 'selected' : ''}>${esc(student.name)} · ${esc(student.class_name)}</option>`).join('')}</select></div>
            <div class="field full"><label>Kegiatan ekstrakurikuler</label><input name="activity" maxlength="120" value="${esc(editingRow?.activity)}" placeholder="Contoh: Pramuka" required /></div>
            <div class="field full"><label>Predikat</label><select name="predicate" required>${(['sangat_baik', 'baik', 'cukup', 'kurang'] as const).map((predicate) => `<option value="${predicate}" ${editingRow?.predicate === predicate ? 'selected' : ''}>${labels[predicate]}</option>`).join('')}</select></div>
            <div class="field full"><label>Keterangan (opsional)</label><textarea name="description" rows="3" maxlength="1000">${esc(editingRow?.description)}</textarea></div>
          </div>
          <div class="actions"><button class="button primary" type="submit" ${students.length ? '' : 'disabled'}>Simpan nilai</button>${editingRow ? '<button class="button secondary" type="button" data-cancel-extracurricular>Batal</button>' : ''}</div>
        </form>
      </article>
      <article class="card"><h3 class="section-title">Nilai yang sudah dicatat</h3>
        ${extracurricularRows.length ? `<div class="table-wrap"><table><thead><tr><th>Murid / kegiatan</th><th>Predikat</th><th>Keterangan</th><th>Aksi</th></tr></thead><tbody>
          ${extracurricularRows.map((row) => {
            const canEdit = !row.report_status || row.report_status === 'draft';
            return `<tr><td><strong>${esc(row.student_name)}</strong><div class="hint">${esc(row.activity)}</div></td><td>${labels[row.predicate]}</td><td>${esc(row.description || '—')}</td><td>${canEdit ? `<div class="actions"><button class="button secondary small" type="button" data-edit-extracurricular="${esc(row.id)}">Edit</button><button class="button danger small" type="button" data-delete="extracurricular-assessment" data-id="${esc(row.id)}">Hapus</button></div>` : '<span class="badge">Rapor dikunci</span>'}</td></tr>`;
          }).join('')}
        </tbody></table></div>` : empty('Belum ada nilai ekstrakurikuler pada periode dan rombel ini.')}
      </article>
    </div>`;
}

function renderRoleChoices(selectedRoles: readonly Role[]): string {
  const options: [Role, string][] = [
    ['subject_teacher', roleLabel.subject_teacher],
    ['homeroom_teacher', roleLabel.homeroom_teacher],
    ['principal', roleLabel.principal]
  ];
  return `<fieldset class="field"><legend>Peran pengguna</legend><div class="check-list">${options.map(([role, label]) => `<label class="check-option"><input type="checkbox" name="roles" value="${role}" ${selectedRoles.includes(role) ? 'checked' : ''} /><span>${esc(label)}</span></label>`).join('')}</div></fieldset>`;
}

function renderTeachingAssignments(selected: readonly TeachingAssignment[]): string {
  if (!data) return '';
  if (!data.classes.length || !data.subjects.length) {
    return `<div class="field full"><span class="field-label">Mapel yang diajar</span><p class="hint">Buat kelas dan mata pelajaran terlebih dahulu untuk menambahkan penugasan.</p></div>`;
  }
  return `<fieldset class="field full"><legend>Mapel yang diajar per kelas</legend><p class="hint">Pilih mapel yang tersedia untuk tingkat/fase setiap kelas. Penugasan berlaku untuk akun guru mata pelajaran.</p><div class="assignment-list">${data.classes.map((room) => {
    const subjects = data!.subjects.filter((subject) =>
      Number(subject.grade) === Number(room.grade) && subject.phase === room.phase
    );
    if (!subjects.length) return '';
    return `<div class="assignment-row"><strong>${esc(room.name)} · Kelas ${esc(room.grade)} / Fase ${esc(room.phase)}</strong><div class="check-list">${subjects.map((subject) => `<label class="check-option"><input type="checkbox" name="teacherAssignment" value="${esc(room.id)}:${esc(subject.id)}" ${selected.some((assignment) => assignment.classId === Number(room.id) && assignment.subjectId === Number(subject.id)) ? 'checked' : ''} /><span>${esc(subject.name)}</span></label>`).join('')}</div></div>`;
  }).join('') || '<p class="hint">Belum ada mata pelajaran yang sesuai dengan tingkat/fase kelas.</p>'}</div></fieldset>`;
}

function renderHomeroomAssignments(selectedClassIds: readonly number[]): string {
  if (!data) return '';
  return `<fieldset class="field full"><legend>Rombel wali kelas</legend><p class="hint">Pilih rombel yang menjadi tanggung jawab wali kelas.</p><div class="check-list">${data.classes.map((room) => `<label class="check-option"><input type="checkbox" name="homeroomClass" value="${esc(room.id)}" ${selectedClassIds.includes(Number(room.id)) ? 'checked' : ''} /><span>${esc(room.name)} · Kelas ${esc(room.grade)}</span></label>`).join('') || '<p class="hint">Belum ada kelas.</p>'}</div></fieldset>`;
}

function renderSettings(): string {
  if (!data) return '';
  const settings = data.settings;
  const isPrincipal = hasRole('principal');
  const editingTerm = editing?.type === 'term' ? data.terms.find((term) => Number(term.id) === editing!.id) : undefined;
  const editingUser = editing?.type === 'user' ? data.users.find((user) => Number(user.id) === editing!.id) : undefined;
  return `
    ${pageHead('Kepala sekolah', 'Pengaturan sekolah', 'Kelola profil, KKTP, pengelompokan mata pelajaran, dan periode rapor.')}
    <div class="grid two">
      <article class="card"><h3 class="section-title">Identitas sekolah</h3>
        ${settings.logo_url ? `<img class="school-logo-preview" src="${esc(settings.logo_url)}" alt="Logo sekolah saat ini" />` : ''}
        ${isPrincipal ? renderSchoolSettingsForm(settings) : `<div class="callout warning">Hanya kepala sekolah yang dapat mengedit identitas sekolah.</div>`}
      </article>
      <div class="stack">
        <article class="card"><h3 class="section-title">Periode akademik</h3>${data.terms.length ? `<div class="list">${data.terms.map((term) => `<div class="list-row"><div><strong>${esc(term.academic_year)} · Semester ${esc(term.semester)}</strong><small>${esc(term.starts_on)} sampai ${esc(term.ends_on)}</small></div>${isPrincipal ? `<div class="actions"><button class="button secondary small" data-edit="term" data-id="${esc(term.id)}">Edit</button><button class="button danger small" data-delete="term" data-id="${esc(term.id)}">Hapus</button></div>` : ''}</div>`).join('')}</div>` : empty('Belum ada periode.')}
          ${editingTerm ? `<hr class="divider" /><h3 class="section-title">Edit periode</h3><form class="stack" data-action="editTerm"><input type="hidden" name="id" value="${esc(editingTerm.id)}" /><div class="form-grid"><div class="field"><label>Tahun ajaran</label><input name="academicYear" value="${esc(editingTerm.academic_year)}" required /></div><div class="field"><label>Semester</label><select name="semester"><option value="1" ${Number(editingTerm.semester) === 1 ? 'selected' : ''}>Semester 1</option><option value="2" ${Number(editingTerm.semester) === 2 ? 'selected' : ''}>Semester 2</option></select></div><div class="field"><label>Tanggal mulai</label><input name="startsOn" type="date" value="${esc(editingTerm.starts_on)}" required /></div><div class="field"><label>Tanggal akhir</label><input name="endsOn" type="date" value="${esc(editingTerm.ends_on)}" required /></div></div><p class="hint">Periode tidak dapat diubah setelah dipakai oleh rapor, asesmen, bobot, atau kehadiran.</p><div class="actions"><button class="button primary" type="submit">Simpan perubahan</button><button class="button secondary" type="button" data-edit-cancel>Batal</button></div></form>` : ''}
          ${isPrincipal ? `<hr class="divider" /><form class="stack" data-action="term"><div class="form-grid"><div class="field"><label>Tahun ajaran</label><input name="academicYear" placeholder="2026/2027" required /></div><div class="field"><label>Semester</label><select name="semester"><option value="1">Semester 1</option><option value="2">Semester 2</option></select></div><div class="field"><label>Tanggal mulai</label><input name="startsOn" type="date" required /></div><div class="field"><label>Tanggal akhir</label><input name="endsOn" type="date" required /></div></div><button class="button primary" type="submit">Tambah periode</button></form>` : ''}
        </article>
        <article class="card"><h3 class="section-title">Akun pengguna</h3>${data.users.length ? `<div class="list">${data.users.map((user) => `<div class="list-row"><div><strong>${esc(user.name)}</strong><small>${esc(user.username)} · ${esc(user.roles.map((role) => roleLabel[role]).join(' · '))}</small></div>${isPrincipal ? `<div class="actions"><button class="button secondary small" data-edit="user" data-id="${esc(user.id)}">Edit</button><button class="button danger small" data-delete="user" data-id="${esc(user.id)}">Hapus</button></div>` : ''}</div>`).join('')}</div>` : empty('Daftar akun hanya dapat dilihat kepala sekolah.')}
          ${editingUser ? `<hr class="divider" /><h3 class="section-title">Edit akun pengguna</h3><form class="stack" data-action="editUser"><input type="hidden" name="id" value="${esc(editingUser.id)}" /><div class="form-grid"><div class="field"><label>Nama lengkap</label><input name="name" value="${esc(editingUser.name)}" required /></div><div class="field"><label>Nama pengguna</label><input name="username" value="${esc(editingUser.username)}" required /></div><div class="field full">${renderRoleChoices(editingUser.roles)}</div><div class="field"><label>Kata sandi baru (opsional, min. 12 karakter)</label><input name="password" type="password" minlength="12" autocomplete="new-password" /></div>${renderHomeroomAssignments(editingUser.homeroom_classes)}${renderTeachingAssignments(editingUser.teacher_assignments)}</div><p class="hint">Akun kepala sekolah terakhir tidak dapat kehilangan peran kepala sekolah.</p><div class="actions"><button class="button primary" type="submit">Simpan perubahan</button><button class="button secondary" type="button" data-edit-cancel>Batal</button></div></form>` : ''}
          ${isPrincipal ? `<hr class="divider" /><form class="stack" data-action="user"><div class="form-grid"><div class="field"><label>Nama lengkap</label><input name="name" required /></div><div class="field"><label>Nama pengguna</label><input name="username" required /></div><div class="field full">${renderRoleChoices(['subject_teacher'])}</div><div class="field"><label>Kata sandi sementara (min. 12 karakter)</label><input name="password" type="password" minlength="12" required /></div>${renderHomeroomAssignments([])}${renderTeachingAssignments([])}</div><button class="button primary" type="submit">Buat akun</button></form>` : ''}
        </article>
      </div>
    </div>`;
}

function renderSchoolSettingsForm(settings: AppData['settings']): string {
  const field = (name: string, setting: keyof AppData['settings'], label: string): string =>
    `<div class="field"><label>${label}</label><input name="${name}" value="${esc(settings[setting])}" /></div>`;
  return `<form class="stack" data-action="settings">
    <div class="form-grid">
      ${field('name', 'name', 'Nama sekolah')}
      ${field('npsn', 'npsn', 'NPSN')}
      <div class="field full"><label>Alamat sekolah (jalan)</label><input name="address" value="${esc(settings.address)}" /></div>
      ${field('postalCode', 'postal_code', 'Kode pos')}
      ${field('village', 'village', 'Desa/kelurahan')}
      ${field('district', 'district', 'Kecamatan')}
      ${field('regency', 'regency', 'Kabupaten/kota')}
      ${field('province', 'province', 'Provinsi')}
      ${field('city', 'city', 'Kota untuk tanggal dan tempat tanda tangan')}
      ${field('principalName', 'principal_name', 'Nama kepala sekolah untuk cetak rapor')}
      <div class="field"><label>KKTP Satuan Pendidikan (0–100)</label><input name="kktp" type="number" min="0" max="100" step="1" value="${esc(settings.kktp ?? '')}" placeholder="Contoh: 70" /></div>
      ${field('website', 'website', 'Website')}
      ${field('email', 'email', 'E-mail')}
      <div class="field full"><label>Unggah logo dari komputer (PNG, JPEG, atau WebP · maks. 1 MB)</label><input name="logoFile" type="file" accept="image/png,image/jpeg,image/webp" /></div>
      ${settings.logo_url ? '<label class="check-option"><input name="clearLogo" type="checkbox" value="true" /><span>Hapus logo saat ini</span></label>' : ''}
    </div>
    <p class="hint">KKTP digunakan untuk memberi warna merah pada nilai akhir yang lebih rendah. Nama kepala sekolah akan dicetak di area tanda tangan. Jika logo tidak diganti atau dihapus, logo yang tersimpan tetap digunakan untuk cover.</p>
    <button class="button primary" type="submit">Simpan identitas sekolah</button>
  </form>`;
}

async function handleSubmit(form: HTMLFormElement): Promise<void> {
  const action = form.dataset.action;
  const formData = new FormData(form);
  const fields = Object.fromEntries(formData.entries());
  if (action === 'studentBiodata') {
    const photoFile = formData.get('photoFile');
    const body: Record<string, unknown> = Object.fromEntries(formData.entries());
    delete body.photoFile;
    if (photoFile instanceof File && photoFile.size > 0) {
      body.photoData = await localImageDataUrl(photoFile, 'pas foto');
    }
    body.clearPhoto = formData.get('clearPhoto') === 'true';
    await request(`/api/students/${encodeURIComponent(String(fields.id))}/biodata`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    screen = 'students';
    studentBiodata = null;
    await refresh();
    showToast('Biodata siswa berhasil disimpan.');
    return;
  }
  if (action === 'setup' || action === 'login') {
    const result = await request<{ user: User }>(`/api/auth/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields)
    });
    data = null;
    editing = null;
    screen = 'dashboard';
    await refresh();
    showToast(`Selamat datang, ${result.user.name}.`);
    return;
  }
  if (action === 'assessment') {
    const includeAssessment = formData.has('includeAssessment');
    const assessmentId = String(fields.assessmentId ?? '').trim();
    const payload = {
      studentId: Number(fields.studentId),
      objectiveId: Number(fields.objectiveId),
      termId: Number(fields.termId),
      includeAssessment,
      ...(includeAssessment ? {
        kind: fields.kind,
        title: fields.title,
        score: fields.score,
        maxScore: fields.maxScore,
        assessedOn: fields.assessedOn
      } : {}),
      narrative: String(fields.narrative ?? '').trim()
    };
    if (assessmentId) {
      await request(`/api/assessments/${encodeURIComponent(assessmentId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      await post('/api/assessments', payload);
    }
    activeTermId = String(fields.termId);
    editingAssessmentId = null;
    if (assessmentId && includeAssessment) {
      dismissedAssessmentNoticeKey =
        `${payload.studentId}:${payload.termId}:${payload.objectiveId}`;
    }
    await refresh();
    if (assessmentId && includeAssessment) {
      const form = appRoot.querySelector<HTMLFormElement>('form[data-action="assessment"]');
      const student = form?.querySelector<HTMLSelectElement>('select[name="studentId"]');
      const term = form?.querySelector<HTMLSelectElement>('select[name="termId"]');
      const objective = form?.querySelector<HTMLSelectElement>('select[name="objectiveId"]');
      if (form && student && term && objective) {
        student.value = String(payload.studentId);
        term.value = String(payload.termId);
        syncLinkedChoices(form);
        objective.value = String(payload.objectiveId);
        syncLinkedChoices(form);
        updateAssessmentRecords(form);
      }
    }
    showToast(assessmentId
      ? includeAssessment
        ? 'Asesmen dan narasi berhasil diperbarui.'
        : 'Narasi capaian berhasil diperbarui.'
      : includeAssessment
        ? 'Asesmen dan narasi berhasil disimpan.'
        : 'Narasi capaian berhasil disimpan.');
    return;
  }
  if (action === 'homeroomNote') {
    await post('/api/homeroom/notes', {
      studentId: Number(fields.studentId),
      termId: Number(fields.termId),
      content: String(fields.content ?? '')
    });
    editingHomeroomNoteId = null;
    await refresh();
    showToast('Catatan wali kelas berhasil disimpan.');
    return;
  }
  if (action === 'bulkHomeroomNotes') {
    const result = await post<{ savedCount: number }>('/api/homeroom/notes/bulk', {
      classId: Number(fields.classId),
      termId: Number(fields.termId),
      content: String(fields.content ?? '')
    });
    bulkNotesOpen = false;
    await refresh();
    showToast(result.savedCount
      ? `${result.savedCount} catatan kosong berhasil diisi.`
      : 'Tidak ada catatan kosong yang dapat diisi.');
    return;
  }
  if (action === 'extracurricularAssessment') {
    await post('/api/extracurricular-assessments', {
      ...(fields.id ? { id: Number(fields.id) } : {}),
      studentId: Number(fields.studentId),
      termId: Number(fields.termId),
      activity: fields.activity,
      predicate: fields.predicate,
      description: fields.description
    });
    editingExtracurricularId = null;
    await refresh();
    showToast('Nilai ekstrakurikuler berhasil disimpan.');
    return;
  }
  if (action === 'attendance') {
    const file = (fields.file as File | undefined);
    if (!file || file.size === 0) throw new Error('Pilih file XLSX terlebih dahulu.');
    const response = await fetch('/api/attendance/import', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: await file.arrayBuffer()
    });
    const result = (await response.json()) as {
      error?: string;
      imported?: number;
      unchanged?: number;
      warnings?: { row: number; message: string }[];
      issues?: { row: number; message: string }[];
    };
    if (!response.ok) {
      const details = (result.issues ?? []).slice(0, 8).map((item) => `Baris ${item.row}: ${item.message}`).join('\n');
      const warnings = (result.warnings ?? []).slice(0, 5).map((item) => `Peringatan baris ${item.row}: ${item.message}`).join('\n');
      throw new Error([result.error ?? 'Impor gagal.', details, warnings].filter(Boolean).join('\n'));
    }
    const warnings = (result.warnings ?? []).slice(0, 5).map((item) => `Baris ${item.row}: ${item.message}`).join('\n');
    await refresh();
    showToast(`Impor berhasil: ${result.imported} baris baru, ${result.unchanged} tidak berubah.${warnings ? ` ${warnings}` : ''}`);
    return;
  }
  if (action === 'manualAttendance') {
    const classId = Number(fields.classId);
    const records = data!.students
      .filter((student) => Number(student.class_id) === classId)
      .map((student) => ({
        studentId: Number(student.id),
        alphaDays: Number(formData.get(`alpha-${student.id}`)),
        excusedDays: Number(formData.get(`excused-${student.id}`)),
        sickDays: Number(formData.get(`sick-${student.id}`))
      }));
    await post('/api/attendance/manual', {
      classId,
      termId: Number(fields.termId),
      effectiveDays: Number(fields.effectiveDays),
      records
    });
    await refresh();
    showToast('Rekap kehadiran berhasil disimpan.');
    return;
  }
  const endpoints: Record<string, string> = {
    class: '/api/classes',
    student: '/api/students',
    subject: '/api/subjects',
    objective: '/api/objectives',
    assessment: '/api/assessments',
    narrative: '/api/narratives',
    section: '/api/report-sections',
    weights: '/api/score-rules',
    term: '/api/terms',
    user: '/api/users',
    settings: '/api/settings'
  };
  const updateEndpoints: Record<string, string> = {
    editClass: '/api/classes',
    editStudent: '/api/students',
    editSubject: '/api/subjects',
    editObjective: '/api/objectives',
    editTerm: '/api/terms',
    editUser: '/api/users'
  };
  const endpoint =
    action && updateEndpoints[action]
      ? `${updateEndpoints[action]}/${encodeURIComponent(String(fields.id ?? ''))}`
      : action
        ? endpoints[action]
        : undefined;
  if (!endpoint) return;
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value instanceof File) continue;
    normalized[key] = value;
  }
  if (action === 'user' || action === 'editUser') {
    normalized.roles = formData.getAll('roles');
    normalized.homeroomClassIds = formData.getAll('roles').includes('homeroom_teacher')
      ? formData.getAll('homeroomClass').map(Number)
      : [];
    normalized.teachingAssignments = formData.getAll('teacherAssignment').map((value) => {
      const [classId, subjectId] = String(value).split(':').map(Number);
      return { classId, subjectId };
    });
  }
  if (action === 'settings') {
    const logoFile = formData.get('logoFile');
    if (logoFile instanceof File && logoFile.size > 0) {
      normalized.logoData = await localImageDataUrl(logoFile, 'logo');
    }
  }
  await request(endpoint, {
    method: action && updateEndpoints[action] ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(normalized)
  });
  if (action && updateEndpoints[action]) editing = null;
  if (action === 'weights' && typeof normalized.termId === 'string') activeTermId = normalized.termId;
  await refresh();
  showToast('Perubahan berhasil disimpan.');
}

async function handleReportAction(button: HTMLButtonElement): Promise<void> {
  const studentId = button.dataset.student;
  const action = button.dataset.reportAction;
  if (!studentId || !action) return;
  if (action === 'print') {
    window.open(`/report?studentId=${encodeURIComponent(studentId)}&termId=${encodeURIComponent(activeTermId)}`, '_blank', 'noopener');
    return;
  }
  if (action === 'reopen' && !window.confirm('Buka kembali rapor untuk perbaikan? Tahap tinjauan dan persetujuan akan direset, tetapi seluruh isi rapor tetap tersimpan.')) return;
  await post(`/api/reports/${encodeURIComponent(studentId)}/${action}`, { termId: Number(activeTermId) });
  await refresh();
  showToast('Status rapor diperbarui.');
}

async function handleDelete(button: HTMLButtonElement): Promise<void> {
  const entity = button.dataset.delete;
  const id = button.dataset.id;
  const endpoints: Record<string, string> = {
    class: '/api/classes',
    student: '/api/students',
    subject: '/api/subjects',
    objective: '/api/objectives',
    term: '/api/terms',
    user: '/api/users',
    'score-rule': '/api/score-rules',
    'extracurricular-assessment': '/api/extracurricular-assessments'
  };
  const endpoint = entity ? endpoints[entity] : undefined;
  const resourcePath =
    entity === 'score-rule'
      ? button.dataset.termId && button.dataset.subjectId
        ? `${encodeURIComponent(button.dataset.termId)}/${encodeURIComponent(button.dataset.subjectId)}`
        : null
      : id
        ? encodeURIComponent(id)
        : null;
  if (!endpoint || !resourcePath || !window.confirm('Yakin mau menghapus data ini?')) return;
  await request(`${endpoint}/${resourcePath}`, {
    method: 'DELETE'
  });
  if (entity === 'extracurricular-assessment' && Number(id) === editingExtracurricularId) {
    editingExtracurricularId = null;
  }
  if (editing && editing.type === entity && editing.id === Number(id)) editing = null;
  await refresh();
  showToast('Data berhasil dihapus.');
}

function syncLinkedChoices(form: HTMLFormElement): void {
  const classSelect = form.querySelector<HTMLSelectElement>('select[name="classId"]');
  const subjectSelect = form.querySelector<HTMLSelectElement>('select[name="subjectId"]');
  const student = form.querySelector<HTMLSelectElement>('select[name="studentId"]');
  const objectiveSelect = form.querySelector<HTMLSelectElement>('select[name="objectiveId"]');
  const selectedClass = classSelect?.selectedOptions[0];
  if (!classSelect || !subjectSelect || !student || !objectiveSelect || !selectedClass || !data) return;

  const classId = Number(classSelect.value);
  const restrictToAssignments = hasRole('subject_teacher') && !hasRole('principal');
  const setOptions = (
    select: HTMLSelectElement,
    isAvailable: (option: HTMLOptionElement) => boolean
  ): void => {
    for (const option of select.options) {
      const available = isAvailable(option);
      option.hidden = !available;
      option.disabled = !available;
    }
    if (select.selectedOptions[0]?.disabled) {
      const firstAvailable = [...select.options].find((option) => !option.disabled);
      if (firstAvailable) firstAvailable.selected = true;
      else select.value = '';
    }
  };
  setOptions(subjectSelect, (option) => {
    const assigned = !restrictToAssignments ||
      data!.teacherAssignments.some((assignment) =>
        assignment.classId === classId && assignment.subjectId === Number(option.value)
      );
    return Boolean(option.value) &&
      option.dataset.grade === selectedClass.dataset.grade &&
      option.dataset.phase === selectedClass.dataset.phase &&
      assigned;
  });

  const subjectId = Number(subjectSelect.value);
  setOptions(objectiveSelect, (option) =>
    Boolean(option.value) &&
    Number(option.dataset.subjectId) === subjectId &&
    option.dataset.grade === selectedClass.dataset.grade &&
    option.dataset.phase === selectedClass.dataset.phase
  );
  setOptions(student, (option) =>
    Boolean(option.value) && Number(option.dataset.classId) === classId
  );

  const selectedStudent = student.selectedOptions[0];
  const selectedObjective = objectiveSelect.selectedOptions[0];
  const selectedSubjectId = Number(subjectSelect.value);
  const termId = Number(form.querySelector<HTMLSelectElement>('select[name="termId"]')?.value);
  const narrative = form.querySelector<HTMLTextAreaElement>('textarea[name="narrative"]');
  if (!selectedStudent || !selectedObjective || selectedObjective.disabled) {
    if (narrative) narrative.value = '';
    return;
  }
  const savedNarrative = data.narratives.find((item) =>
    Number(item.student_id) === Number(student.value) &&
    Number(item.subject_id) === selectedSubjectId &&
    Number(item.term_id) === termId
  );
  if (narrative) narrative.value = String(savedNarrative?.content ?? '');
}

function updateAssessmentRecords(form: HTMLFormElement): void {
  const container = form.querySelector<HTMLElement>('[data-assessment-records]');
  const studentId = Number(form.querySelector<HTMLSelectElement>('select[name="studentId"]')?.value);
  const termId = Number(form.querySelector<HTMLSelectElement>('select[name="termId"]')?.value);
  const objectiveSelect = form.querySelector<HTMLSelectElement>('select[name="objectiveId"]');
  const selectedObjective = objectiveSelect?.selectedOptions[0];
  const subjectId = Number(selectedObjective?.dataset.subjectId);
  const student = data?.students.find((item) => Number(item.id) === studentId);
  if (!container || !data || !student || !termId || !subjectId || !selectedObjective || selectedObjective.disabled) {
    if (container) container.innerHTML = '';
    return;
  }

  const assessments = data.assessments.filter((item) =>
    Number(item.student_id) === studentId &&
    Number(item.term_id) === termId &&
    Number(item.subject_id) === subjectId
  );
  const objectiveId = Number(
    form.querySelector<HTMLSelectElement>('select[name="objectiveId"]')?.value
  );
  const selectedObjectiveData = data.objectives.find((item) => Number(item.id) === objectiveId);
  const subject = data.subjects.find((item) => Number(item.id) === subjectId);
  const objectiveAssessment = assessments.find((item) =>
    Number(item.objective_id) === objectiveId
  );
  const noticeKey = `${studentId}:${termId}:${objectiveId}`;
  const includeAssessment = form.querySelector<HTMLInputElement>('[data-toggle-assessment]');
  const submit = form.querySelector<HTMLButtonElement>('[data-assessment-submit]');
  const editingId = Number(form.querySelector<HTMLInputElement>('input[name="assessmentId"]')?.value);
  const assessmentFields = form.querySelector<HTMLFieldSetElement>('[data-assessment-fields]');
  const isEditing = Boolean(editingId);
  const fieldValue = (name: string): HTMLInputElement | HTMLSelectElement | null => {
    const field = form.elements.namedItem(name);
    return field instanceof HTMLInputElement || field instanceof HTMLSelectElement ? field : null;
  };
  if (!isEditing) {
    if (objectiveAssessment) {
      const kind = fieldValue('kind');
      const title = fieldValue('title');
      const score = fieldValue('score');
      const maxScore = fieldValue('maxScore');
      const assessedOn = fieldValue('assessedOn');
      if (kind) kind.value = objectiveAssessment.kind;
      if (title) title.value = objectiveAssessment.title;
      if (score) score.value = String(objectiveAssessment.score);
      if (maxScore) maxScore.value = String(objectiveAssessment.max_score);
      if (assessedOn) assessedOn.value = String(objectiveAssessment.assessed_on).slice(0, 10);
    } else {
      const kind = fieldValue('kind');
      const title = fieldValue('title');
      const score = fieldValue('score');
      const maxScore = fieldValue('maxScore');
      const assessedOn = fieldValue('assessedOn');
      if (kind) kind.value = 'summative';
      if (title) title.value = '';
      if (score) score.value = '';
      if (maxScore) maxScore.value = '100';
      if (assessedOn) assessedOn.value = new Date().toISOString().slice(0, 10);
    }
    if (assessmentFields) {
      assessmentFields.disabled = Boolean(objectiveAssessment || !includeAssessment?.checked);
    }
  }
  const duplicateEntry = Boolean(
    objectiveAssessment &&
    Number(objectiveAssessment.student_id) === studentId &&
    Number(objectiveAssessment.term_id) === termId &&
    Number(objectiveAssessment.objective_id) === objectiveId &&
    includeAssessment?.checked &&
    !editingId
  );
  const duplicateNotice = duplicateEntry && dismissedAssessmentNoticeKey !== noticeKey
    ? `<div class="callout warning"><strong>${esc(student.name)}</strong> sudah memiliki nilai untuk mapel <strong>${esc(subject?.name)}</strong>, TP <strong>${esc(selectedObjectiveData?.code || 'TP')}</strong>: ${esc(selectedObjectiveData?.description)} (${esc(objectiveAssessment?.score)} / ${esc(objectiveAssessment?.max_score)}). Gunakan tombol <strong>Update</strong> pada baris TP ini untuk mengoreksinya.</div>`
    : '';
  const applicableObjectives = data.objectives.filter((item) =>
    Number(item.subject_id) === subjectId &&
    Number(item.grade) === Number(student.grade) &&
    String(item.phase) === String(student.phase) &&
    (!hasRole('subject_teacher') ||
      hasRole('principal') ||
      data!.teacherAssignments.some((assignment) =>
        assignment.classId === Number(student.class_id) &&
        assignment.subjectId === subjectId
      ))
  );
  const narrative = data.narratives.find((item) =>
    Number(item.student_id) === studentId &&
    Number(item.term_id) === termId &&
    Number(item.subject_id) === subjectId
  );

  container.innerHTML = `
    <hr class="divider" />
    <h4 class="section-title">Rekap nilai TP — ${esc(student.name)} · ${esc(subject?.name)}</h4>
    ${duplicateNotice}
    ${!narrative ? '<div class="callout warning">Belum ada narasi capaian untuk siswa, mapel, dan periode ini.</div>' : ''}
    ${applicableObjectives.length ? `<div class="table-wrap"><table><thead><tr><th>Siswa</th><th>Tujuan pembelajaran</th><th>Nilai asesmen</th><th>Narasi capaian mapel</th></tr></thead><tbody>
      ${applicableObjectives.map((objective, index) => {
        const saved = assessments.find((item) => Number(item.objective_id) === Number(objective.id));
        return `<tr>
          ${index === 0 ? `<td rowspan="${applicableObjectives.length}">${esc(student.name)}</td>` : ''}
          <td><strong>${esc(objective.code || 'TP')}</strong><div class="hint">${esc(objective.description)}</div></td>
          <td>${saved
            ? `<strong>${esc(saved.score)} / ${esc(saved.max_score)}</strong><div class="hint">${saved.kind === 'formative' ? 'Formatif' : 'Sumatif'} · ${esc(saved.title)}</div><button class="button secondary small" type="button" data-edit-assessment="${esc(saved.id)}">Update</button>`
            : '<span class="badge warn">Belum diinput</span>'}</td>
          ${index === 0 ? `<td rowspan="${applicableObjectives.length}">${narrative ? `<span class="badge ${narrative.reviewed_at ? 'good' : 'warn'}">${narrative.reviewed_at ? 'Ditinjau' : 'Belum ditinjau'}</span><p>${esc(narrative.content)}</p>` : '<span class="hint">Belum diisi</span>'}</td>` : ''}
        </tr>`;
      }).join('')}
    </tbody></table></div>` : empty('Belum ada TP untuk mata pelajaran dan kelas siswa ini.')}`;
  if (submit) {
    submit.disabled = duplicateEntry ||
      !studentId ||
      !termId ||
      !objectiveId ||
      Boolean(form.querySelector<HTMLSelectElement>('select[name="objectiveId"]')?.selectedOptions[0]?.disabled);
  }
}

function leaveAssessmentEdit(form: HTMLFormElement): void {
  editingAssessmentId = null;
  const assessmentId = form.querySelector<HTMLInputElement>('input[name="assessmentId"]');
  const submit = form.querySelector<HTMLButtonElement>('[data-assessment-submit]');
  const cancel = form.querySelector<HTMLButtonElement>('[data-cancel-assessment-edit]');
  const status = form.querySelector<HTMLElement>('[data-assessment-editing-status]');
  if (assessmentId) assessmentId.value = '';
  if (submit) {
    submit.textContent = form.querySelector<HTMLInputElement>('[data-toggle-assessment]')?.checked
      ? 'Simpan asesmen & narasi'
      : 'Simpan narasi saja';
  }
  if (cancel) cancel.hidden = true;
  if (status) status.hidden = true;
}

function startAssessmentEdit(assessmentId: number): void {
  const assessment = data?.assessments.find((item) => Number(item.id) === assessmentId);
  const form = appRoot.querySelector<HTMLFormElement>('form[data-action="assessment"]');
  if (!assessment || !form) return;

  const student = form.querySelector<HTMLSelectElement>('select[name="studentId"]');
  const classSelect = form.querySelector<HTMLSelectElement>('select[name="classId"]');
  const subject = form.querySelector<HTMLSelectElement>('select[name="subjectId"]');
  const term = form.querySelector<HTMLSelectElement>('select[name="termId"]');
  const objective = form.querySelector<HTMLSelectElement>('select[name="objectiveId"]');
  if (!student || !classSelect || !subject || !term || !objective) return;
  const assessmentStudent = data?.students.find((item) =>
    Number(item.id) === assessment.student_id
  );
  if (!assessmentStudent) return;
  classSelect.value = String(assessmentStudent.class_id);
  syncLinkedChoices(form);
  subject.value = String(assessment.subject_id);
  syncLinkedChoices(form);
  student.value = String(assessment.student_id);
  term.value = String(assessment.term_id);
  syncLinkedChoices(form);
  objective.value = String(assessment.objective_id);
  syncLinkedChoices(form);

  const setValue = (name: string, value: string): void => {
    const field = form.elements.namedItem(name);
    if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = value;
  };
  setValue('assessmentId', String(assessment.id));
  setValue('kind', assessment.kind);
  setValue('title', assessment.title);
  setValue('score', String(assessment.score));
  setValue('maxScore', String(assessment.max_score));
  setValue('assessedOn', String(assessment.assessed_on).slice(0, 10));

  const includeAssessment = form.querySelector<HTMLInputElement>('[data-toggle-assessment]');
  const assessmentFields = form.querySelector<HTMLFieldSetElement>('[data-assessment-fields]');
  if (includeAssessment) includeAssessment.checked = true;
  if (assessmentFields) assessmentFields.disabled = false;
  editingAssessmentId = assessment.id;
  const submit = form.querySelector<HTMLButtonElement>('[data-assessment-submit]');
  const cancel = form.querySelector<HTMLButtonElement>('[data-cancel-assessment-edit]');
  const status = form.querySelector<HTMLElement>('[data-assessment-editing-status]');
  if (submit) submit.textContent = 'Perbarui asesmen & narasi';
  if (cancel) cancel.hidden = false;
  if (status) {
    status.textContent = `Mode update: ${assessment.title} · ${assessment.score} / ${assessment.max_score}.`;
    status.hidden = false;
  }
  updateAssessmentRecords(form);
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

appRoot.addEventListener('click', async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const assessmentEditButton = target.closest<HTMLButtonElement>('[data-edit-assessment]');
  if (assessmentEditButton) {
    startAssessmentEdit(Number(assessmentEditButton.dataset.editAssessment));
    return;
  }
  if (target.closest('[data-cancel-assessment-edit]')) {
    const form = target.closest<HTMLFormElement>('form[data-action="assessment"]');
    if (form) {
      form.reset();
      leaveAssessmentEdit(form);
      const includeAssessment = form.querySelector<HTMLInputElement>('[data-toggle-assessment]');
      const assessmentFields = form.querySelector<HTMLFieldSetElement>('[data-assessment-fields]');
      if (assessmentFields) assessmentFields.disabled = !includeAssessment?.checked;
      syncLinkedChoices(form);
      updateAssessmentRecords(form);
    }
    return;
  }
  if (target.closest('[data-toggle-bulk-note]')) {
    bulkNotesOpen = !bulkNotesOpen;
    renderApp();
    return;
  }
  const editNoteButton = target.closest<HTMLButtonElement>('[data-edit-note]');
  if (editNoteButton?.dataset.editNote) {
    editingHomeroomNoteId = Number(editNoteButton.dataset.editNote);
    renderApp();
    return;
  }
  if (target.closest('[data-cancel-note]')) {
    editingHomeroomNoteId = null;
    renderApp();
    return;
  }
  const editExtracurricularButton = target.closest<HTMLButtonElement>('[data-edit-extracurricular]');
  if (editExtracurricularButton?.dataset.editExtracurricular) {
    editingExtracurricularId = Number(editExtracurricularButton.dataset.editExtracurricular);
    renderApp();
    return;
  }
  if (target.closest('[data-cancel-extracurricular]')) {
    editingExtracurricularId = null;
    renderApp();
    return;
  }
  const allPresentButton = target.closest<HTMLButtonElement>('[data-all-present]');
  if (allPresentButton) {
    const form = allPresentButton.closest<HTMLFormElement>('form[data-action="manualAttendance"]');
    form?.querySelectorAll<HTMLInputElement>('input[name^="alpha-"], input[name^="excused-"], input[name^="sick-"]')
      .forEach((input) => { input.value = '0'; });
    return;
  }
  const biodataButton = target.closest<HTMLButtonElement>('[data-edit-biodata]');
  if (biodataButton?.dataset.editBiodata) {
    try {
      const result = await request<{ student: StudentBiodata }>(
        `/api/students/${encodeURIComponent(biodataButton.dataset.editBiodata)}/biodata`
      );
      studentBiodata = result.student;
      screen = 'student-biodata';
      renderApp();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Biodata tidak dapat dibuka.', true);
    }
    return;
  }
  const printStudentButton = target.closest<HTMLButtonElement>('[data-print-student]');
  if (printStudentButton?.dataset.printStudent && printStudentButton.dataset.document) {
    window.open(
      `/report.html?studentId=${encodeURIComponent(printStudentButton.dataset.printStudent)}&type=${encodeURIComponent(printStudentButton.dataset.document)}`,
      '_blank',
      'noopener'
    );
    return;
  }
  const deleteButton = target.closest<HTMLButtonElement>('[data-delete]');
  if (deleteButton) {
    try {
      await handleDelete(deleteButton);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Data gagal dihapus.', true);
    }
    return;
  }
  if (target.closest('[data-edit-cancel]')) {
    editing = null;
    renderApp();
    return;
  }
  const editButton = target.closest<HTMLButtonElement>('[data-edit]');
  if (editButton?.dataset.edit && editButton.dataset.id) {
    editing = { type: editButton.dataset.edit, id: Number(editButton.dataset.id) };
    renderApp();
    return;
  }
  const screenButton = target.closest<HTMLElement>('[data-screen]');
  if (screenButton?.dataset.screen) {
    screen = screenButton.dataset.screen;
    await refresh();
    return;
  }
  const reportButton = target.closest<HTMLButtonElement>('[data-report-action]');
  if (reportButton) {
    try {
      await handleReportAction(reportButton);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Aksi gagal.', true);
    }
    return;
  }
  const narrativeButton = target.closest<HTMLButtonElement>('[data-review-narrative]');
  if (narrativeButton) {
    try {
      await post(
        `/api/narratives/${encodeURIComponent(narrativeButton.dataset.student ?? '')}/${encodeURIComponent(narrativeButton.dataset.subject ?? '')}/${encodeURIComponent(narrativeButton.dataset.term ?? '')}/review`,
        {}
      );
      await refresh();
      showToast('Narasi ditandai telah ditinjau.');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Tinjauan narasi gagal.', true);
    }
    return;
  }
  if (target.closest('[data-action="logout"]')) {
    try {
      await request('/api/auth/logout', { method: 'POST' });
      data = null;
      editing = null;
      renderAuth(false);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Keluar gagal.', true);
    }
  }
});

appRoot.addEventListener('change', async (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.matches('[data-toggle-assessment]')) {
    const form = target.closest<HTMLFormElement>('form[data-action="assessment"]');
    const fields = form?.querySelector<HTMLFieldSetElement>('[data-assessment-fields]');
    if (fields) fields.disabled = !target.checked;
    const submit = form?.querySelector<HTMLButtonElement>('[data-assessment-submit]');
    const isEditing = Boolean(form?.querySelector<HTMLInputElement>('input[name="assessmentId"]')?.value);
    if (submit) {
      submit.textContent = target.checked
        ? isEditing ? 'Perbarui asesmen & narasi' : 'Simpan asesmen & narasi'
        : isEditing ? 'Perbarui narasi saja' : 'Simpan narasi saja';
    }
    if (form) updateAssessmentRecords(form);
    return;
  }
  if (target instanceof HTMLSelectElement && target.id === 'homeroom-class-select') {
    homeroomClassId = target.value;
    editingHomeroomNoteId = null;
    editingExtracurricularId = null;
    await refresh();
    return;
  }
  if (target instanceof HTMLSelectElement && target.closest('form[data-action="manualAttendance"]')) {
    if (target.name === 'termId') activeTermId = target.value;
    if (target.name === 'classId') attendanceClassId = target.value;
    renderApp();
    return;
  }
  if (target instanceof HTMLSelectElement && target.id === 'term-select') {
    activeTermId = target.value;
    editingHomeroomNoteId = null;
    editingExtracurricularId = null;
    try {
      await refresh();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Periode gagal dimuat.', true);
    }
    return;
  }
  if (target instanceof HTMLSelectElement && target.closest('form[data-action="section"]')) {
    const form = target.closest<HTMLFormElement>('form[data-action="section"]')!;
    const studentId = Number(new FormData(form).get('studentId'));
    const sectionKey = String(new FormData(form).get('sectionKey') ?? '');
    const content = form.querySelector<HTMLTextAreaElement>('textarea[name="content"]');
    const report = reportRows.find((row) => row.student.id === studentId);
    if (content) content.value = report?.sections[sectionKey] ?? '';
    return;
  }
  if (target instanceof HTMLSelectElement &&
      ['classId', 'subjectId', 'studentId', 'termId', 'objectiveId'].includes(target.name)) {
    const form = target.closest<HTMLFormElement>('form[data-action="assessment"]');
    if (form) {
      const wasEditing = Boolean(
        form.querySelector<HTMLInputElement>('input[name="assessmentId"]')?.value
      );
      leaveAssessmentEdit(form);
      const currentKey = `${form.querySelector<HTMLSelectElement>('select[name="studentId"]')?.value}:${form.querySelector<HTMLSelectElement>('select[name="termId"]')?.value}:${form.querySelector<HTMLSelectElement>('select[name="objectiveId"]')?.value}`;
      if (dismissedAssessmentNoticeKey && dismissedAssessmentNoticeKey !== currentKey) {
        dismissedAssessmentNoticeKey = null;
      }
      if (wasEditing) {
        const title = form.querySelector<HTMLInputElement>('input[name="title"]');
        const score = form.querySelector<HTMLInputElement>('input[name="score"]');
        const maxScore = form.querySelector<HTMLInputElement>('input[name="maxScore"]');
        const assessedOn = form.querySelector<HTMLInputElement>('input[name="assessedOn"]');
        const kind = form.querySelector<HTMLSelectElement>('select[name="kind"]');
        if (title) title.value = '';
        if (score) score.value = '';
        if (maxScore) maxScore.value = '100';
        if (assessedOn) assessedOn.value = new Date().toISOString().slice(0, 10);
        if (kind) kind.value = 'summative';
      }
      syncLinkedChoices(form);
      updateAssessmentRecords(form);
      return;
    }
  }
  if (target instanceof HTMLSelectElement && target.closest('form[data-action="weights"]')) {
    const form = target.closest<HTMLFormElement>('form[data-action="weights"]')!;
    const termId = Number(form.querySelector<HTMLSelectElement>('select[name="termId"]')?.value);
    const subjectId = Number(form.querySelector<HTMLSelectElement>('select[name="subjectId"]')?.value);
    const rule = data?.rules.find((item) => Number(item.term_id) === termId && Number(item.subject_id) === subjectId);
    const formative = form.querySelector<HTMLInputElement>('input[name="formativeWeight"]');
    const summative = form.querySelector<HTMLInputElement>('input[name="summativeWeight"]');
    const deleteButton = form.querySelector<HTMLButtonElement>('[data-delete="score-rule"]');
    if (formative) formative.value = rule ? String(rule.formative_weight) : '';
    if (summative) summative.value = rule ? String(rule.summative_weight) : '';
    if (deleteButton) {
      deleteButton.hidden = !rule;
      deleteButton.dataset.termId = String(termId);
      deleteButton.dataset.subjectId = String(subjectId);
    }
  }
});

appRoot.addEventListener('input', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.id !== 'homeroom-note-search') return;
  const query = target.value.trim().toLocaleLowerCase('id-ID');
  appRoot.querySelectorAll<HTMLTableRowElement>('[data-note-row]').forEach((row) => {
    row.hidden = !String(row.dataset.search ?? '').includes(query);
  });
});

appRoot.addEventListener('submit', async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLFormElement)) return;
  event.preventDefault();
  const button = target.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    await handleSubmit(target);
  } catch (error) {
    showToast(error instanceof Error ? error.message : 'Data gagal disimpan.', true);
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
});

void boot();
