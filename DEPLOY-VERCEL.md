# Panduan Deploy Arabic CBT SMP ke Vercel

## Konfigurasi GitHub
1. Ekstrak ZIP.
2. Unggah seluruh isi folder `arabic-cbt-smp-static` ke repository GitHub. Pastikan `index.html` berada di root repository atau atur Root Directory Vercel ke folder aplikasi.
3. Commit dan push.

## Konfigurasi Vercel
- Framework Preset: Other
- Root Directory: folder aplikasi
- Build Command: kosong
- Output Directory: `.`
- Install Command: kosong
- Environment Variables: tidak diperlukan

Klik Deploy. Aplikasi harus dilayani sebagai situs statis. Jangan membuat project sebagai Next.js, jangan mengaktifkan fungsi API, dan jangan memasang database.

## Mulai menggunakan aplikasi
1. Buka domain Vercel. Aplikasi langsung membuka dashboard pengelola tanpa login.
2. Masuk ke Bank Soal. Paket awal berisi 90 soal (30 per kelas VII, VIII, IX).
3. Tambahkan data siswa dan buat paket ujian sesuai kebutuhan.
4. Buka Pengaturan dan unduh `data.js` dengan opsi kunci jawaban **tidak dicentang** untuk mode ujian.
5. Ganti file `data/data.js` di repository GitHub dengan file terbitan tersebut, lalu push perubahan.
6. Siswa membuka domain Vercel yang sama dan masuk memakai akun yang sudah dibuat.

## Peringatan akses terbuka
Aplikasi ini tidak memiliki login. Semua pengunjung dapat membuka menu pengelola. Gunakan hanya untuk demo atau lingkungan terbatas. Jangan masukkan data pribadi siswa atau data ujian rahasia pada situs publik.

## Batasan mode statis
- Tidak ada database pusat atau sinkronisasi langsung antarperangkat.
- Admin mengelola data pada browser admin. Setiap perubahan harus diterbitkan ulang menjadi `data/data.js`.
- Siswa mengerjakan ujian pada browser/perangkat masing-masing. Hasil dikirim sebagai berkas JSON untuk diimpor oleh guru.
- Jangan hapus data browser admin sebelum membuat Cadangan Penuh.
