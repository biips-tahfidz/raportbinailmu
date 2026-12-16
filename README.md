# Rapor Bina Ilmu

Aplikasi asesmen, rekap kehadiran, dan rapor Kurikulum Merdeka SD (kelas 1–6, fase A/B/C) dengan Supabase Postgres sebagai penyimpanan. Aplikasi tidak mencakup keasramaan.

## Setup Supabase

Project Supabase yang disiapkan untuk aplikasi ini: `raport-bina-ilmu` (`hzzllcecsddqhlvieulu`), region Singapore.

1. Migrasi awal `db/migrations/001_initial_schema.sql` telah dikonfirmasi berhasil diterapkan pada project ini. Migrasi tersebut membuat tabel/indeks dan row pengaturan sekolah kosong, mengaktifkan RLS tanpa policy untuk tabel aplikasi, serta mencabut akses schema/tabel dari role Data API (`anon`, `authenticated`, `service_role`, dan `PUBLIC`). Tidak ada data siswa contoh atau data dari workbook yang dimasukkan. Untuk project Supabase lain, jalankan migrasi melalui **SQL Editor**. Aplikasi memakai koneksi PostgreSQL server-side, bukan Supabase Data API.
2. Bila database sudah menjalankan migrasi awal, terapkan migrasi `002_user_roles_and_teaching_assignments.sql`, `003_manual_attendance_and_homeroom_classes.sql`, `004_printable_report_student_biodata.sql`, `005_homeroom_workflow_and_extracurricular_grades.sql`, lalu `006_report_categories_kktp.sql` secara berurutan melalui **SQL Editor** sebelum deploy versi terbaru. Migrasi 005 menambahkan rekap kerja wali kelas, penanda pengubah catatan, dan predikat nilai ekstrakurikuler; migrasi 006 menambahkan KKTP serta kategori mata pelajaran untuk cetak rapor.
3. Dari panel **Connect**, salin URI **Transaction pooler** untuk lingkungan serverless atau **Session pooler** untuk proses lokal. Letakkan URI tersebut sebagai `DATABASE_URL` di file `.env` lokal (salin `.env.example` sebagai template). Di Vercel, `DATABASE_URL` yang dikonfigurasi eksplisit diutamakan; `POSTGRES_URL` dari integrasi database native menjadi fallback. Untuk URL host `*.pooler.supabase.com`, aplikasi otomatis menambahkan `workaround=supabase-pooler.vercel` hanya saat berjalan di Vercel. Gunakan kata sandi database Supabase; URL dan kata sandi hanya disimpan di environment server, jangan di source code, browser, atau chat. Driver tetap memaksa TLS dengan verifikasi sertifikat dan mengabaikan parameter URL yang mencoba menurunkan pengaturan TLS.
4. Jalankan aplikasi lokal seperti berikut.

```powershell
npm install
npm run dev
```

Buka `http://127.0.0.1:3000`. Pada lingkungan lokal, akun kepala sekolah pertama dibuat melalui setup awal dengan kata sandi minimal 12 karakter.

## Konfigurasi environment

| Variable | Wajib | Keterangan |
| --- | --- | --- |
| `DATABASE_URL` | Ya, kecuali `POSTGRES_URL` tersedia | URI PostgreSQL Supabase. Diutamakan jika tersedia; gunakan transaction pooler untuk serverless. |
| `POSTGRES_URL` | Tidak | URI PostgreSQL dari integrasi Vercel; dipakai sebagai fallback jika `DATABASE_URL` tidak tersedia. Rahasia server-side. |
| `SUPABASE_SSL_CA` | Tidak | CA certificate PEM dari Supabase Database Settings > SSL Configuration. Simpan sebagai environment variable rahasia untuk menetapkan CA tepercaya koneksi Postgres; verifikasi sertifikat tetap diwajibkan. Mendukung newline literal maupun `\n`/`\r\n` yang di-escaped. |
| `INITIAL_SETUP_TOKEN` | Production | Token acak minimal 32 karakter; diperlukan hanya untuk membuat akun kepala sekolah pertama. Hapus dari environment setelah akun dibuat. |
| `DB_POOL_MAX` | Tidak | Maksimal koneksi per instance, default 3, rentang 1–10. |
| `PORT` | Tidak | Port lokal, default 3000. |

Di Vercel, simpan `DATABASE_URL` sebagai encrypted/sensitive environment variable untuk memilih URI database secara eksplisit; nilai ini diutamakan. Hubungkan integrasi database agar `POSTGRES_URL` tetap tersedia sebagai fallback. Pastikan akses **System Environment Variables** aktif agar `VERCEL=1` tersedia saat runtime. Supabase menempatkan parameter workaround pada panduan [Vercel Edge Functions](https://supabase.com/docs/guides/database/connecting-to-postgres/serverless-drivers); aplikasi ini berjalan sebagai Express di Node.js, sehingga parameter itu tidak menggantikan trust CA untuk verifikasi TLS Node. Bila TLS gagal karena CA, unduh CA certificate Supabase dari **Database Settings > SSL Configuration** dan tambahkan sebagai `SUPABASE_SSL_CA` pada scope deployment yang diuji; jangan menaruh sertifikat pada source code. Runtime log hanya menampilkan nama variable sumber, boolean status Vercel/kecocokan host pooler/workaround/ketersediaan CA—bukan URL, host, atau isi sertifikat. `INITIAL_SETUP_TOKEN` hanya diperlukan pada environment production yang belum memiliki akun. Jangan set `SUPABASE_SERVICE_ROLE_KEY` atau publishable key untuk aplikasi ini; tidak digunakan. Aplikasi tidak pernah mengirim URL database ke browser.

## Vercel

Aplikasi memakai entry point Express `src/server.ts`, yang mengekspor app sebagai default; server lokal hanya dijalankan di luar Vercel. Vercel mendeteksi Express dari entry point ini tanpa `vercel.json`. Folder `public/` dilayani sebagai aset statis oleh Vercel; middleware `express.static()` hanya diperlukan untuk development lokal.

Untuk project Vercel yang terhubung ke repository ini, gunakan Root Directory repository, Framework Preset **Express**, Install Command `npm install`, Build Command `npm run build`, dan biarkan Output Directory kosong/tidak di-override. Pilih Node.js 22.x. Build command hanya menjalankan pemeriksaan TypeScript dan menghasilkan output lokal; Vercel menjalankan `src/server.ts` sebagai Express Function.

Untuk deployment, gunakan `DATABASE_URL` yang eksplisit (atau `POSTGRES_URL` dari integrasi Vercel sebagai fallback) dan pastikan variabel tersedia pada scope Preview/Production yang sesuai. Setelah deployment, verifikasi `/api/auth/status` mengembalikan respons sukses; jika masih gagal, periksa runtime logs untuk diagnostik aman berupa nama error dan kode SQLSTATE/network saja. Jangan masukkan secret ke repository atau browser.

## Alur kerja MVP

- Kepala sekolah menyiapkan dan dapat mengedit rombel, siswa, mata pelajaran per kelas/fase, TP, periode akademik, pengguna, profil sekolah, serta bobot formatif/sumatif tiap mapel dan periode. Satu akun dapat memegang beberapa peran; penugasan guru mata pelajaran dipilih per kelas dan hanya menawarkan mapel yang sesuai kelas/fase, sedangkan rombel wali kelas dipilih melalui daftar kelas. Logo sekolah dapat diunggah sebagai PNG, JPEG, atau WebP hingga 1 MB tanpa URL eksternal. Profil sekolah mencakup NPSN dan alamat terstruktur untuk halaman identitas pada cover.
- Wali kelas atau kepala sekolah mengisi biodata murid pada halaman terpisah dari daftar siswa, termasuk NISN, tempat/tanggal lahir, jenis kelamin, agama, pendidikan sebelumnya, alamat murid/orang tua/wali, pekerjaan orang tua/wali, dan pas foto. Dari daftar siswa, dokumen cover dua halaman dan identitas murid dapat dibuka dan dicetak tersendiri; keduanya tidak mensyaratkan rapor sudah difinalkan.
- Guru mata pelajaran mencatat asesmen dan narasi capaian dari satu form dengan pilihan siswa/periode/TP yang sama. Nilai asesmen dapat dilewati untuk menyimpan narasi saja; menyimpan narasi ulang menghapus tanda tinjauan sampai diperiksa kembali.
- Wali kelas memiliki menu khusus untuk rekap catatan per siswa, termasuk pengisian sekaligus hanya bagi siswa yang belum memiliki catatan. Wali kelas juga dapat memberi predikat ekstrakurikuler **Sangat Baik**, **Baik**, **Cukup**, atau **Kurang** beserta keterangan; predikat dicetak pada rapor. Form biasa pada halaman rapor tetap dapat dipakai untuk rincian kegiatan ekstrakurikuler, kokurikuler, dan perkembangan profil.
- Dashboard wali kelas menunjukkan progres asesmen dan narasi pada mapel di rombel yang ditugaskan. Dashboard kepala sekolah merangkum progres seluruh mapel serta kelengkapan catatan wali kelas per rombel.
- Wali kelas mengimpor ekspor kehadiran atau mengisi rekap manual per rombel/periode: jumlah hari efektif dan jumlah Alpha, Izin, serta Sakit untuk setiap siswa. Hadir dihitung otomatis sebagai sisa hari efektif; tombol **Semua hadir** mengisi nol untuk seluruh ketidakhadiran. Rekap manual menggantikan hitungan impor harian bagi siswa-periode tersebut dan tidak dapat diubah setelah rapor mulai ditinjau.
- Kepala sekolah menyetujui dan memfinalkan rapor. Rapor final dapat dicetak/disimpan ke PDF; halaman tanda tangan kepala sekolah sengaja dikosongkan untuk diisi manual.

Perhitungan nilai menormalkan setiap nilai asesmen ke skala 0–100, merata-ratakan nilai formatif dan sumatif secara terpisah, lalu menerapkan bobot yang tersimpan untuk mapel/periode tersebut. Jumlah bobot wajib 100%. Tidak ada bobot default; kategori dengan bobot positif harus memiliki nilai sebelum rapor siap. Nilai dan narasi yang belum lengkap tidak dapat difinalkan. Setelah wali kelas mulai meninjau, data rapor dan bobot dikunci agar hasil final tidak berubah di belakang; buat periode baru bila ada koreksi yang memerlukan alur persetujuan ulang.

Kehadiran impor dihitung dari tanggal yang masuk dalam rentang periode. Impor membutuhkan kolom `Tanggal`, `ID_Siswa`, `Nama`, `Kelas`, dan `Status`; status yang didukung adalah A (alfa), H (hadir), I (izin), S (sakit). Pencocokan siswa memakai `ID_Siswa`; nama/kelas hanya pemeriksaan sekunder. Status lama L/M tidak diterjemahkan. Baris bermasalah atau konflik membatalkan seluruh impor; impor ulang status identik tidak menggandakan presensi. Rekap manual per siswa/periode menjadi sumber kehadiran laporan jika sudah disimpan; jika belum, laporan tetap memakai data impor harian.

Kepala sekolah dapat memilih **Edit** atau **Hapus** di daftar kelas/siswa, mata pelajaran/TP, periode, akun, dan bobot nilai pada layar masing-masing. Penghapusan meminta konfirmasi “Yakin mau menghapus data ini?” dan ditolak bila data memiliki relasi, seperti siswa di rombel, asesmen pada TP, rapor/kehadiran pada siswa atau periode, atau catatan audit/sesi pada akun. Data terkait tidak ikut dihapus. Bobot nilai ditolak untuk dihapus setelah ada rapor yang mulai ditinjau; identitas sekolah tidak memiliki aksi hapus karena merupakan satu baris pengaturan tetap. Kata sandi pengguna hanya diganti bila kata sandi baru diisi; penggantian mencabut sesi lain milik akun tersebut. Perubahan tingkat kelas, pemindahan siswa/TP, atau perubahan periode/tingkat mapel ditolak bila catatan terkait sudah digunakan, agar riwayat rapor dan kehadiran tidak berubah diam-diam.

## Pengembangan dan pengujian

```powershell
npm test
npm run build
```

Tes migrasi menjalankan SQL terhadap PostgreSQL tertanam (PGlite), menguji penerapan berulang, batas akses role Data API, RLS, kolom profil sekolah/biodata, catatan wali kelas, dan nilai ekstrakurikuler. Tes itu tidak terhubung ke atau mengubah project Supabase.

Server menyimpan kata sandi dengan scrypt, menggunakan cookie sesi HTTP-only, dan membatasi aksi berdasarkan peran. Sesi kedaluwarsa setelah tujuh hari. Akun tambahan dibuat oleh kepala sekolah.
