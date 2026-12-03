# Arabic CBT SMP — Versi Situs Statis

Aplikasi ujian Bahasa Arab untuk SMP kelas VII, VIII, dan IX. **Versi ini tidak memakai server, PostgreSQL, maupun Neon.** Seluruhnya berupa berkas HTML/CSS/JavaScript yang bisa dihosting di GitHub Pages, Netlify, Vercel (static), atau server web biasa. Tampilan dan menu tetap sama dengan versi sebelumnya.

## Isi bank soal awal

Paket ini sudah memuat **90 soal pilihan ganda Bahasa Arab**, terdiri dari 30 soal untuk kelas VII, 30 soal kelas VIII, dan 30 soal kelas IX. Materi mencakup salam, ta'aruf, sekolah, angka, keluarga, profesi, hobi, fi'il, kesehatan, perjalanan, lingkungan, dan pemahaman teks. Guru dapat menambah soal melalui menu Bank Soal atau impor CSV.

## Mode akses tanpa login

Aplikasi dibuka langsung ke dashboard pengelola tanpa username dan kata sandi. Tidak ada akun admin bawaan dan tidak ada halaman login. Pengaturan ini cocok untuk demo atau penggunaan terbatas pada perangkat yang dipercaya. **Siapa pun yang membuka alamat website dapat mengakses menu pengelola, mengubah data lokal browser, dan mengunduh data yang diterbitkan. Jangan gunakan untuk ujian rahasia atau data siswa sensitif di internet publik.**

## Cara kerja (penting dipahami)

Tanpa server, tidak ada database bersama. Pembagian datanya:

| Data | Disimpan di | Dibagikan lewat |
|---|---|---|
| Akun siswa, bank soal, paket ujian, materi | Draf di browser admin | Berkas `data/data.js` yang **diunduh admin dan diunggah ke hosting** |
| Jawaban dan sesi ujian siswa | `localStorage` perangkat siswa | **Berkas hasil (.json)** yang dikirim siswa ke guru |
| Nilai | Dihitung ulang di perangkat guru | Menu *Hasil Ujian → Impor Berkas Hasil Siswa* |

Alurnya:

1. **Guru** membuka situs dan langsung masuk ke dashboard pengelola, lalu mengisi siswa, materi, soal, dan paket ujian.
2. Guru membuka **Pengaturan → Unduh data.js (Terbitkan)** dan mengganti `data/data.js` di hosting.
3. **Siswa** membuka situs, masuk, mengerjakan ujian (jawaban tersimpan otomatis di perangkat), lalu menekan *Kumpulkan*. Berkas hasil terunduh otomatis; siswa mengirimkannya ke guru (WhatsApp, email, Google Classroom, dsb.). Tombol *Unduh* juga ada di *Riwayat Ujian*.
4. Guru mengimpor semua berkas hasil di **Hasil Ujian**. Nilai dihitung ulang dari jawaban, sehingga skor di berkas tidak dipercaya begitu saja. Rekap bisa diunduh sebagai CSV.

## Mode data publik: ujian atau latihan

Pengaturan → *Sertakan kunci jawaban di data publik*:

- **Tidak dicentang (bawaan, untuk ujian):** kunci jawaban dan pembahasan dibuang dari `data.js`. Siswa tidak bisa melihatnya, tetapi nilai baru muncul setelah guru mengimpor hasil (siswa melihat "Menunggu guru").
- **Dicentang (untuk latihan):** siswa langsung melihat nilai, tetapi siapa pun yang membuka `data/data.js` dapat membaca kunci jawaban.

Jika data publik tidak memuat kunci, perangkat admin yang baru tidak dapat mengubah soal atau mengekspor (agar kunci tidak tertimpa kosong). Pulihkan dulu **Cadangan Penuh** dari perangkat admin yang asli.

## Keterbatasan dibanding versi server

Mohon dibaca sebelum dipakai untuk ujian resmi:

- **Penting saat pertama kali deploy:** bank soal awal di `data/data.js` berisi kunci jawaban agar admin dapat mengelola dan menilai soal. Lakukan setup admin dan terbitkan ulang `data.js` melalui Pengaturan dengan opsi kunci jawaban tidak dicentang. File hasil terbitan itulah yang harus dipakai untuk akses siswa. Jangan bagikan file sumber awal kepada siswa.
- **Tidak ada autentikasi.** Halaman pengelola terbuka untuk semua pengunjung. `data.js` dapat diunduh siapa pun. Jangan mengunggah data pribadi siswa atau menggunakan situs ini untuk ujian yang memerlukan kerahasiaan.
- **Tidak ada pembatasan percobaan login** dan tidak ada log pusat.
- **Waktu ujian memakai jam perangkat siswa.** Siswa yang mengubah jam bisa memperpanjang waktu. Berkas yang dikumpulkan melewati durasi ditandai ⚠ saat diimpor, tetapi tidak ditolak.
- **Jawaban bisa dipalsukan** dengan mengedit berkas hasil sebelum dikirim. Impor hanya memastikan siswa, paket ujian, dan soal cocok.
- **Satu perangkat per sesi ujian.** Sesi tidak berpindah antar perangkat. Menghapus data browser atau ganti perangkat sebelum mengumpulkan akan menghilangkan jawaban.
- **Data admin ada di browser.** Unduh *Cadangan Penuh* secara berkala (Pengaturan). Menghapus data situs di browser menghapus draf dan hasil yang sudah diimpor.
- **Kapasitas browser (sekitar 5–10 MB)** cukup untuk ribuan siswa dan hasil, karena jawaban mentah tidak disimpan di perangkat guru setelah dinilai.
- Perubahan data (soal baru, siswa baru, kata sandi baru) baru terlihat siswa setelah `data.js` diterbitkan ulang.

Untuk ujian bertaruhan tinggi (ujian akhir, 2.000 peserta serentak) yang memerlukan pengumpulan jawaban terpusat dan jam server, gunakan kembali versi dengan server, atau tambahkan layanan pengumpul hasil seperti Google Forms/Apps Script.

## Menjalankan di laptop

Perlu Node.js 20+ (hanya untuk server uji lokal; aplikasinya sendiri tanpa dependensi):

```bash
npm start      # http://localhost:8080
npm test       # uji logika + uji alur antarmuka (tanpa browser)
```

Atau cukup `python3 -m http.server 8080` di folder ini. Buka lewat `http://localhost` atau `https://`, bukan `file://`, karena hash kata sandi memakai WebCrypto.

## Deploy

Tidak ada langkah build. Unggah isi folder ini (cukup `index.html`, `style.css`, `app.js`, `js/`, `data/`; folder `dev/` dan `tests/` tidak diperlukan).

- **GitHub Pages:** push ke repository, Settings → Pages → Deploy from branch → root. `.nojekyll` sudah disertakan.
- **Netlify:** seret-lepas folder ke netlify.com/drop, atau hubungkan repository (build command kosong, publish directory `.`).
- **Vercel:** Import repository GitHub. Pilih Framework Preset *Other*. Biarkan Build Command kosong dan Output Directory kosong atau `.`. Pastikan Root Directory menunjuk ke folder yang berisi `index.html`, `app.js`, `style.css`, `js/`, dan `data/`. File `vercel.json` sudah disertakan. Tidak perlu Environment Variables, database, serverless functions, maupun perintah build.

Untuk memperbarui data: ganti `data/data.js` lalu deploy ulang. Berkas ini selalu diambil baru (`?t=`) sehingga siswa tidak tertahan cache lama; sebagian hosting mungkin menyimpan cache beberapa menit.

## Impor soal

Bank Soal → *Unduh Template (CSV)*, isi, lalu *Impor Excel/CSV*. CSV bekerja tanpa internet (pemisah koma atau titik koma). Berkas `.xlsx`/`.xls` memuat pustaka SheetJS dari CDN saat dibutuhkan, jadi perlu internet; jika tidak ada, simpan sebagai CSV. Kolom `materi` yang judulnya sama dengan materi pada kelas itu akan otomatis tertaut.

## Struktur berkas

| Berkas | Fungsi |
|---|---|
| `index.html` | Memuat `data/data.js`, `js/store.js`, lalu `app.js` |
| `app.js`, `style.css` | Antarmuka (sama seperti sebelumnya; ditambah menu penerbitan, cadangan, dan impor hasil) |
| `js/store.js` | Pengganti Express + PostgreSQL: semua "endpoint" berjalan di browser |
| `data/data.js` | Data publik hasil ekspor admin (awalnya kosong) |
| `tests/` | Uji otomatis (`npm test`) |
| `dev/serve.js` | Server statis uji lokal |

## Yang dihapus dari versi sebelumnya

`src/server.js`, `src/db.js`, `scripts/init-db.js`, `sql/001_initial.sql`, `.env.example`, `uploads/`, dan dependensi `express`, `pg`, `connect-pg-simple`, `bcryptjs`, `multer`, `xlsx`, `helmet`, `dotenv`. Tidak ada lagi `DATABASE_URL`, `SESSION_SECRET`, atau variabel lingkungan apa pun. Zona waktu jadwal (`EXAM_UTC_OFFSET`) kini diatur di Pengaturan.

**Data lama di PostgreSQL tidak ikut terbawa.** Versi awal tidak menyertakan data operasional; bila ada data di Neon yang perlu dipindahkan, ekspor dan impor siswa/soal perlu dilakukan terpisah (soal dapat diimpor lewat CSV).
