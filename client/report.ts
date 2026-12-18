export {};

interface SchoolSettings {
  name: string | null;
  logo_url: string | null;
  city: string | null;
  npsn: string | null;
  address: string | null;
  postal_code: string | null;
  village: string | null;
  district: string | null;
  regency: string | null;
  province: string | null;
  website: string | null;
  email: string | null;
  principal_name: string | null;
  kktp: number | null;
}

interface StudentProfile {
  id: number;
  student_code: string;
  name: string;
  class_name: string;
  grade: number;
  phase: string;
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

interface ReportResponse {
  student: StudentProfile;
  term: { academic_year: string; semester: number };
  subjects: {
    name: string;
    category: 'general' | 'local_content' | 'school_specific';
    score: number | null;
    narrative: string | null;
  }[];
  sections: Record<string, string>;
  extracurricularAssessments: {
    activity: string;
    predicate: 'sangat_baik' | 'baik' | 'cukup' | 'kurang';
    description: string;
  }[];
  attendance: Record<string, number>;
  settings: SchoolSettings;
  homeroomTeacher: string;
  state: string;
}

interface PrintStudentResponse {
  student: StudentProfile;
  settings: SchoolSettings;
  homeroomTeacher: string;
}

const root = document.querySelector<HTMLElement>('#report')!;
const toast = document.querySelector<HTMLElement>('#toast')!;
const printButton = document.querySelector<HTMLButtonElement>('#print-button')!;
const wordButton = document.querySelector<HTMLButtonElement>('#word-button')!;
const excelButton = document.querySelector<HTMLButtonElement>('#excel-button')!;
document.title = '';
const esc = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return entities[character]!;
  });
const display = (value: unknown): string => {
  const text = String(value ?? '').trim();
  return text ? esc(text) : '—';
};
const today = (): string =>
  new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
const cityName = (city: unknown): string => {
  const value = String(city ?? '').trim();
  return value ? esc(value.split(',')[0]?.trim() || value) : '—';
};
const schoolAddress = (settings: SchoolSettings): string =>
  [settings.address, settings.village, settings.district, settings.regency, settings.province]
    .filter((part) => part?.trim())
    .join(', ');

async function load(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const studentId = params.get('studentId');
  const termId = params.get('termId');
  const type = params.get('type') ?? 'report';
  if (!studentId) throw new Error('Tautan cetak tidak lengkap.');

  if (type === 'cover' || type === 'biodata') {
    const response = await fetch(`/api/print/student/${encodeURIComponent(studentId)}`);
    const result = (await response.json()) as PrintStudentResponse & { error?: string };
    if (!response.ok) throw new Error(result.error ?? 'Data murid tidak dapat dibuka.');
    root.innerHTML = type === 'cover' ? renderCover(result) : renderBiodata(result);
    printButton.disabled = false;
    wordButton.disabled = false;
    return;
  }
  if (!termId) throw new Error('Tautan rapor tidak lengkap.');
  const response = await fetch(`/api/report/${encodeURIComponent(studentId)}?termId=${encodeURIComponent(termId)}`);
  const result = (await response.json()) as ReportResponse & { error?: string };
  if (!response.ok) throw new Error(result.error ?? 'Rapor tidak dapat dibuka.');
  if (result.state !== 'finalized') throw new Error('Rapor belum difinalisasi.');
  root.innerHTML = renderReport(result);
  printButton.disabled = false;
  wordButton.disabled = false;
  excelButton.hidden = false;
  excelButton.disabled = false;
}

function downloadFile(filename: string, content: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadName(extension: string): string {
  const name = root.querySelector('.cover-student strong, .biodata-list li:first-child strong, .report-identity span')?.textContent?.trim() || 'rapor';
  const safeName = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '');
  return `${safeName || 'rapor'}.${extension}`;
}

async function downloadWordDocument(): Promise<void> {
  wordButton.disabled = true;
  try {
    const response = await fetch('/styles.css');
    if (!response.ok) throw new Error('Gaya cetak tidak dapat dimuat.');
    const styles = await response.text();
    const markup = `<!doctype html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" lang="id"><head><meta charset="utf-8"><title></title><style>${styles}
      @page { size: 21cm 29.7cm; margin: 0; }
      body { margin: 0; }
      .report-page { background: #fff; }
      .report-sheet { width: 21cm; max-width: none; margin: 0; padding: 0; box-shadow: none; }
      .print-page { page-break-after: always; break-after: page; }
      .print-page:last-of-type { page-break-after: auto; break-after: auto; }
      .cover-front, .school-cover, .biodata-page { min-height: 27.7cm; }
      .report-print { padding: 1.5cm 1.2cm; }
      .report-print-footer { position: fixed; right: 1.2cm; bottom: .4cm; left: 1.2cm; }
      .report-print .report-table td, .report-print .report-table th { line-height: 1.15; padding: .1cm; }
    </style></head><body class="report-page"><main class="report-sheet">${root.innerHTML}</main></body></html>`;
    downloadFile(downloadName('doc'), markup, 'application/msword;charset=utf-8');
  } catch (error) {
    toast.textContent = error instanceof Error ? error.message : 'Dokumen Word tidak dapat dibuat.';
  } finally {
    wordButton.disabled = false;
  }
}

async function downloadExcelWorkbook(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const studentId = params.get('studentId');
  const termId = params.get('termId');
  if (!studentId || !termId) return;
  excelButton.disabled = true;
  try {
    const response = await fetch(
      `/api/report/${encodeURIComponent(studentId)}/export.xlsx?termId=${encodeURIComponent(termId)}`
    );
    if (!response.ok) {
      const result = await response.json() as { error?: string };
      throw new Error(result.error ?? 'Buku kerja Excel tidak dapat dibuat.');
    }
    downloadFile(downloadName('xlsx'), await response.arrayBuffer(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  } catch (error) {
    toast.textContent = error instanceof Error ? error.message : 'Buku kerja Excel tidak dapat dibuat.';
  } finally {
    excelButton.disabled = false;
  }
}

function renderCover(result: PrintStudentResponse): string {
  const { student, settings } = result;
  const logo = settings.logo_url
    ? `<img class="cover-logo" src="${esc(settings.logo_url)}" alt="Logo sekolah" />`
    : '<div class="cover-logo-placeholder">Logo sekolah</div>';
  const schoolFields: [string, unknown][] = [
    ['Nama Sekolah', settings.name],
    ['NPSN', settings.npsn],
    ['Alamat Sekolah', settings.address],
    ['Kode Pos', settings.postal_code],
    ['Desa / Kelurahan', settings.village],
    ['Kecamatan', settings.district],
    ['Kabupaten / Kota', settings.regency],
    ['Provinsi', settings.province],
    ['Website', settings.website],
    ['E-mail', settings.email]
  ];
  return `
    <article class="print-page cover-front">
      <header class="cover-heading">
        <h1>RAPOR PESERTA DIDIK</h1>
        <h2>SEKOLAH DASAR</h2>
        <h2>( SD )</h2>
      </header>
      ${logo}
      <div class="cover-student">
        <div>Nama Peserta Didik</div><strong>${display(student.name)}</strong>
        <div>NISN / NIS</div><strong>${display(student.nisn)} / ${display(student.student_code)}</strong>
      </div>
      <footer class="cover-ministry"><strong>KEMENTERIAN PENDIDIKAN DASAR DAN MENENGAH</strong><strong>REPUBLIK INDONESIA</strong></footer>
    </article>
    <article class="print-page school-cover">
      <header class="school-cover-heading"><h1>IDENTITAS SATUAN PENDIDIKAN</h1><h2>RAPOR PESERTA DIDIK</h2></header>
      ${settings.logo_url ? `<img class="school-watermark" src="${esc(settings.logo_url)}" alt="" />` : ''}
      <dl class="school-details">${schoolFields.map(([label, value]) => `<div><dt>${label}</dt><dd>${display(value)}</dd></div>`).join('')}</dl>
    </article>`;
}

function renderBiodata(result: PrintStudentResponse): string {
  const { student, settings } = result;
  const addressFields: [string, unknown][] = [
    ['Jalan', student.parent_street],
    ['Kelurahan/Desa', student.parent_village],
    ['Kecamatan', student.parent_district],
    ['Kabupaten/Kota', student.parent_city],
    ['Provinsi', student.parent_province]
  ];
  return `
    <article class="print-page biodata-page">
      <h1>IDENTITAS PESERTA DIDIK</h1>
      <h2>${esc(settings.name?.toLocaleUpperCase('id-ID') || 'NAMA SEKOLAH')}</h2>
      <ol class="biodata-list">
        <li><span>Nama Peserta Didik</span><strong>${display(student.name)}</strong></li>
        <li><span>NIS / NISN</span><strong>${display(student.student_code)} / ${display(student.nisn)}</strong></li>
        <li><span>Tempat / Tanggal Lahir</span><strong>${display(student.birth_place)} / ${student.birth_date ? esc(new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${student.birth_date}T00:00:00Z`))) : '—'}</strong></li>
        <li><span>Jenis Kelamin</span><strong>${display(student.gender)}</strong></li>
        <li><span>Agama</span><strong>${display(student.religion)}</strong></li>
        <li><span>Pendidikan Sebelumnya</span><strong>${display(student.previous_education)}</strong></li>
        <li><span>Alamat Peserta Didik</span><strong>${display(student.address)}</strong></li>
        <li><span>Nama Orang Tua</span><strong class="sub-lines">a. Ayah: ${display(student.father_name)}<br />b. Ibu: ${display(student.mother_name)}</strong></li>
        <li><span>Pekerjaan Orang Tua</span><strong class="sub-lines">a. Ayah: ${display(student.father_occupation)}<br />b. Ibu: ${display(student.mother_occupation)}</strong></li>
        <li><span>Alamat Orang Tua</span><strong class="sub-lines">${addressFields.map(([label, value], index) => `${String.fromCharCode(97 + index)}. ${label}: ${display(value)}`).join('<br />')}</strong></li>
        <li><span>Wali Murid</span><strong class="sub-lines">a. Nama Wali: ${display(student.guardian_name)}<br />b. Pekerjaan Wali: ${display(student.guardian_occupation)}<br />c. Alamat Wali: ${display(student.guardian_address)}</strong></li>
      </ol>
      <div class="biodata-signature">
        <div class="biodata-signature-content">
          <div class="signature-photo">${student.photo_data ? `<img src="${esc(student.photo_data)}" alt="Pas foto peserta didik" />` : '<span>Pas foto 3 × 4</span>'}</div>
          <div class="principal-signature-block">
            <span>${cityName(settings.city)}, ${today()}</span>
            <strong>Kepala Sekolah</strong>
            <span class="manual-signature-line"></span>
            <b>${display(settings.principal_name)}</b>
          </div>
        </div>
      </div>
    </article>`;
}

function renderReport(result: ReportResponse): string {
  const { student, term, settings } = result;
  const address = schoolAddress(settings);
  const normalizeSubjectName = (name: string): string =>
    name.toLocaleLowerCase('id-ID').replace(/&/g, ' dan ').replace(/[^a-z0-9]+/g, ' ').trim();
  const preferredSubjectOrder: Record<'general' | 'school_specific', string[][]> = {
    general: [
      ['pendidikan agama islam dan budi pekerti', 'pendidikan agama islam', 'pai'],
      ['pendidikan pancasila'],
      ['bahasa indonesia'],
      ['matematika'],
      ['ipas', 'ilmu pengetahuan alam dan sosial'],
      ['seni dan budaya', 'seni budaya', 'seni'],
      ['pjok', 'pendidikan jasmani olahraga dan kesehatan', 'olahraga'],
      ['bahasa inggris'],
      ['koding', 'coding']
    ],
    school_specific: [
      ['tahfidzul quran', 'tahfidz al quran', 'tahfidz'],
      ['akidah', 'aqidah'],
      ['al quran dan hadits', 'quran hadits', 'quran dan hadits'],
      ['fiqih', 'fikih'],
      ['adab islami'],
      ['bahasa arab'],
      ['siroh', 'sirah']
    ]
  };
  const orderedSubjects = (
    category: 'general' | 'local_content' | 'school_specific'
  ): ReportResponse['subjects'] => {
    const subjects = result.subjects.filter((subject) =>
      (subject.category ?? 'general') === category
    );
    if (category === 'local_content') return subjects;
    const priorities = preferredSubjectOrder[category];
    return subjects
      .map((subject, index) => {
        const normalized = normalizeSubjectName(subject.name);
        const priority = priorities.findIndex((aliases) =>
          aliases.some((alias) => normalized.includes(normalizeSubjectName(alias)))
        );
        return { subject, index, priority: priority < 0 ? priorities.length + index : priority };
      })
      .sort((left, right) => left.priority - right.priority || left.index - right.index)
      .map(({ subject }) => subject);
  };
  const section = (key: string, title: string): string => {
    const content = result.sections[key];
    if (!content) return '';
    return `<section class="report-box"><h2>${title}</h2><div class="report-section">${esc(content)}</div></section>`;
  };
  const categorySubjects = (category: ReportResponse['subjects'][number]['category']) =>
    orderedSubjects(category);
  const tableHead = `<thead><tr><th>No</th><th>Mata Pelajaran</th><th>Nilai Akhir</th><th>Capaian Kompetensi</th></tr></thead>`;
  const subjectRows = (subjects: ReportResponse['subjects']): string =>
    subjects.map((subject, index) => {
      const belowKktp = subject.score !== null && settings.kktp !== null && subject.score < settings.kktp;
      return `<tr><td>${index + 1}</td><td>${esc(subject.name)}</td><td>${subject.score === null ? '—' : `<span class="${belowKktp ? 'below-kktp' : ''}">${esc(subject.score)}</span>`}</td><td>${display(subject.narrative)}</td></tr>`;
    }).join('');
  const standardCategory = (
    category: 'general' | 'local_content',
    title: string
  ): string => {
    const subjects = categorySubjects(category);
    if (!subjects.length) return '';
    return `<h2 class="report-subtitle">${title}</h2><table class="report-table subject-category-table">${tableHead}<tbody>${subjectRows(subjects)}</tbody></table>`;
  };
  const reportIdentity = (): string => `
    <h1 class="report-document-title">RAPOR PESERTA DIDIK DAN PROFIL PESERTA DIDIK</h1>
    <div class="report-identity">
      <div>
        <div><strong>Nama Peserta Didik:</strong><span>${display(student.name)}</span></div>
        <div><strong>NISN / NIS:</strong><span>${display(student.nisn)} / ${display(student.student_code)}</span></div>
        <div><strong>Nama Sekolah:</strong><span>${display(settings.name)}</span></div>
        <div><strong>Alamat Sekolah:</strong><span>${display(address)}</span></div>
      </div>
      <div>
        <div><strong>Kelas:</strong><span>${display(student.grade)} (${display(student.class_name)})</span></div>
        <div><strong>Fase:</strong><span>${display(student.phase)}</span></div>
        <div><strong>Semester:</strong><span>${term.semester === 1 ? 'Ganjil' : 'Genap'}</span></div>
        <div><strong>Tahun Pelajaran:</strong><span>${display(term.academic_year)}</span></div>
      </div>
    </div>
    <div class="report-kktp"><strong>KKTP SATUAN PENDIDIKAN:</strong><span>${settings.kktp === null ? '—' : esc(settings.kktp)}</span></div>`;
  const schoolSpecificSubjects = categorySubjects('school_specific');
  const localSubjects = categorySubjects('local_content');
  const localContentPage = localSubjects.length
    ? `<article class="print-page report-print local-content-page">
      ${reportIdentity()}
      ${standardCategory('local_content', 'B. Muatan Lokal')}
    </article>`
    : '';
  const schoolSpecific = schoolSpecificSubjects.length
    ? `<article class="print-page report-print school-specific-page">
      <div class="report-identity school-specific-identity">
        <div>
          <div><strong>Nama Satuan Pendidikan:</strong><span>${display(settings.name)}</span></div>
          <div><strong>Alamat:</strong><span>${display(address)}</span></div>
          <div><strong>Nama Peserta Didik:</strong><span>${display(student.name)}</span></div>
          <div><strong>Nomor Induk / NISN:</strong><span>${display(student.student_code)} / ${display(student.nisn)}</span></div>
        </div>
        <div>
          <div><strong>Kelas:</strong><span>${display(student.grade)} (${display(student.class_name)})</span></div>
          <div><strong>Semester:</strong><span>${term.semester === 1 ? '1 (Ganjil)' : '2 (Genap)'}</span></div>
          <div><strong>Fase:</strong><span>${display(student.phase)}</span></div>
          <div><strong>Tahun Pelajaran:</strong><span>${display(term.academic_year)}</span></div>
        </div>
      </div>
      <h2 class="school-specific-title">C. Mata Pelajaran Kekhasan Satuan Pendidikan</h2>
      <table class="report-table subject-category-table school-specific-table">
        ${tableHead}
        <tbody>${subjectRows(schoolSpecificSubjects)}</tbody>
      </table>
    </article>`
    : '';
  const extracurricular = (result.sections.ekstrakurikuler ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const [name, ...description] = line.split('|');
      return `<tr><td>${index + 1}</td><td>${display(name)}</td><td>${display(description.join('|'))}</td></tr>`;
    });
  const predicateLabels: Record<ReportResponse['extracurricularAssessments'][number]['predicate'], string> = {
    sangat_baik: 'Sangat Baik',
    baik: 'Baik',
    cukup: 'Cukup',
    kurang: 'Kurang'
  };
  const attendanceLabels: [string, string][] = [
    ['S', 'Sakit'],
    ['I', 'Izin'],
    ['A', 'Tanpa keterangan']
  ];
  return `
    <article class="print-page report-print">
      ${reportIdentity()}
      ${standardCategory('general', 'A. Mata Pelajaran Umum')}
    </article>
    ${localContentPage}
    ${schoolSpecific}
    <article class="print-page report-print continuation-page">
      ${section('kokurikuler', 'Kokurikuler')}
      ${result.sections.profil ? section('profil', 'Perkembangan Profil') : ''}
      ${extracurricular.length ? `<table class="report-table extracurricular-table"><thead><tr><th>No</th><th>Ekstrakurikuler</th><th>Keterangan</th></tr></thead><tbody>${extracurricular.join('')}</tbody></table>` : ''}
      ${result.extracurricularAssessments.length ? `<h2 class="report-subtitle">Nilai Ekstrakurikuler</h2><table class="report-table extracurricular-table"><thead><tr><th>No</th><th>Kegiatan</th><th>Predikat</th><th>Keterangan</th></tr></thead><tbody>${result.extracurricularAssessments.map((entry, index) => `<tr><td>${index + 1}</td><td>${esc(entry.activity)}</td><td>${predicateLabels[entry.predicate]}</td><td>${display(entry.description)}</td></tr>`).join('')}</tbody></table>` : ''}
      <div class="report-lower-grid">
        <section class="report-box"><h2>Ketidakhadiran</h2><table class="attendance-table">${attendanceLabels.map(([key, label]) => `<tr><td>${label}</td><td>${result.attendance[key] ?? 0} Hari</td></tr>`).join('')}</table></section>
        <section class="report-box"><h2>Catatan Wali Kelas</h2><div class="report-section note-area">${esc(result.sections.catatan_wali_kelas || '—')}</div></section>
      </div>
      <section class="report-box parent-response"><h2>Tanggapan Orang Tua / Wali</h2><div></div></section>
      <p class="report-date">${cityName(settings.city)}, ${today()}</p>
      <div class="report-signatures">
        <div><strong>Orang Tua / Wali Murid</strong><span></span><i></i></div>
        <div><strong>Wali Kelas</strong><span></span><b>${display(result.homeroomTeacher)}</b></div>
      </div>
      <div class="principal-signature"><strong>Kepala Sekolah</strong><span></span><b>${display(settings.principal_name)}</b></div>
    </article>
    <footer class="report-print-footer">
      <span>Nama Peserta Didik: ${display(student.name)}</span>
      <span class="printed-page-number"></span>
    </footer>`;
}

printButton.addEventListener('click', () => window.print());
wordButton.addEventListener('click', () => void downloadWordDocument());
excelButton.addEventListener('click', () => void downloadExcelWorkbook());
void load().catch((error: unknown) => {
  root.innerHTML = `<div class="callout error">${esc(error instanceof Error ? error.message : 'Dokumen tidak dapat dibuka.')}</div>`;
  toast.textContent = error instanceof Error ? error.message : 'Dokumen tidak dapat dibuka.';
  toast.classList.add('show', 'error-toast');
});
