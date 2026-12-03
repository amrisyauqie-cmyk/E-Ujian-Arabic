'use strict';
// Menjalankan seluruh alur aplikasi pada store.js dengan localStorage palsu (tanpa browser).
const assert = require('node:assert/strict');
const path = require('node:path');

function fakeStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), _m: m };
}
const browsers = {}; // satu "perangkat" = satu localStorage
function useDevice(name, published) {
  browsers[name] = browsers[name] || fakeStorage();
  globalThis.localStorage = browsers[name];
  if (published === undefined) delete globalThis.ACBT_DATA; else globalThis.ACBT_DATA = published;
  Store._invalidate();
}
const Store = require(path.join(__dirname, '..', 'js', 'store.js'));
const call = (m, u, b) => Store.request(m, u, b);
const fails = async (p, status, msg) => {
  await assert.rejects(p, e => { assert.equal(e.status, status, `status ${e.status}: ${e.message}`); if (msg) assert.match(e.message, msg); return true; });
};
const extractData = text => { const g = {}; new Function('window', text)(g); return g.ACBT_DATA; };

let passed = 0;
async function t(name, fn) { await fn(); passed++; console.log('  ok  ' + name); }

(async () => {
  // ===== Perangkat guru =====
  useDevice('guru', undefined);

  await t('belum login: /me kosong, endpoint terlindungi menolak', async () => {
    assert.equal((await call('GET', '/me')).user, null);
    assert.equal((await call('GET', '/setup-status')).needs_setup, true);
    await fails(call('GET', '/students'), 401);
  });

  await t('setup admin: validasi kata sandi, lalu berhasil dan hanya sekali', async () => {
    await fails(call('POST', '/setup', { username: 'admin', password: 'pendek' }), 400, /12 karakter/);
    const r = await call('POST', '/setup', { username: 'admin', full_name: 'Bu Guru', password: 'rahasia-panjang-123' });
    assert.equal(r.user.role, 'admin');
    assert.equal((await call('GET', '/me')).user.username, 'admin');
    await fails(call('POST', '/setup', { username: 'x', password: 'rahasia-panjang-123' }), 403);
    assert.ok(!JSON.stringify(browsers.guru._m.get('acbt:content:v1')).includes('rahasia-panjang-123'), 'kata sandi tidak boleh tersimpan polos');
  });

  await t('logout lalu login ulang; sandi salah ditolak', async () => {
    await call('POST', '/logout');
    assert.equal((await call('GET', '/me')).user, null);
    await fails(call('POST', '/login', { username: 'admin', password: 'salah-salah-salah' }), 401);
    await call('POST', '/login', { username: 'admin', password: 'rahasia-panjang-123' });
    assert.equal((await call('GET', '/me')).user.role, 'admin');
  });

  await t('siswa: tambah, validasi, nama ganda, nonaktifkan', async () => {
    await fails(call('POST', '/students', { username: 'a', password: '123', full_name: 'A', class_level: 7 }), 400);
    await fails(call('POST', '/students', { username: 'a', password: 'password1', full_name: 'A', class_level: 6 }), 400);
    const s1 = await call('POST', '/students', { username: 'budi', password: 'password1', full_name: 'Budi', class_level: 7, student_number: '001' });
    await call('POST', '/students', { username: 'sari', password: 'password2', full_name: 'Sari', class_level: 7 });
    await call('POST', '/students', { username: 'andi', password: 'password3', full_name: 'Andi', class_level: 8 });
    await fails(call('POST', '/students', { username: 'budi', password: 'password1', full_name: 'Budi 2', class_level: 7 }), 400, /sudah digunakan/);
    const list = await call('GET', '/students');
    assert.equal(list.length, 3);
    assert.ok(list.every(s => !('password_hash' in s)));
    await call('PATCH', `/students/${s1.id}/status`, { active: false });
    assert.equal((await call('GET', '/students')).find(s => s.id === s1.id).is_active, 0);
    await call('PATCH', `/students/${s1.id}/status`, { active: true });
  });

  await t('materi dan soal: tambah, filter, arsip', async () => {
    const m = await call('POST', '/materials', { class_level: 7, semester: 'Ganjil', title: 'التعارف' });
    await fails(call('POST', '/materials', { class_level: 7 }), 400);
    await call('POST', '/questions', { class_level: 7, material_id: m.id, question_type: 'pilihan_ganda', question_text: 'مَا اسْمُكَ؟', options: [{ label: 'A', text: 'اِسْمِي أَحْمَدُ' }, { label: 'B', text: 'هَذَا كِتَابٌ' }], answer_key: 'A' });
    await call('POST', '/questions', { class_level: 7, question_type: 'benar_salah', question_text: 'الْكِتَابُ كَبِيرٌ', answer_key: 'Benar' });
    await call('POST', '/questions', { class_level: 7, question_type: 'isian', question_text: 'اكْتُبْ: كتاب', answer_key: 'كِتَابٌ', accepted_answers: 'كتاب|الكتاب' });
    await call('POST', '/questions', { class_level: 7, question_type: 'isian', question_text: 'اكتب جملة', answer_key: 'bebas' });
    await call('POST', '/questions', { class_level: 8, question_type: 'benar_salah', question_text: 'kelas 8', answer_key: 'Salah' });
    await fails(call('POST', '/questions', { class_level: 7, question_type: 'pilihan_ganda', question_text: 'x', options: [{ label: 'A', text: 'a' }], answer_key: 'A' }), 400, /dua pilihan/);
    const all = await call('GET', '/questions');
    assert.equal(all.length, 5);
    assert.equal(all.find(q => q.material_id === m.id).material_title, 'التعارف');
    assert.equal((await call('GET', '/questions?class_level=8')).length, 1);
    assert.equal((await call('GET', '/questions?question_type=isian')).length, 2);
    const extra = await call('POST', '/questions', { class_level: 7, question_type: 'benar_salah', question_text: 'arsip', answer_key: 'Benar' });
    await call('PATCH', `/questions/${extra.id}/archive`, {});
    assert.equal((await call('GET', '/questions')).find(q => q.id === extra.id).is_active, 0);
  });

  await t('impor CSV: pemisah ; dan , , kutipan, baris salah, tautan materi', async () => {
    const csv = Store.templateCSV();
    const rows = Store.parseCSV(csv);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kelas, '7');
    assert.equal(rows[0].pilihan_A, 'اِسْمِي أَحْمَدُ');
    const semi = Store.parseCSV('kelas;jenis_soal;pertanyaan_arab;kunci_jawaban\r\n7;isian;"a;b ""c""";x\r\n\r\n');
    assert.deepEqual(semi, [{ kelas: '7', jenis_soal: 'isian', pertanyaan_arab: 'a;b "c"', kunci_jawaban: 'x' }]);
    const r = await call('POST', '/questions/import', { rows: [...rows, { kelas: 9, jenis_soal: 'salah', pertanyaan_arab: 'x', kunci_jawaban: 'A' }] });
    assert.equal(r.imported, 1);
    assert.equal(r.errors.length, 1);
    assert.equal(r.errors[0].baris, 3);
    const imported = (await call('GET', '/questions')).find(q => q.question_text === 'مَا اسْمُكَ؟' && q.options.length === 4);
    assert.ok(imported && imported.material_title === 'التعارف', 'materi harus tertaut berdasarkan judul');
    await fails(call('POST', '/questions/import', { rows: [] }), 400);
  });

  let examId, examQs;
  await t('paket ujian: validasi, buat, status, hapus', async () => {
    examQs = (await call('GET', '/questions?class_level=7')).filter(q => q.is_active).map(q => q.id);
    assert.equal(examQs.length, 5, '4 soal manual + 1 soal dari impor CSV (yang diarsipkan tidak dihitung)');
    await fails(call('POST', '/exams', { title: '', class_level: 7 }), 400);
    await fails(call('POST', '/exams', { title: 'X', class_level: 7, question_ids: [examQs[0], examQs[0]] }), 400, /berulang/);
    const other = (await call('GET', '/questions?class_level=8'))[0].id;
    await fails(call('POST', '/exams', { title: 'X', class_level: 7, question_ids: [other] }), 400, /kelas yang dipilih/);
    await fails(call('POST', '/exams', { title: 'X', class_level: 7, starts_at: '2026-12-03T10:00', ends_at: '2026-12-03T09:00' }), 400, /setelah waktu mulai/);
    const e = await call('POST', '/exams', { title: 'Ujian Ganjil', class_level: 7, semester: 'Ganjil', duration_minutes: 30, status: 'active', question_ids: examQs, show_result: true });
    examId = e.id;
    const tmp = await call('POST', '/exams', { title: 'Sementara', class_level: 7, question_ids: [] });
    await call('DELETE', `/exams/${tmp.id}`);
    await fails(call('PUT', `/exams/${examId}/status`, { status: 'bogus' }), 400);
    const dash = await call('GET', '/dashboard');
    assert.equal(dash.students, 3);
    assert.equal(dash.activeExams, 1);
    assert.equal(dash.publish.pending, true);
  });

  // ===== Terbitkan data (mode ujian: tanpa kunci) =====
  let publishedStripped;
  await t('ekspor data.js mode ujian: kunci jawaban dibuang, hash tetap ada', async () => {
    const r = await call('GET', '/export/data');
    assert.equal(r.keys_included, false);
    publishedStripped = extractData(r.content);
    assert.equal(publishedStripped.keys_stripped, true);
    assert.ok(publishedStripped.questions.every(q => q.answer_key === '' && q.accepted_answers === '' && q.explanation === ''));
    assert.ok(publishedStripped.users.every(u => /^pbkdf2-sha256\$/.test(u.password_hash)));
    assert.equal((await call('GET', '/dashboard')).publish.pending, false);
  });

  // ===== Perangkat siswa (mode ujian) =====
  useDevice('budi', publishedStripped);
  let budiPkg;
  await t('siswa login, hanya melihat ujian kelasnya, soal tanpa kunci', async () => {
    await fails(call('POST', '/login', { username: 'budi', password: 'salah-salah' }), 401);
    await call('POST', '/login', { username: 'budi', password: 'password1' });
    await fails(call('GET', '/students'), 403);
    await fails(call('GET', '/questions'), 403);
    const d = await call('GET', '/dashboard');
    assert.equal(d.role, 'student');
    assert.equal(d.exams.length, 1);
    const e = await call('GET', `/exams/${examId}`);
    assert.equal(e.questions.length, examQs.length);
    assert.ok(e.questions.every(q => !('answer_key' in q) && !('accepted_answers' in q) && !('explanation' in q)));
  });

  await t('mulai ujian, autosave, batas soal, submit, tidak bisa ubah setelahnya', async () => {
    const s = await call('POST', `/exams/${examId}/start`, {});
    assert.equal(new Date(s.deadline) - new Date(s.started_at), 30 * 60000);
    const again = await call('POST', `/exams/${examId}/start`, {});
    assert.equal(again.session_id, s.session_id, 'melanjutkan sesi yang sama');
    await fails(call('PUT', `/sessions/${s.session_id}/answer`, { question_id: 99999, answer_text: 'A' }), 400);
    await fails(call('PUT', `/sessions/${s.session_id}/answer`, { question_id: examQs[0], answer_text: 5 }), 400);
    const qs = (await call('GET', `/exams/${examId}`)).questions;
    const byText = txt => qs.find(q => q.question_text === txt).id;
    await call('PUT', `/sessions/${s.session_id}/answer`, { question_id: byText('مَا اسْمُكَ؟'), answer_text: 'A' });
    await call('PUT', `/sessions/${s.session_id}/answer`, { question_id: byText('الْكِتَابُ كَبِيرٌ'), answer_text: 'Salah' });
    await call('PUT', `/sessions/${s.session_id}/answer`, { question_id: byText('الْكِتَابُ كَبِيرٌ'), answer_text: 'Benar' }); // ubah jawaban
    await call('PUT', `/sessions/${s.session_id}/answer`, { question_id: byText('اكْتُبْ: كتاب'), answer_text: 'الْكِتَابُ' }); // harakat dinormalisasi
    await call('PUT', `/sessions/${s.session_id}/answer`, { question_id: byText('اكتب جملة'), answer_text: 'bebas' });
    const saved = await call('GET', `/sessions/${s.session_id}`);
    assert.equal(saved.answers.length, 4);
    const r = await call('POST', `/sessions/${s.session_id}/submit`, {});
    assert.equal(r.score, null);
    assert.equal(r.pending, true, 'mode ujian: nilai ditunda sampai guru mengimpor');
    await fails(call('PUT', `/sessions/${s.session_id}/answer`, { question_id: byText('مَا اسْمُكَ؟'), answer_text: 'B' }), 403);
    await fails(call('POST', `/exams/${examId}/start`, {}), 400, /sudah dikumpulkan/);
    const again2 = await call('POST', `/sessions/${s.session_id}/submit`, {});
    assert.equal(again2.already_submitted, true);
    const mine = await call('GET', '/results/mine');
    assert.equal(mine[0].pending, true);
    assert.equal(mine[0].score, null);
    const p = await call('GET', `/sessions/${s.session_id}/package`);
    assert.match(p.filename, /^hasil-budi-Ujian-Ganjil-\d{4}-\d{2}-\d{2}\.json$/);
    assert.equal(p.package.answers.length, 4);
    assert.ok(!('score' in p.package.session));
    budiPkg = p.package;
  });

  await t('batas waktu: jawaban ditolak setelah durasi habis; ujian di luar jadwal ditolak', async () => {
    useDevice('sari', publishedStripped);
    await call('POST', '/login', { username: 'sari', password: 'password2' });
    const s = await call('POST', `/exams/${examId}/start`, {});
    const real = Date.now;
    Date.now = () => real() + 31 * 60000;
    try { await fails(call('PUT', `/sessions/${s.session_id}/answer`, { question_id: examQs[0], answer_text: 'A' }), 403, /Waktu ujian telah habis/); }
    finally { Date.now = real; }
    await call('POST', `/sessions/${s.session_id}/submit`, {}); // kumpulkan kosong (seperti auto-submit)
    const d = clone(publishedStripped);
    d.exams[0].starts_at = new Date(Date.now() + 3600e3).toISOString();
    useDevice('andi2', d);
    await call('POST', '/login', { username: 'sari', password: 'password2' });
    await fails(call('POST', `/exams/${examId}/start`, {}), 403, /belum dimulai/);
    d.exams[0].starts_at = null; d.exams[0].ends_at = new Date(Date.now() - 3600e3).toISOString();
    useDevice('andi3', d);
    await call('POST', '/login', { username: 'sari', password: 'password2' });
    await fails(call('POST', `/exams/${examId}/start`, {}), 403, /telah berakhir/);
  });

  await t('siswa kelas lain tidak bisa membuka ujian ini', async () => {
    useDevice('andi', publishedStripped);
    await call('POST', '/login', { username: 'andi', password: 'password3' });
    assert.equal((await call('GET', '/dashboard')).exams.length, 0);
    await fails(call('GET', `/exams/${examId}`), 403);
    await fails(call('POST', `/exams/${examId}/start`, {}), 403);
  });

  await t('siswa tidak bisa mengubah konten atau mengganti sandi admin', async () => {
    useDevice('budi');
    useDevice('budi', publishedStripped);
    await call('POST', '/login', { username: 'budi', password: 'password1' });
    await fails(call('POST', '/students', { username: 'x', password: 'password1', full_name: 'x', class_level: 7 }), 403);
    await fails(call('POST', '/change-password', { current_password: 'password1', new_password: 'password-baru-12345' }), 403);
    await fails(call('POST', '/results/import', { packages: [budiPkg] }), 403);
    assert.equal(browsers.budi._m.has('acbt:content:v1'), false, 'perangkat siswa tidak boleh membuat draf konten');
  });

  // ===== Kembali ke guru: impor hasil =====
  useDevice('guru', undefined);
  await t('guru mengimpor hasil: dinilai ulang dari jawaban, duplikat dilewati, hasil forgery ditolak', async () => {
    const forged = clone(budiPkg); forged.student.id = 9999;
    const wrongExam = clone(budiPkg); wrongExam.exam.title = 'Lain';
    const notSubmitted = clone(budiPkg); notSubmitted.session.status = 'in_progress';
    const tampered = clone(budiPkg); tampered.score = 100; // skor di berkas tidak dipercaya
    const r = await call('POST', '/results/import', { packages: [tampered, forged, wrongExam, notSubmitted, { foo: 1 }] });
    assert.equal(r.imported, 1);
    assert.equal(r.errors.length, 4);
    const res = await call('GET', '/results');
    assert.equal(res.length, 1);
    // soal: pilihan ganda A benar, benar/salah 'Benar' benar, isian dengan variasi benar (harakat), isian manual tidak dihitung otomatis
    // 5 soal @1: PG benar, B/S benar, isian bervariasi benar, isian bebas = manual (0), soal impor tidak dijawab -> 3/5 = 60
    assert.equal(res[0].score, 60);
    assert.equal(res[0].manual_review, 1);
    const dup = await call('POST', '/results/import', { packages: [budiPkg] });
    assert.equal(dup.skipped, 1); assert.equal(dup.imported, 0);
    const over = await call('POST', '/results/import', { packages: [budiPkg], overwrite: true });
    assert.equal(over.imported, 1);
    assert.equal((await call('GET', '/results')).length, 1);
    assert.equal((await call('GET', '/results?class_level=8')).length, 0);
    assert.equal((await call('GET', `/results?exam_id=${examId}`)).length, 1);
  });

  await t('berkas yang dikumpulkan melewati durasi ditandai terlambat', async () => {
    const late = clone(budiPkg);
    late.session.submitted_at = new Date(new Date(late.session.started_at).getTime() + 45 * 60000).toISOString();
    const r = await call('POST', '/results/import', { packages: [late], overwrite: true });
    assert.equal(r.late, 1);
    assert.equal((await call('GET', '/results'))[0].late, true);
  });

  await t('ujian yang punya riwayat tidak boleh dihapus', async () => {
    await fails(call('DELETE', `/exams/${examId}`), 400, /Arsipkan/);
  });

  await t('mode latihan: kunci disertakan, siswa langsung melihat nilai', async () => {
    await call('PUT', '/system/settings', { include_answer_keys: true, exam_utc_offset: '+08:00' });
    const r = await call('GET', '/export/data');
    assert.equal(r.keys_included, true);
    const pub = extractData(r.content);
    assert.equal(pub.keys_stripped, false);
    assert.equal(pub.settings.exam_utc_offset, '+08:00');
    useDevice('latihan', pub);
    await call('POST', '/login', { username: 'budi', password: 'password1' });
    const s = await call('POST', `/exams/${examId}/start`, {});
    const qs = (await call('GET', `/exams/${examId}`)).questions;
    for (const q of qs) {
      const ans = q.question_type === 'pilihan_ganda' ? 'A' : q.question_type === 'benar_salah' ? 'Benar' : 'كتاب';
      await call('PUT', `/sessions/${s.session_id}/answer`, { question_id: q.id, answer_text: ans });
    }
    const r2 = await call('POST', `/sessions/${s.session_id}/submit`, {});
    assert.equal(r2.pending, false);
    assert.equal(r2.score, 80); // 4 dari 5 benar; isian tanpa variasi menunggu pemeriksaan guru (0 poin)
    assert.equal(r2.manual_review, 1);
  });

  await t('show_result=false menyembunyikan nilai dari siswa', async () => {
    useDevice('guru', undefined);
    const e2 = await call('POST', '/exams', { title: 'Tanpa Nilai', class_level: 7, status: 'active', question_ids: [examQs[0]], show_result: false });
    const pub = extractData((await call('GET', '/export/data')).content);
    useDevice('latihan2', pub);
    await call('POST', '/login', { username: 'sari', password: 'password2' });
    const s = await call('POST', `/exams/${e2.id}/start`, {});
    await call('PUT', `/sessions/${s.session_id}/answer`, { question_id: examQs[0], answer_text: 'A' });
    const r = await call('POST', `/sessions/${s.session_id}/submit`, {});
    assert.equal(r.score, null);
    assert.equal(r.pending, false);
    assert.equal((await call('GET', `/sessions/${s.session_id}`)).score, null);
    assert.equal((await call('GET', '/results/mine'))[0].score, null);
  });

  await t('zona waktu jadwal: input form ditafsirkan menurut pengaturan', async () => {
    useDevice('guru', undefined);
    await call('PUT', '/system/settings', { exam_utc_offset: '+09:00' });
    const e = await call('POST', '/exams', { title: 'WIT', class_level: 7, starts_at: '2026-12-10T08:00', question_ids: [] });
    const got = (await call('GET', '/exams')).find(x => x.id === e.id);
    assert.equal(got.starts_at, '2026-12-09T23:00:00.000Z');
    await fails(call('PUT', '/system/settings', { exam_utc_offset: 'WIB' }), 400);
  });

  await t('perangkat admin baru memakai data stripped: tidak boleh merusak kunci jawaban', async () => {
    useDevice('guru2', publishedStripped);
    await call('POST', '/login', { username: 'admin', password: 'rahasia-panjang-123' });
    await fails(call('POST', '/questions', { class_level: 7, question_type: 'benar_salah', question_text: 'x', answer_key: 'Benar' }), 409, /Cadangan Penuh/);
    await fails(call('GET', '/export/data'), 409);
    await fails(call('POST', '/results/import', { packages: [budiPkg] }), 409);
    assert.equal((await call('GET', '/dashboard')).publish.keys_stripped, true);
  });

  await t('cadangan penuh: ekspor dan pulihkan di perangkat lain mempertahankan kunci dan hasil', async () => {
    useDevice('guru', undefined);
    const b = await call('GET', '/export/backup');
    const parsed = JSON.parse(b.content);
    useDevice('guru2', publishedStripped);
    await call('POST', '/login', { username: 'admin', password: 'rahasia-panjang-123' });
    const r = await call('POST', '/import/backup', { backup: parsed });
    assert.ok(r.questions >= 5 && r.results >= 1);
    assert.equal((await call('GET', '/me')).user, null, 'harus masuk kembali setelah pemulihan');
    await call('POST', '/login', { username: 'admin', password: 'rahasia-panjang-123' });
    const q = (await call('GET', '/questions')).find(x => x.answer_key === 'A');
    assert.ok(q, 'kunci jawaban pulih');
    await call('GET', '/export/data');
    await fails(call('POST', '/import/backup', { backup: { format: 'x' } }), 400);
  });

  await t('ganti kata sandi admin; buang draf kembali ke data terbit', async () => {
    useDevice('guru', undefined);
    await fails(call('POST', '/change-password', { current_password: 'salah-salah-1', new_password: 'sandi-baru-sangat-panjang' }), 403);
    await fails(call('POST', '/change-password', { current_password: 'rahasia-panjang-123', new_password: 'pendek' }), 400);
    await call('POST', '/change-password', { current_password: 'rahasia-panjang-123', new_password: 'sandi-baru-sangat-panjang' });
    await call('POST', '/logout');
    await fails(call('POST', '/login', { username: 'admin', password: 'rahasia-panjang-123' }), 401);
    await call('POST', '/login', { username: 'admin', password: 'sandi-baru-sangat-panjang' });
    await call('POST', '/system/discard-draft', {});
    assert.equal((await call('GET', '/me')).user, null);
    assert.equal((await call('GET', '/setup-status')).needs_setup, true, 'tanpa data terbit, kembali ke pengaturan awal');
  });

  await t('normalisasi Arab: harakat, hamzah, ya/alif maqsurah, ta marbutah', async () => {
    const n = Store.normalize;
    assert.equal(n('كِتَابٌ'), n('كتاب'));
    assert.equal(n('أَحْمَد'), n('احمد'));
    assert.equal(n('مَدْرَسَة'), n('مدرسه'));
    assert.equal(n('  Benar  '), 'benar');
  });

  await t('hash kata sandi: format, garam acak, verifikasi', async () => {
    const h1 = await Store.hashPassword('abc12345'), h2 = await Store.hashPassword('abc12345');
    assert.notEqual(h1, h2);
    assert.ok(await Store.verifyPassword('abc12345', h1));
    assert.ok(!(await Store.verifyPassword('abc12346', h1)));
    assert.ok(!(await Store.verifyPassword('abc12345', 'plaintext')));
    assert.ok(!(await Store.verifyPassword('abc12345', 'pbkdf2-sha256$5$AAAA$AAAA')));
  });

  console.log(`\nLULUS: ${passed} kelompok pengujian.`);
})().catch(err => { console.error('\nGAGAL:', err); process.exit(1); });

function clone(v) { return JSON.parse(JSON.stringify(v)); }
