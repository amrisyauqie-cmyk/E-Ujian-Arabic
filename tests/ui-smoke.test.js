'use strict';
// Smoke test UI: jalankan app.js asli pada DOM tiruan dan telusuri halaman admin dan siswa.
const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const ROOT = require('node:path').join(__dirname, '..');

function makeStorage() { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; }
function makeEl() {
  return { innerHTML: '', textContent: '', style: {}, dataset: {}, value: '', checked: false, files: [], classList: { toggle() {}, add() {}, remove() {} },
    click() {}, remove() {}, appendChild() {}, closest() { return makeEl(); }, querySelector() { return makeEl(); }, querySelectorAll() { return []; } };
}
class FakeFormData { constructor(t) { this.f = (t && t.__fields) || {}; } [Symbol.iterator]() { return Object.entries(this.f)[Symbol.iterator](); } }

function boot(storage, published) {
  const els = new Map();
  const get = sel => { if (!els.has(sel)) els.set(sel, makeEl()); return els.get(sel); };
  const downloads = [];
  const doc = {
    querySelector: get, querySelectorAll: () => [], head: { appendChild() {} }, body: { appendChild() {} },
    createElement: () => { const e = makeEl(); e.click = () => downloads.push({ name: e.download, href: e.href }); return e; },
  };
  const sandbox = {
    document: doc, localStorage: storage, console, URL, URLSearchParams, Blob, TextEncoder, atob, btoa, crypto: globalThis.crypto, FormData: FakeFormData,
    confirm: () => true, alert: msg => { sandbox.__alerts.push(msg); }, __alerts: [], addEventListener() {},
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Date, Math, JSON, Promise, Map, Set, Object, Array, String, Number, Error, SyntaxError,
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  if (published) sandbox.ACBT_DATA = published;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(ROOT + '/js/store.js', 'utf8'), sandbox, { filename: 'store.js' });
  vm.runInContext(fs.readFileSync(ROOT + '/app.js', 'utf8'), sandbox, { filename: 'app.js' });
  let pending = 0;
  const origRequest = sandbox.Store.request;
  sandbox.Store.request = (...a) => { pending++; return origRequest(...a).finally(() => { pending--; }); };
  const tick = async () => { let quiet = 0; const t0 = Date.now(); while (quiet < 5 && Date.now() - t0 < 15000) { await new Promise(r => setImmediate(r)); quiet = pending === 0 ? quiet + 1 : 0; } };
  const html = () => get('#app').innerHTML;
  const ev = fields => ({ preventDefault() {}, target: { __fields: fields, reset() {} } });
  return { sandbox, get, tick, html, ev, downloads, run: code => vm.runInContext(code, sandbox) };
}

(async () => {
  // ===== Admin =====
  const A = boot(makeStorage());
  await A.tick();
  assert.match(A.html(), /Buat Akun Admin/, 'pengaturan awal tampil');
  await A.get('#setup-form').onsubmit(A.ev({ full_name: 'Bu Guru', username: 'admin', password: 'rahasia-panjang-123', confirm: 'tidak-sama' }));
  assert.match(A.get('#login-error').innerHTML, /tidak sama/);
  await A.get('#setup-form').onsubmit(A.ev({ full_name: 'Bu Guru', username: 'admin', password: 'rahasia-panjang-123', confirm: 'rahasia-panjang-123' }));
  await A.tick(30);
  assert.match(A.html(), /Jumlah Siswa/, 'beranda admin');
  console.log('  ok  setup admin dan beranda');

  for (const page of ['Data Siswa', 'Data Kelas', 'Materi Pembelajaran', 'Bank Soal', 'Paket Ujian', 'Jadwal Ujian', 'Hasil Ujian', 'Laporan Nilai', 'Pengaturan']) {
    await A.run(`navigate(${JSON.stringify(page)})`); await A.tick(20);
    assert.ok(A.html().includes(page === 'Laporan Nilai' ? 'Hasil Ujian' : page), 'halaman ' + page);
    assert.ok(!/undefined|\[object Object\]|NaN/.test(A.html()), 'tidak ada undefined di ' + page);
  }
  console.log('  ok  semua halaman admin dirender');

  // tambah siswa, materi, soal, ujian lewat handler form
  await A.run("navigate('Data Siswa')"); await A.tick(20);
  A.run('studentForm()');
  await A.get('#sf').onsubmit(A.ev({ full_name: 'Budi', username: 'budi', password: 'password1', class_level: '7', student_number: '1' })); await A.tick(20);
  assert.match(A.html(), /Budi/);
  await A.run("navigate('Materi Pembelajaran')"); await A.tick(20);
  await A.get('#add-material').onclick(); await A.get('#mf').onsubmit(A.ev({ class_level: '7', semester: 'Ganjil', title: 'Materi 1', description: '' })); await A.tick(20);
  assert.match(A.html(), /Materi 1/);
  await A.run("navigate('Bank Soal')"); await A.tick(20);
  A.run('questionForm([])');
  await A.get('#qf').onsubmit(A.ev({ class_level: '7', semester: 'Ganjil', question_type: 'pilihan_ganda', material_id: '', question_text: 'مَا اسْمُكَ؟', translation: '', opt_A: 'أ', opt_B: 'ب', opt_C: '', opt_D: '', answer_key: 'A', accepted_answers: '', explanation: '' })); await A.tick(20);
  A.run('questionForm([])');
  await A.get('#qf').onsubmit(A.ev({ class_level: '7', semester: 'Ganjil', question_type: 'isian', material_id: '', question_text: 'اكتب', translation: '', opt_A: '', opt_B: '', opt_C: '', opt_D: '', answer_key: 'كتاب', accepted_answers: 'كتاب', explanation: '' })); await A.tick(20);
  assert.match(A.get('#question-table').innerHTML, /اكتب/);
  // template CSV dan impor CSV
  await A.get('#import-template').onclick();
  assert.ok(A.downloads.some(d => d.name === 'template-bank-soal-arabic-cbt.csv'), 'template CSV terunduh');
  await A.get('#import-file').onchange({ target: { files: [{ name: 'soal.csv', size: 100, text: async () => 'kelas,jenis_soal,pertanyaan_arab,kunci_jawaban\n7,benar/salah,"س",Benar\n' }], value: '' } });
  await A.tick(20);
  assert.match(A.sandbox.__alerts.at(-1), /Berhasil mengimpor 1 soal/);
  console.log('  ok  tambah siswa, materi, soal; template dan impor CSV');

  await A.run("navigate('Paket Ujian')"); await A.tick(20);
  const qs = await A.run("api('/questions')");
  A.run('examForm(' + JSON.stringify(qs) + ')');
  // form ujian membaca checkbox lewat e.target.querySelectorAll; tiruan tidak mendukungnya, jadi buat ujian lewat API yang sama
  const ids = qs.filter(q => q.class_level === 7).map(q => q.id);
  A.sandbox.__ids = ids;
  await A.run("api('/exams',{method:'POST',body:JSON.stringify({title:'Ujian UI',class_level:7,status:'active',duration_minutes:30,question_ids:__ids})})");
  await A.run("navigate('Paket Ujian')"); await A.tick(20);
  assert.match(A.html(), /Ujian UI/);

  // Pengaturan: terbitkan data.js dan cadangan
  await A.run("navigate('Pengaturan')"); await A.tick(20);
  assert.match(A.html(), /Ada perubahan yang belum diterbitkan/);
  await A.get('#publish-data').onclick(); await A.tick(10);
  assert.ok(A.downloads.some(d => d.name === 'data.js'), 'data.js terunduh');
  await A.get('#backup-dl').onclick(); await A.tick(10);
  assert.ok(A.downloads.some(d => /^cadangan-arabic-cbt-/.test(d.name)), 'cadangan terunduh');
  await A.get('#sys-form').onsubmit({ preventDefault() {}, target: { exam_utc_offset: { value: '+08:00' }, include_answer_keys: { checked: false } } }); await A.tick(10);
  console.log('  ok  pengaturan, terbitkan data.js, cadangan');

  // ambil data.js terbit dari store admin
  const exp = await A.run("api('/export/data')");
  const pub = (() => { const g = {}; new Function('window', exp.content)(g); return g.ACBT_DATA; })();

  // ===== Siswa =====
  const S = boot(makeStorage(), pub);
  await S.tick();
  assert.match(S.html(), /Masuk ke Aplikasi/);
  await S.get('#login-form').onsubmit(S.ev({ username: 'budi', password: 'salah-banget' })); await S.tick(10);
  assert.match(S.get('#login-error').innerHTML, /tidak tepat/);
  await S.get('#login-form').onsubmit(S.ev({ username: 'budi', password: 'password1' })); await S.tick(30);
  assert.match(S.html(), /Beranda Siswa/);
  assert.match(S.html(), /Ujian UI/);
  for (const page of ['Ujian Tersedia', 'Riwayat Ujian', 'Profil Saya']) { await S.run(`navigate(${JSON.stringify(page)})`); await S.tick(15); assert.ok(!/undefined|\[object Object\]/.test(S.html()), page); }
  console.log('  ok  login siswa dan halaman siswa');

  const examId = (await S.run("api('/exams')"))[0].id;
  await S.run(`startExam(${examId})`); await S.tick(30);
  assert.match(S.get('#question-area').innerHTML, /Soal 1 dari 3/);
  assert.match(S.html(), /Waktu tersisa/);
  const exam = JSON.parse(JSON.stringify(S.run('state.questions')));
  assert.equal(exam.length, 3);
  S.run("updateAnswer(state.questions[0].id,'A',true)");
  S.run("updateAnswer(state.questions[1].id,'كتاب',true)");
  await S.tick(10);
  S.run("state.qIndex=1;renderExam()"); await S.tick(5);
  await S.run('submitExam(true)'); await S.tick(30);
  assert.match(S.html(), /Ujian Berhasil Dikumpulkan/);
  assert.match(S.html(), /Unduh Berkas Hasil/);
  assert.match(S.html(), /Menunggu guru/, 'mode ujian: nilai menunggu guru');
  assert.ok(S.downloads.some(d => /^hasil-budi-/.test(d.name)), 'berkas hasil otomatis terunduh');
  await S.run("navigate('Riwayat Ujian')"); await S.tick(15);
  assert.match(S.html(), /Unduh/);
  console.log('  ok  alur ujian siswa sampai berkas hasil');

  // berkas hasil -> guru
  const pkg = (await S.run(`api('/sessions/1/package')`)).package;
  A.sandbox.__pkg = JSON.stringify(pkg);
  await A.run("navigate('Hasil Ujian')"); await A.tick(20);
  await A.get('#results-files').onchange({ target: { files: [{ name: 'hasil-budi.json', text: async () => A.sandbox.__pkg }] } }); await A.tick(30);
  assert.match(A.sandbox.__alerts.at(-1), /Hasil masuk: 1/);
  assert.match(A.get('#result-table').innerHTML, /Budi/);
  assert.match(A.get('#result-table').innerHTML, /Ujian UI/);
  console.log('  ok  guru mengimpor berkas hasil dan melihatnya di Hasil Ujian');
  console.log('\nLULUS: smoke test UI');
})().catch(e => { console.error('\nGAGAL:', e); process.exit(1); });
