'use strict';
// Smoke test mode statis tanpa login: aplikasi langsung membuka dashboard pengelola.
const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');

function makeStorage() {
  const m = new Map();
  return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
}
function makeEl() {
  return {
    innerHTML: '', textContent: '', style: {}, dataset: {}, value: '', checked: false, files: [],
    classList: { toggle() {}, add() {}, remove() {} },
    click() {}, remove() {}, appendChild() {}, closest() { return makeEl(); },
    querySelector() { return makeEl(); }, querySelectorAll() { return []; },
  };
}
function boot(published) {
  const els = new Map();
  const get = sel => { if (!els.has(sel)) els.set(sel, makeEl()); return els.get(sel); };
  const doc = {
    querySelector: get, querySelectorAll: () => [], head: { appendChild() {} }, body: { appendChild() {} },
    createElement: () => makeEl(),
  };
  const sandbox = {
    document: doc, localStorage: makeStorage(), console, URL, URLSearchParams, Blob, TextEncoder,
    atob, btoa, crypto: globalThis.crypto, FormData: class {}, confirm: () => true,
    alert() {}, addEventListener() {}, setTimeout: () => 0, clearTimeout() {},
    setInterval: () => 0, clearInterval() {}, Date, Math, JSON, Promise, Map, Set,
    Object, Array, String, Number, Error, SyntaxError,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.ACBT_DATA = published;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/store.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8'), sandbox);
  let pending = 0;
  const original = sandbox.Store.request;
  sandbox.Store.request = (...args) => {
    pending++;
    return original(...args).finally(() => { pending--; });
  };
  const tick = async () => {
    let quiet = 0;
    const start = Date.now();
    while (quiet < 5 && Date.now() - start < 10000) {
      await new Promise(resolve => setImmediate(resolve));
      quiet = pending === 0 ? quiet + 1 : 0;
    }
  };
  return { sandbox, get, tick, html: () => get('#app').innerHTML, run: code => vm.runInContext(code, sandbox) };
}

(async () => {
  const raw = fs.readFileSync(path.join(ROOT, 'data/data.js'), 'utf8');
  const published = {};
  new Function('window', raw)(published);

  const A = boot(published.ACBT_DATA);
  await A.tick();
  assert.match(A.html(), /Jumlah Siswa/, 'dashboard langsung tampil');
  assert.doesNotMatch(A.html(), /Masuk ke Aplikasi|Nama Pengguna|Kata Sandi|Buat Akun Admin/, 'tidak ada halaman login');
  assert.match(A.html(), /Akses terbuka/, 'mode tanpa login ditampilkan');
  console.log('  ok  dashboard pengelola terbuka tanpa login');

  for (const page of ['Data Siswa', 'Data Kelas', 'Materi Pembelajaran', 'Bank Soal', 'Paket Ujian', 'Jadwal Ujian', 'Hasil Ujian', 'Laporan Nilai', 'Pengaturan']) {
    await A.run(`navigate(${JSON.stringify(page)})`);
    await A.tick();
    assert.ok(A.html().includes(page === 'Laporan Nilai' ? 'Hasil Ujian' : page), 'halaman ' + page);
    assert.doesNotMatch(A.html(), /undefined|\[object Object\]|NaN/, 'konten valid pada ' + page);
  }
  console.log('  ok  seluruh halaman pengelola dapat dibuka');

  const questions = await A.run("api('/questions')");
  assert.equal(questions.length, 90, '90 soal awal tersedia');
  assert.equal(questions.filter(q => q.class_level === 7).length, 30);
  assert.equal(questions.filter(q => q.class_level === 8).length, 30);
  assert.equal(questions.filter(q => q.class_level === 9).length, 30);
  console.log('  ok  90 soal awal tersedia untuk kelas VII, VIII, IX');
  console.log('\nLULUS: smoke test UI mode tanpa login');
})().catch(error => {
  console.error('\nGAGAL:', error);
  process.exit(1);
});
