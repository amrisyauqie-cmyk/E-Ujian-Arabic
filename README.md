# Arabic CBT SMP — Neon PostgreSQL Edition

Aplikasi ujian Bahasa Arab untuk SMP kelas VII, VIII, dan IX. **Versi ini sudah memakai PostgreSQL/Neon, bukan SQLite.** UI asli (HTML/CSS/JavaScript) dipertahankan. Backend tetap Express.js dan siap diimpor ke Vercel sebagai proyek Express.

## Apa yang diubah dari ZIP asli?

- `better-sqlite3` dihapus total; akses database memakai `pg` dengan parameter SQL `$1`, `$2`, dan koneksi Neon pooled.
- 9 tabel data utama dimigrasikan sebagai skema PostgreSQL; ditambah 1 tabel `session` untuk sesi login persisten.
- `src/db.js` berisi pool database dan transaksi PostgreSQL.
- Endpoint siswa, bank soal, materi, ujian, jawaban, penilaian, hasil, dan template Excel menggunakan `async/await`.
- Upload Excel memakai memori sementara (maksimum 5 MB), tidak bergantung pada disk sementara Vercel.
- Autosave jawaban memakai `UPSERT` dalam transaksi dengan penguncian sesi sehingga tidak menimpa ujian yang sudah dikumpulkan.
- Browser mencatat perubahan yang belum terkonfirmasi di `localStorage` pada perangkat yang sama, mencoba mengirim ulang ketika terhubung, dan menunggu autosave sebelum submit manual. **Jawaban yang masih belum terkirim ketika perangkat rusak atau tenggat habis tidak dijamin tersimpan di Neon.** Gunakan perangkat pribadi/terpercaya; hapus data browser perangkat bersama.
- Pengguna admin **tidak** lagi mempunyai password bawaan yang bisa ditebak. Admin dibuat melalui inisialisasi pertama menggunakan `ADMIN_PASSWORD`.
- Halaman Pengaturan mendukung mengganti password akun sendiri.
- Node.js untuk Vercel dipasang ke versi **24.x**, agar tidak otomatis memilih Node 26 pada deploy baru.

## A. Siapkan database Neon khusus proyek ini

1. Buka https://console.neon.tech lalu buat **proyek Neon baru** bernama misalnya `arabic-cbt-smp` (jangan gunakan database proyek lain).
2. Klik **Connect**, aktifkan **Connection pooling** dan salin URL PostgreSQL yang host-nya memuat `-pooler`.
3. Jangan mengirimkan connection string atau password ke chat atau memasukkannya ke GitHub. Masukkan langsung ke `.env` lokal dan **Environment Variables** Vercel.
4. URL Neon sebaiknya mengandung `sslmode=require`.

## B. Jalankan di laptop dan buat tabel + admin

Pastikan Node.js 24 terpasang. Dari folder proyek:

```bash
npm install
cp .env.example .env
```

Di Windows PowerShell, gunakan `Copy-Item .env.example .env` sebagai pengganti `cp`.

Buka `.env` dan atur:

- `DATABASE_URL`: URL koneksi Neon dengan pooling.
- `SESSION_SECRET`: string acak **minimal 32 karakter**.
- `ADMIN_PASSWORD`: password admin unik **minimal 12 karakter**.
- `ADMIN_USERNAME`: biasanya `admin`.
- `EXAM_UTC_OFFSET`: default `+07:00` (WIB). Gunakan `+08:00` untuk WITA atau `+09:00` untuk WIT.

Lalu jalankan:

```bash
npm run db:init
npm run check
npm start
```

Buka `http://localhost:3000`. Login sebagai admin menggunakan username dan password yang diatur sendiri.

> `db:init` membuat struktur database dengan `sql/001_initial.sql`, menambah tahun ajaran pertama, dan membuat admin hanya jika belum ada. Menjalankannya lagi **tidak** mengganti password admin. Untuk memperbarui password, login lalu buka Pengaturan.

## C. Deploy ke Vercel

1. Unggah **folder isi proyek** ini ke repository GitHub untuk Arabic CBT SMP (jangan mengunggah `.env`). Jika repository sudah ada, cukup ganti file lama dengan file dalam ZIP ini.
2. Buka https://vercel.com/new dan impor repository tersebut. Pilih **Express** jika diminta, dengan **Root Directory** pada folder yang memiliki `package.json`.
3. Set Node.js **24.x**; sudah dipin di `package.json`.
4. Pada **Settings → Environment Variables**, tambahkan:
   - `DATABASE_URL` = URL **Neon pooled** untuk database khusus Arabic CBT.
   - `SESSION_SECRET` = secret yang panjang dan acak, **sama untuk semua deployment yang perlu berbagi sesi**.
   - `NODE_ENV` = `production` (jika tidak otomatis diatur Vercel).
   - `EXAM_UTC_OFFSET` = `+07:00` (atau sesuai zona sekolah).
5. **Jalankan `npm run db:init` dari laptop sebelum deployment**, sehingga tabel dan akun admin sudah ada di Neon. Jika menyetel `ADMIN_PASSWORD` hanya untuk inisialisasi, variabel tersebut **tidak diperlukan** pada runtime Vercel.
6. Deploy, lalu buka `https://<alamat-project-vercel>/api/health`. Respons berhasil: `{"ok":true,"app":"Arabic CBT SMP","database":"PostgreSQL"}`.
7. Tes login admin, tambah siswa, impor soal, buat ujian, login siswa, mulai ujian, autosave, refresh/lanjutkan, submit, dan cek hasil.

**Jangan** menambahkan `better-sqlite3` kembali atau menggunakan folder SQLite untuk penyimpanan produksi. Tidak diperlukan `vercel.json` khusus untuk framework Express; Vercel mendeteksi `src/server.js` yang mengekspor Express `app`.

## D. File penting

| File | Fungsi |
|---|---|
| `src/db.js` | PostgreSQL pool, query, transaksi |
| `src/server.js` | API Express dan endpoint autosave/submit |
| `sql/001_initial.sql` | Skema 9 tabel utama + tabel session |
| `scripts/init-db.js` | Inisialisasi database dan admin awal |
| `public/` | Antarmuka yang dipertahankan, dengan autosave tambahan |
| `.env.example` | Template environment tanpa kredensial nyata |

## E. Catatan keamanan dan kesiapan ujian massal

- **Belum diuji load 2.000 peserta bersamaan.** Lakukan load test end-to-end dan pantau latensi, throughput, penggunaan Compute Neon, serta pemakaian Vercel Functions; pilih paket berdasarkan hasil pengujian.
- Sesi login tersimpan di Neon; tidak menggunakan Express MemoryStore. Gunakan `SESSION_SECRET` konsisten pada semua instance.
- Fitur auto-save tidak menghapus jawaban yang **sudah** dikonfirmasi tersimpan oleh database. Namun browser tidak selalu dapat menjamin jawaban yang belum dikirim saat listrik/koneksi mati.
- Deadline ujian dijalankan berdasarkan timestamp server. Input form tanggal/waktu `datetime-local` ditafsirkan sesuai `EXAM_UTC_OFFSET`.
- Backup database/restore drills, peraturan ujian, audit keamanan, rate-limit login, monitoring, dan load testing masih harus dilakukan sebelum ujian resmi berskala besar.
- `show_result=false` menyembunyikan skor dari API hasil siswa dan respons setelah submit, bukan hanya pada UI.
- File ZIP **tidak mengandung data peserta/SQLite operasional**. Untuk memindahkan SQLite yang sudah berisi data dari perangkat lain, diperlukan migrasi data terpisah dan verifikasi integritas.
- PostgreSQL bisa digunakan secara permanen di Neon; jangan gunakan `.env` pada repository publik.

## Verifikasi dasar

```bash
npm run check
npm test
```

`npm run check` memeriksa sintaks, sedangkan `npm test` memeriksa struktur proyek secara statis. Keduanya **bukan** pengganti pengujian aplikasi dengan koneksi Neon nyata.
