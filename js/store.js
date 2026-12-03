/*
 * Arabic CBT SMP — versi statis (tanpa server, tanpa PostgreSQL).
 *
 * File ini menggantikan seluruh backend Express + PostgreSQL. Antarmuka (app.js)
 * tetap memanggil "endpoint" yang sama lewat Store.request(), tetapi semuanya
 * diproses di browser:
 *
 *   - Konten bersama (akun siswa, bank soal, paket ujian, materi) dibaca dari
 *     data/data.js (diterbitkan oleh admin). Admin mengubahnya sebagai "draf"
 *     di localStorage, lalu mengekspor data.js baru untuk dipublikasikan.
 *   - Aktivitas ujian (sesi, jawaban) disimpan di localStorage perangkat siswa.
 *     Siswa mengirim berkas hasil ke guru; guru mengimpornya dan nilai dihitung
 *     ulang dari jawaban.
 *
 * Catatan keamanan: situs statis tidak punya rahasia sisi-server. Lihat README.
 */
(function (root) {
  'use strict';

  const KEY_CONTENT = 'acbt:content:v1';
  const KEY_ACTIVITY = 'acbt:activity:v1';
  const KEY_AUTH = 'acbt:auth:v1';
  const KEY_META = 'acbt:meta:v1';
  const AUTH_TTL_MS = 8 * 60 * 60 * 1000;
  const PBKDF2_ITERATIONS = 150000;
  const QUESTION_TYPES = ['pilihan_ganda', 'isian', 'benar_salah'];
  const EXAM_STATUSES = ['draft', 'scheduled', 'active', 'archived'];
  const CONTENT_TABLES = ['users', 'academic_years', 'materials', 'questions', 'exams', 'exam_questions'];
  const MAX_AUDIT_LOGS = 500;
  const SHEETJS_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';

  let nowFn = () => new Date();

  // ---------- util ----------
  const clone = v => JSON.parse(JSON.stringify(v));
  const httpError = (status, message) => Object.assign(new Error(message), { status });
  const validClass = level => [7, 8, 9].includes(Number(level));
  const asId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const publicUser = u => ({ id: u.id, username: u.username, full_name: u.full_name, role: u.role, class_level: u.class_level, student_number: u.student_number });
  const nowISO = () => nowFn().toISOString();

  function normalize(v) {
    return String(v ?? '').trim().toLocaleLowerCase('id')
      .replace(/[ًٌٍَُِّْـ]/g, '')
      .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ');
  }

  function optionalExamDate(value, offset) {
    if (!value) return null;
    const text = String(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text)) throw httpError(400, 'Tanggal ujian tidak valid.');
    const parsed = new Date(`${text}${offset}`);
    if (Number.isNaN(parsed.getTime())) throw httpError(400, 'Tanggal ujian tidak valid.');
    return parsed.toISOString();
  }

  // ---------- penyimpanan ----------
  const ls = () => root.localStorage;
  function readJSON(key) {
    try { const raw = ls().getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
  }
  function writeJSON(key, value) {
    try { ls().setItem(key, JSON.stringify(value)); }
    catch { throw httpError(507, 'Penyimpanan browser penuh atau dinonaktifkan. Kosongkan ruang atau gunakan jendela non-privat.'); }
  }

  let contentCache = null;
  let activityCache = null;
  const invalidate = () => { contentCache = null; activityCache = null; };
  if (root.addEventListener) root.addEventListener('storage', invalidate);

  const emptyContent = () => ({
    rev: 0, updated_at: null, keys_stripped: false,
    settings: { exam_utc_offset: '+07:00', include_answer_keys: false },
    seq: { users: 0, materials: 0, questions: 0, exams: 0 },
    users: [], academic_years: [{ id: 1, name: '2026/2027', is_active: 1 }],
    materials: [], questions: [], exams: [], exam_questions: [],
  });

  function normalizeContent(raw) {
    const base = emptyContent();
    const c = Object.assign(base, raw && typeof raw === 'object' ? raw : {});
    c.settings = Object.assign(emptyContent().settings, (raw && raw.settings) || {});
    for (const t of CONTENT_TABLES) if (!Array.isArray(c[t])) c[t] = emptyContent()[t];
    c.seq = Object.assign({ users: 0, materials: 0, questions: 0, exams: 0 }, c.seq || {});
    for (const t of ['users', 'materials', 'questions', 'exams']) {
      c.seq[t] = c[t].reduce((m, r) => Math.max(m, Number(r.id) || 0), c.seq[t] || 0);
    }
    if (!/^[-+]\d{2}:\d{2}$/.test(c.settings.exam_utc_offset)) c.settings.exam_utc_offset = '+07:00';
    return c;
  }

  const emptyActivity = () => ({ seq: { sessions: 0, answers: 0, audit: 0 }, exam_sessions: [], student_answers: [], audit_logs: [] });
  function normalizeActivity(raw) {
    const a = Object.assign(emptyActivity(), raw && typeof raw === 'object' ? raw : {});
    for (const t of ['exam_sessions', 'student_answers', 'audit_logs']) if (!Array.isArray(a[t])) a[t] = [];
    a.seq = Object.assign({ sessions: 0, answers: 0, audit: 0 }, a.seq || {});
    a.seq.sessions = a.exam_sessions.reduce((m, r) => Math.max(m, Number(r.id) || 0), a.seq.sessions || 0);
    a.seq.answers = a.student_answers.reduce((m, r) => Math.max(m, Number(r.id) || 0), a.seq.answers || 0);
    return a;
  }

  function content() {
    if (!contentCache) {
      const draft = readJSON(KEY_CONTENT);
      contentCache = normalizeContent(draft || (root.ACBT_DATA ? clone(root.ACBT_DATA) : null));
    }
    return contentCache;
  }
  function activity() {
    if (!activityCache) activityCache = normalizeActivity(readJSON(KEY_ACTIVITY));
    return activityCache;
  }
  const hasDraft = () => { try { return ls().getItem(KEY_CONTENT) != null; } catch { return false; } };

  // Perubahan dilakukan pada salinan; jika fn melempar kesalahan tidak ada yang tersimpan.
  function mutateContent(fn) {
    const c = clone(content());
    const result = fn(c);
    c.rev = (c.rev || 0) + 1;
    c.updated_at = nowISO();
    writeJSON(KEY_CONTENT, c);
    contentCache = c;
    return result;
  }
  function mutateActivity(fn) {
    const a = clone(activity());
    const result = fn(a);
    if (a.audit_logs.length > MAX_AUDIT_LOGS) a.audit_logs = a.audit_logs.slice(-MAX_AUDIT_LOGS);
    writeJSON(KEY_ACTIVITY, a);
    activityCache = a;
    return result;
  }
  function logAudit(userId, action, details = '') {
    mutateActivity(a => { a.audit_logs.push({ id: ++a.seq.audit, user_id: userId, action, details: String(details), created_at: nowISO() }); });
  }
  const nextId = (c, table) => ++c.seq[table];

  function requireKeys(c) {
    if (c.keys_stripped) throw httpError(409, 'Salinan data ini tidak memuat kunci jawaban (mode ujian). Buka Pengaturan lalu pulihkan Cadangan Penuh dari perangkat admin sebelum mengubah soal, menilai hasil, atau mengekspor.');
  }

  // ---------- autentikasi ----------
  function setAuth(userId) { writeJSON(KEY_AUTH, { user_id: userId, expires: Date.now() + AUTH_TTL_MS }); }
  function clearAuth() { try { ls().removeItem(KEY_AUTH); } catch { /* abaikan */ } }
  // Mode situs statis terbuka: tidak ada proses autentikasi atau akun bawaan.
  // Hanya aktif di browser. Pengujian Node tetap menggunakan alur autentikasi normal.
  function currentUser() {
    if (root.document) {
      return {
        id: 0,
        username: 'admin-open',
        full_name: 'Pengelola',
        role: 'admin',
        class_level: null,
        student_number: '',
        is_active: 1,
      };
    }
    const a = readJSON(KEY_AUTH);
    if (!a || !a.expires || a.expires < Date.now()) return null;
    const u = content().users.find(x => x.id === a.user_id && x.is_active === 1);
    return u ? publicUser(u) : null;
  }

  const b64 = bytes => btoa(String.fromCharCode(...bytes));
  const unb64 = s => Uint8Array.from(atob(s), ch => ch.charCodeAt(0));
  async function derive(password, salt, iterations) {
    const subtle = root.crypto && root.crypto.subtle;
    if (!subtle) throw httpError(500, 'Browser tidak mendukung WebCrypto. Buka situs lewat https:// atau http://localhost.');
    const key = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
  }
  async function hashPassword(password) {
    const salt = root.crypto.getRandomValues(new Uint8Array(16));
    const hash = await derive(password, salt, PBKDF2_ITERATIONS);
    return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
  }
  async function verifyPassword(password, stored) {
    const p = String(stored || '').split('$');
    if (p.length !== 4 || p[0] !== 'pbkdf2-sha256') return false;
    const iterations = Number(p[1]);
    if (!Number.isSafeInteger(iterations) || iterations < 1000 || iterations > 1000000) return false;
    const hash = await derive(password, unb64(p[2]), iterations);
    const expected = unb64(p[3]);
    if (hash.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < hash.length; i++) diff |= hash[i] ^ expected[i];
    return diff === 0;
  }

  // ---------- penilaian ----------
  function gradeSession(c, examId, answers) {
    const eqs = c.exam_questions.filter(x => x.exam_id === examId);
    const questions = new Map(c.questions.map(q => [q.id, q]));
    const given = new Map(answers.map(a => [a.question_id, a]));
    let total = 0, earned = 0, manual = 0;
    const graded = new Map();
    for (const eq of eqs) {
      const q = questions.get(eq.question_id);
      if (!q) continue;
      const max = Number(eq.points) || 1;
      total += max;
      const a = given.get(q.id);
      if (!a || !String(a.answer_text || '').trim()) continue;
      const auto = !(q.question_type === 'isian' && !String(q.accepted_answers || '').trim());
      if (!auto) manual++;
      const keys = [q.answer_key, ...String(q.accepted_answers || '').split('|')].map(normalize);
      const correct = auto && keys.includes(normalize(a.answer_text));
      const points = correct ? max : 0;
      earned += points;
      graded.set(q.id, { is_correct: auto ? (correct ? 1 : 0) : null, points_awarded: points });
    }
    return { score: total ? Math.round(earned / total * 10000) / 100 : 0, manual, total_questions: eqs.length, graded };
  }

  // ---------- rute ----------
  const routes = [];
  const add = (method, pattern, guard, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), guard, fn });

  const examQuestionCount = (c, examId) => c.exam_questions.filter(x => x.exam_id === examId).length;
  const findSession = (a, examId, studentId) => a.exam_sessions.find(s => s.exam_id === examId && s.student_id === studentId);
  const examForStudent = (e, user) => e.class_level === user.class_level && ['scheduled', 'active'].includes(e.status);

  add('GET', '/me', 'public', () => ({ user: currentUser() }));
  add('GET', '/setup-status', 'public', () => ({ needs_setup: !content().users.some(u => u.role === 'admin') }));

  add('POST', '/setup', 'public', async ({ body }) => {
    if (content().users.some(u => u.role === 'admin')) throw httpError(403, 'Akun admin sudah ada.');
    const username = String(body.username || '').trim();
    const fullName = String(body.full_name || '').trim() || 'Administrator';
    const password = String(body.password || '');
    if (!username) throw httpError(400, 'Nama pengguna wajib diisi.');
    if (password.length < 12) throw httpError(400, 'Kata sandi admin minimal 12 karakter.');
    const hash = await hashPassword(password);
    const user = mutateContent(c => {
      const u = { id: nextId(c, 'users'), username, password_hash: hash, full_name: fullName, role: 'admin', class_level: null, student_number: '', is_active: 1, created_at: nowISO() };
      c.users.push(u);
      return u;
    });
    setAuth(user.id);
    logAudit(user.id, 'SETUP_ADMIN');
    return { user: publicUser(user) };
  });

  add('POST', '/login', 'public', async ({ body }) => {
    const username = String(body.username || '').trim();
    const u = content().users.find(x => x.username === username && x.is_active === 1);
    if (!u || !(await verifyPassword(String(body.password || ''), u.password_hash))) throw httpError(401, 'Nama pengguna atau kata sandi tidak tepat.');
    setAuth(u.id);
    logAudit(u.id, 'LOGIN');
    return { user: publicUser(u) };
  });

  add('POST', '/logout', 'auth', ({ user }) => { logAudit(user.id, 'LOGOUT'); clearAuth(); return { ok: true }; });

  add('POST', '/change-password', 'admin', async ({ body, user }) => {
    const current = String(body.current_password || '');
    const next = String(body.new_password || '');
    if (next.length < 12) throw httpError(400, 'Kata sandi baru minimal 12 karakter.');
    const u = content().users.find(x => x.id === user.id);
    if (!u || !(await verifyPassword(current, u.password_hash))) throw httpError(403, 'Kata sandi saat ini tidak tepat.');
    const hash = await hashPassword(next);
    mutateContent(c => { c.users.find(x => x.id === user.id).password_hash = hash; });
    logAudit(user.id, 'CHANGE_PASSWORD');
    return { ok: true };
  });

  add('GET', '/dashboard', 'auth', ({ user }) => {
    const c = content(), a = activity();
    if (user.role === 'admin') {
      const meta = readJSON(KEY_META) || {};
      return {
        role: 'admin',
        students: c.users.filter(u => u.role === 'student').length,
        questions: c.questions.filter(q => q.is_active === 1).length,
        exams: c.exams.filter(e => e.status !== 'archived').length,
        activeExams: c.exams.filter(e => e.status === 'active').length,
        recent: [...c.exams].sort((x, y) => y.id - x.id).slice(0, 5).map(e => ({ ...e, question_count: examQuestionCount(c, e.id) })),
        publish: { has_draft: hasDraft(), pending: hasDraft() && meta.exported_rev !== c.rev, keys_stripped: !!c.keys_stripped },
      };
    }
    const exams = c.exams.filter(e => examForStudent(e, user)).sort((x, y) => y.id - x.id)
      .map(e => ({ ...e, question_count: examQuestionCount(c, e.id), session_status: findSession(a, e.id, user.id)?.status }));
    const history = a.exam_sessions.filter(s => s.student_id === user.id).sort((x, y) => y.id - x.id).slice(0, 5).map(s => {
      const e = c.exams.find(x => x.id === s.exam_id) || {};
      return { session_id: s.id, score: e.show_result === 1 ? s.score : null, pending: s.status === 'submitted' && s.score === null, status: s.status, submitted_at: s.submitted_at, title: e.title, semester: e.semester, academic_year: e.academic_year };
    });
    return { role: 'student', exams, history };
  });

  // --- siswa ---
  add('GET', '/students', 'admin', () => content().users.filter(u => u.role === 'student')
    .map(({ id, username, full_name, class_level, student_number, is_active, created_at }) => ({ id, username, full_name, class_level, student_number, is_active, created_at }))
    .sort((x, y) => x.class_level - y.class_level || x.full_name.localeCompare(y.full_name, 'id')));

  add('POST', '/students', 'admin', async ({ body, user }) => {
    const { username, password, full_name, class_level, student_number } = body;
    if (!username || String(password || '').length < 8 || !full_name || !validClass(class_level)) throw httpError(400, 'Nama pengguna, kata sandi minimal 8 karakter, nama lengkap, dan kelas VII/VIII/IX wajib diisi.');
    const name = String(username).trim();
    if (content().users.some(u => u.username === name)) throw httpError(400, 'Nama pengguna sudah digunakan atau data tidak valid.');
    const hash = await hashPassword(String(password));
    const id = mutateContent(c => {
      if (c.users.some(u => u.username === name)) throw httpError(400, 'Nama pengguna sudah digunakan atau data tidak valid.');
      const u = { id: nextId(c, 'users'), username: name, password_hash: hash, full_name: String(full_name).trim(), role: 'student', class_level: Number(class_level), student_number: student_number || '', is_active: 1, created_at: nowISO() };
      c.users.push(u);
      return u.id;
    });
    logAudit(user.id, 'CREATE_STUDENT', name);
    return { id, ok: true };
  });

  add('PATCH', '/students/:id/status', 'admin', ({ params, body }) => {
    const id = asId(params.id);
    mutateContent(c => { const u = c.users.find(x => x.id === id && x.role === 'student'); if (u) u.is_active = body.active ? 1 : 0; });
    return { ok: true };
  });

  add('POST', '/students/:id/reset-password', 'admin', async ({ params, body }) => {
    const pw = String(body.password || '');
    if (pw.length < 8) throw httpError(400, 'Kata sandi minimal 8 karakter.');
    const id = asId(params.id);
    const hash = await hashPassword(pw);
    mutateContent(c => { const u = c.users.find(x => x.id === id && x.role === 'student'); if (u) u.password_hash = hash; });
    return { ok: true };
  });

  // --- materi ---
  add('GET', '/materials', 'auth', ({ user }) => content().materials
    .filter(m => user.role !== 'student' || m.class_level === user.class_level)
    .sort((x, y) => x.class_level - y.class_level || x.semester.localeCompare(y.semester) || x.title.localeCompare(y.title, 'id')));

  add('POST', '/materials', 'admin', ({ body }) => {
    if (!validClass(body.class_level) || !body.title) throw httpError(400, 'Kelas dan nama materi wajib diisi.');
    const id = mutateContent(c => {
      const m = { id: nextId(c, 'materials'), class_level: Number(body.class_level), semester: body.semester || 'Ganjil', title: body.title, description: body.description || '', created_at: nowISO() };
      c.materials.push(m);
      return m.id;
    });
    return { id };
  });

  add('DELETE', '/materials/:id', 'admin', ({ params }) => {
    const id = asId(params.id);
    mutateContent(c => {
      c.materials = c.materials.filter(m => m.id !== id);
      c.questions.forEach(q => { if (q.material_id === id) q.material_id = null; });
    });
    return { ok: true };
  });

  // --- soal ---
  function validateQuestion(q, partial) {
    if (!validClass(q.class_level) || !q.question_text || !QUESTION_TYPES.includes(q.question_type)) throw httpError(400, partial ? 'Data soal tidak valid.' : 'Kelas, pertanyaan, dan jenis soal wajib benar.');
    const options = Array.isArray(q.options) ? q.options : [];
    if (!partial && q.question_type === 'pilihan_ganda' && options.length < 2) throw httpError(400, 'Pilihan ganda minimal memiliki dua pilihan.');
    return options;
  }

  add('GET', '/questions', 'admin', ({ query }) => {
    const c = content();
    const materials = new Map(c.materials.map(m => [m.id, m.title]));
    return c.questions
      .filter(q => (!query.class_level || q.class_level == query.class_level) && (!query.semester || q.semester === query.semester) && (!query.question_type || q.question_type === query.question_type))
      .sort((x, y) => x.class_level - y.class_level || y.id - x.id)
      .map(q => ({ ...q, material_title: materials.get(q.material_id) || null }));
  });

  add('POST', '/questions', 'admin', ({ body, user }) => {
    requireKeys(content());
    const options = validateQuestion(body, false);
    const id = mutateContent(c => {
      const q = {
        id: nextId(c, 'questions'), class_level: Number(body.class_level), semester: body.semester || 'Ganjil', material_id: asId(body.material_id),
        question_type: body.question_type, question_text: body.question_text, translation: body.translation || '', options,
        answer_key: body.answer_key || '', accepted_answers: body.accepted_answers || '', explanation: body.explanation || '',
        is_active: 1, created_at: nowISO(), updated_at: nowISO(),
      };
      c.questions.push(q);
      return q.id;
    });
    logAudit(user.id, 'CREATE_QUESTION', String(id));
    return { id };
  });

  add('PUT', '/questions/:id', 'admin', ({ params, body }) => {
    requireKeys(content());
    const options = validateQuestion(body, true);
    const id = asId(params.id);
    mutateContent(c => {
      const q = c.questions.find(x => x.id === id);
      if (!q) return;
      Object.assign(q, { class_level: Number(body.class_level), semester: body.semester, material_id: asId(body.material_id), question_type: body.question_type, question_text: body.question_text, translation: body.translation || '', options, answer_key: body.answer_key || '', accepted_answers: body.accepted_answers || '', explanation: body.explanation || '', updated_at: nowISO() });
    });
    return { ok: true };
  });

  add('PATCH', '/questions/:id/archive', 'admin', ({ params }) => {
    requireKeys(content());
    const id = asId(params.id);
    mutateContent(c => { const q = c.questions.find(x => x.id === id); if (q) { q.is_active = 0; q.updated_at = nowISO(); } });
    return { ok: true };
  });

  const TYPE_ALIASES = { 'pilihan ganda': 'pilihan_ganda', pilihan_ganda: 'pilihan_ganda', 'isian singkat': 'isian', isian: 'isian', 'benar/salah': 'benar_salah', benar_salah: 'benar_salah' };
  add('POST', '/questions/import', 'admin', ({ body }) => {
    requireKeys(content());
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) throw httpError(400, 'Berkas tidak berisi baris data.');
    if (rows.length > 5000) throw httpError(400, 'Maksimal 5.000 baris per impor.');
    const errors = [];
    let imported = 0;
    mutateContent(c => {
      rows.forEach((r, i) => {
        const kelas = Number(r.kelas || r.class_level);
        const type = TYPE_ALIASES[String(r.jenis_soal || r.question_type || '').trim().toLowerCase()];
        const questionText = String(r.pertanyaan_arab || r.question_text || '').trim();
        const answerKey = String(r.kunci_jawaban || r.answer_key || '').trim();
        if (!validClass(kelas) || !type || !questionText || !answerKey) { errors.push({ baris: i + 2, pesan: 'Kelas, jenis soal, pertanyaan, atau kunci jawaban tidak valid.' }); return; }
        const options = [];
        for (const letter of ['A', 'B', 'C', 'D', 'E']) {
          const text = r[`pilihan_${letter}`] || r[`pilihan ${letter}`];
          if (text) options.push({ label: letter, text: String(text) });
        }
        const materi = String(r.materi || '').trim().toLowerCase();
        const material = materi && c.materials.find(m => m.class_level === kelas && m.title.trim().toLowerCase() === materi);
        c.questions.push({
          id: nextId(c, 'questions'), class_level: kelas, semester: String(r.semester || 'Ganjil'), material_id: material ? material.id : null,
          question_type: type, question_text: questionText, translation: String(r.terjemahan || ''), options, answer_key: answerKey,
          accepted_answers: String(r.variasi_jawaban || ''), explanation: String(r.pembahasan || ''), is_active: 1, created_at: nowISO(), updated_at: nowISO(),
        });
        imported++;
      });
    });
    return { imported, errors };
  });

  // --- ujian ---
  add('GET', '/exams', 'auth', ({ user }) => {
    const c = content();
    return c.exams.filter(e => user.role !== 'student' || examForStudent(e, user))
      .sort((x, y) => y.id - x.id).map(e => ({ ...e, question_count: examQuestionCount(c, e.id) }));
  });

  add('POST', '/exams', 'admin', ({ body: e }) => {
    if (!e.title || !validClass(e.class_level)) throw httpError(400, 'Judul ujian dan kelas wajib diisi.');
    const ids = Array.isArray(e.question_ids) ? e.question_ids.map(asId) : [];
    if (ids.length > 1000 || ids.some(x => x === null) || ids.length !== new Set(ids).size) throw httpError(400, 'Pilihan soal tidak valid atau berulang.');
    const offset = content().settings.exam_utc_offset;
    const start = optionalExamDate(e.starts_at, offset), end = optionalExamDate(e.ends_at, offset);
    if (start && end && end <= start) throw httpError(400, 'Waktu selesai harus setelah waktu mulai.');
    if (!EXAM_STATUSES.includes(e.status || 'draft')) throw httpError(400, 'Status ujian tidak valid.');
    const id = mutateContent(c => {
      if (ids.length) {
        const ok = ids.filter(qid => c.questions.some(q => q.id === qid && q.class_level === Number(e.class_level) && q.is_active === 1)).length;
        if (ok !== ids.length) throw httpError(400, 'Pastikan semua soal aktif dan berasal dari kelas yang dipilih.');
      }
      const row = {
        id: nextId(c, 'exams'), title: e.title, class_level: Number(e.class_level), semester: e.semester || 'Ganjil', academic_year: e.academic_year || '2026/2027',
        duration_minutes: Number(e.duration_minutes) || 60, instructions: e.instructions || '', status: e.status || 'draft', starts_at: start, ends_at: end,
        shuffle_questions: e.shuffle_questions ? 1 : 0, show_result: e.show_result === false ? 0 : 1, created_at: nowISO(),
      };
      c.exams.push(row);
      ids.forEach((qid, i) => c.exam_questions.push({ exam_id: row.id, question_id: qid, sort_order: i + 1, points: Number(e.points) || 1 }));
      return row.id;
    });
    return { id };
  });

  add('GET', '/exams/:id', 'auth', ({ params, user }) => {
    const c = content();
    const exam = c.exams.find(x => x.id === asId(params.id));
    if (!exam) throw httpError(404, 'Ujian tidak ditemukan.');
    if (user.role === 'student' && !examForStudent(exam, user)) throw httpError(403, 'Ujian ini tidak tersedia untuk akun Anda.');
    const byId = new Map(c.questions.map(q => [q.id, q]));
    const questions = c.exam_questions.filter(x => x.exam_id === exam.id).sort((x, y) => x.sort_order - y.sort_order).map(eq => {
      const q = byId.get(eq.question_id);
      return { id: q.id, class_level: q.class_level, question_type: q.question_type, question_text: q.question_text, translation: q.translation, options: q.options || [], sort_order: eq.sort_order, points: eq.points };
    });
    return { ...exam, questions };
  });

  add('PUT', '/exams/:id/status', 'admin', ({ params, body }) => {
    if (!EXAM_STATUSES.includes(body.status)) throw httpError(400, 'Status tidak valid.');
    const id = asId(params.id);
    mutateContent(c => { const e = c.exams.find(x => x.id === id); if (e) e.status = body.status; });
    return { ok: true };
  });

  add('DELETE', '/exams/:id', 'admin', ({ params }) => {
    const id = asId(params.id);
    if (activity().exam_sessions.some(s => s.exam_id === id)) throw httpError(400, 'Ujian sudah memiliki riwayat pengerjaan. Arsipkan ujian, jangan hapus.');
    mutateContent(c => { c.exams = c.exams.filter(e => e.id !== id); c.exam_questions = c.exam_questions.filter(x => x.exam_id !== id); });
    return { ok: true };
  });

  add('POST', '/exams/:id/start', 'auth', ({ params, user }) => {
    if (user.role !== 'student') throw httpError(403, 'Hanya siswa yang dapat memulai ujian.');
    const exam = content().exams.find(x => x.id === asId(params.id));
    if (!exam || !examForStudent(exam, user)) throw httpError(403, 'Ujian tidak tersedia untuk akun atau kelas Anda.');
    const now = nowFn();
    if (exam.starts_at && now < new Date(exam.starts_at)) throw httpError(403, 'Ujian belum dimulai.');
    if (exam.ends_at && now > new Date(exam.ends_at)) throw httpError(403, 'Jadwal ujian telah berakhir.');
    const s = mutateActivity(a => {
      let row = findSession(a, exam.id, user.id);
      if (!row) {
        row = { id: ++a.seq.sessions, exam_id: exam.id, student_id: user.id, started_at: now.toISOString(), submitted_at: null, status: 'in_progress', score: null };
        a.exam_sessions.push(row);
      }
      return row;
    });
    if (s.status === 'submitted') throw httpError(400, 'Ujian ini sudah dikumpulkan.');
    return { session_id: s.id, started_at: s.started_at, deadline: new Date(new Date(s.started_at).getTime() + exam.duration_minutes * 60000).toISOString() };
  });

  add('GET', '/sessions/:id', 'auth', ({ params, user }) => {
    const a = activity(), c = content();
    const s = a.exam_sessions.find(x => x.id === asId(params.id));
    if (!s) throw httpError(404, 'Sesi tidak ditemukan.');
    if (user.role !== 'admin' && s.student_id !== user.id) throw httpError(403, 'Tidak memiliki akses.');
    const e = c.exams.find(x => x.id === s.exam_id) || {};
    const answers = a.student_answers.filter(x => x.session_id === s.id).map(x => ({ question_id: x.question_id, answer_text: x.answer_text }));
    const out = { ...s, title: e.title, duration_minutes: e.duration_minutes, show_result: e.show_result, class_level: e.class_level };
    if (user.role !== 'admin' && !e.show_result) out.score = null;
    return { ...out, answers };
  });

  add('PUT', '/sessions/:id/answer', 'auth', ({ params, body, user }) => {
    if (user.role !== 'student') throw httpError(403, 'Hanya siswa yang dapat menjawab.');
    const id = asId(params.id), questionId = asId(body.question_id);
    if (!id || !questionId || typeof body.answer_text !== 'string' || body.answer_text.length > 10000) throw httpError(400, 'Data jawaban tidak valid.');
    const c = content();
    mutateActivity(a => {
      const s = a.exam_sessions.find(x => x.id === id);
      if (!s || s.student_id !== user.id || s.status !== 'in_progress') throw httpError(403, 'Sesi tidak aktif atau tidak memiliki akses.');
      const exam = c.exams.find(x => x.id === s.exam_id);
      if (!exam || Date.now() > new Date(s.started_at).getTime() + exam.duration_minutes * 60000) throw httpError(403, 'Waktu ujian telah habis. Silakan kumpulkan jawaban.');
      if (!c.exam_questions.some(x => x.exam_id === s.exam_id && x.question_id === questionId)) throw httpError(400, 'Soal tidak termasuk dalam ujian ini.');
      const row = a.student_answers.find(x => x.session_id === id && x.question_id === questionId);
      if (row) Object.assign(row, { answer_text: body.answer_text, updated_at: nowISO(), is_correct: null, points_awarded: 0 });
      else a.student_answers.push({ id: ++a.seq.answers, session_id: id, question_id: questionId, answer_text: body.answer_text, is_correct: null, points_awarded: 0, updated_at: nowISO() });
    });
    return { ok: true };
  });

  add('POST', '/sessions/:id/submit', 'auth', ({ params, user }) => {
    if (user.role !== 'student') throw httpError(403, 'Hanya siswa yang dapat mengumpulkan.');
    const id = asId(params.id);
    if (!id) throw httpError(400, 'Sesi tidak valid.');
    const c = content();
    return mutateActivity(a => {
      const s = a.exam_sessions.find(x => x.id === id);
      if (!s || s.student_id !== user.id) throw httpError(403, 'Tidak memiliki akses ke sesi ujian.');
      const exam = c.exams.find(x => x.id === s.exam_id);
      if (s.status === 'submitted') return { ok: true, already_submitted: true, score: exam?.show_result ? s.score : null, pending: s.score === null, manual_review: 0 };
      if (s.status !== 'in_progress') throw httpError(403, 'Sesi tidak aktif.');
      const answers = a.student_answers.filter(x => x.session_id === id);
      const total_questions = examQuestionCount(c, s.exam_id);
      s.status = 'submitted';
      s.submitted_at = nowISO();
      if (c.keys_stripped) {
        // Mode ujian: kunci jawaban tidak ada di perangkat siswa; guru menilai saat impor.
        s.score = null;
        return { ok: true, score: null, pending: true, manual_review: 0, total_questions };
      }
      const r = gradeSession(c, s.exam_id, answers);
      for (const ans of answers) Object.assign(ans, r.graded.get(ans.question_id) || { is_correct: null, points_awarded: 0 });
      s.score = r.score;
      return { ok: true, score: exam?.show_result ? r.score : null, pending: false, manual_review: r.manual, total_questions };
    });
  });

  // Berkas hasil yang dikirim siswa kepada guru.
  add('GET', '/sessions/:id/package', 'auth', ({ params, user }) => {
    const a = activity(), c = content();
    const s = a.exam_sessions.find(x => x.id === asId(params.id));
    if (!s) throw httpError(404, 'Sesi tidak ditemukan.');
    if (user.role !== 'admin' && s.student_id !== user.id) throw httpError(403, 'Tidak memiliki akses.');
    if (s.status !== 'submitted') throw httpError(400, 'Ujian belum dikumpulkan.');
    const exam = c.exams.find(x => x.id === s.exam_id), student = c.users.find(x => x.id === s.student_id);
    if (!exam || !student) throw httpError(404, 'Data ujian atau siswa tidak ditemukan.');
    const pkg = {
      format: 'arabic-cbt-result', version: 1, created_at: nowISO(), content_rev: c.rev,
      exam: { id: exam.id, title: exam.title },
      student: { id: student.id, username: student.username, full_name: student.full_name, class_level: student.class_level },
      session: { started_at: s.started_at, submitted_at: s.submitted_at, status: s.status },
      answers: a.student_answers.filter(x => x.session_id === s.id).map(x => ({ question_id: x.question_id, answer_text: x.answer_text })),
    };
    const stamp = (s.submitted_at || '').slice(0, 10);
    const safe = t => String(t).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
    return { filename: `hasil-${safe(student.username)}-${safe(exam.title)}-${stamp}.json`, package: pkg };
  });

  add('POST', '/results/import', 'admin', ({ body, user }) => {
    const c = content();
    requireKeys(c);
    const packages = Array.isArray(body.packages) ? body.packages : [];
    const overwrite = !!body.overwrite;
    if (!packages.length) throw httpError(400, 'Tidak ada berkas hasil yang dipilih.');
    const report = { imported: 0, skipped: 0, late: 0, errors: [] };
    mutateActivity(a => {
      packages.forEach((p, i) => {
        const label = `${p?.student?.username || '?'} / ${p?.exam?.title || '?'}`;
        const fail = msg => report.errors.push({ berkas: p?._source || `#${i + 1}`, siswa: label, pesan: msg });
        if (!p || p.format !== 'arabic-cbt-result' || p.version !== 1) return fail('Bukan berkas hasil Arabic CBT.');
        const student = c.users.find(u => u.role === 'student' && u.username === p.student?.username && u.id === p.student?.id);
        if (!student) return fail('Siswa tidak ditemukan pada data ini.');
        const exam = c.exams.find(e => e.id === p.exam?.id && e.title === p.exam?.title);
        if (!exam) return fail('Paket ujian tidak cocok (kemungkinan dari versi data berbeda).');
        if (exam.class_level !== student.class_level) return fail('Kelas siswa tidak sesuai dengan paket ujian.');
        const s = p.session || {};
        const started = new Date(s.started_at), submitted = new Date(s.submitted_at);
        if (s.status !== 'submitted' || Number.isNaN(started.getTime()) || Number.isNaN(submitted.getTime())) return fail('Ujian belum dikumpulkan atau waktu tidak valid.');
        if (!Array.isArray(p.answers)) return fail('Daftar jawaban tidak valid.');
        const allowed = new Set(c.exam_questions.filter(x => x.exam_id === exam.id).map(x => x.question_id));
        const answers = new Map();
        for (const ans of p.answers) {
          const qid = asId(ans?.question_id);
          if (qid && allowed.has(qid) && typeof ans.answer_text === 'string' && ans.answer_text.length <= 10000) answers.set(qid, { question_id: qid, answer_text: ans.answer_text });
        }
        let row = findSession(a, exam.id, student.id);
        if (row && row.status === 'submitted' && !overwrite) { report.skipped++; return; }
        const r = gradeSession(c, exam.id, [...answers.values()]);
        const late = submitted.getTime() - started.getTime() > exam.duration_minutes * 60000 + 120000;
        if (late) report.late++;
        if (!row) { row = { id: ++a.seq.sessions, exam_id: exam.id, student_id: student.id }; a.exam_sessions.push(row); }
        Object.assign(row, { started_at: started.toISOString(), submitted_at: submitted.toISOString(), status: 'submitted', score: r.score, manual_review: r.manual, late, imported: true });
        // Jawaban mentah tidak disimpan di perangkat guru (hemat ruang); nilai sudah dihitung.
        a.student_answers = a.student_answers.filter(x => x.session_id !== row.id);
        report.imported++;
      });
      a.audit_logs.push({ id: ++a.seq.audit, user_id: user.id, action: 'IMPORT_RESULTS', details: `${report.imported} masuk, ${report.skipped} dilewati, ${report.errors.length} gagal`, created_at: nowISO() });
    });
    return report;
  });

  // --- hasil ---
  add('GET', '/results', 'admin', ({ query }) => {
    const c = content(), a = activity();
    return a.exam_sessions.map(s => {
      const u = c.users.find(x => x.id === s.student_id), e = c.exams.find(x => x.id === s.exam_id);
      if (!u || !e) return null;
      return { session_id: s.id, score: s.score, status: s.status, started_at: s.started_at, submitted_at: s.submitted_at, late: !!s.late, manual_review: s.manual_review || 0, full_name: u.full_name, username: u.username, class_level: u.class_level, exam_title: e.title, semester: e.semester, academic_year: e.academic_year, exam_id: e.id };
    }).filter(r => r && (!query.class_level || r.class_level == query.class_level) && (!query.exam_id || r.exam_id == query.exam_id))
      .sort((x, y) => (y.submitted_at ? 1 : 0) - (x.submitted_at ? 1 : 0) || String(y.submitted_at).localeCompare(String(x.submitted_at)));
  });

  add('GET', '/results/mine', 'auth', ({ user }) => {
    if (user.role !== 'student') throw httpError(403, 'Khusus siswa.');
    const c = content();
    return activity().exam_sessions.filter(s => s.student_id === user.id).sort((x, y) => y.id - x.id).map(s => {
      const e = c.exams.find(x => x.id === s.exam_id) || {};
      return { session_id: s.id, score: e.show_result === 1 ? s.score : null, pending: s.status === 'submitted' && s.score === null, status: s.status, submitted_at: s.submitted_at, exam_title: e.title, semester: e.semester, academic_year: e.academic_year };
    });
  });

  // --- pengaturan sistem, penerbitan, cadangan ---
  add('GET', '/system', 'admin', () => {
    const c = content(), a = activity(), meta = readJSON(KEY_META) || {};
    return {
      settings: c.settings, rev: c.rev, has_draft: hasDraft(), keys_stripped: !!c.keys_stripped,
      published_rev: root.ACBT_DATA ? root.ACBT_DATA.rev : null, pending: hasDraft() && meta.exported_rev !== c.rev,
      counts: { students: c.users.filter(u => u.role === 'student').length, questions: c.questions.length, exams: c.exams.length, results: a.exam_sessions.filter(s => s.status === 'submitted').length },
    };
  });

  add('PUT', '/system/settings', 'admin', ({ body }) => {
    const offset = body.exam_utc_offset;
    if (offset !== undefined && !/^[-+]\d{2}:\d{2}$/.test(offset)) throw httpError(400, 'Zona waktu tidak valid.');
    mutateContent(c => {
      if (offset !== undefined) c.settings.exam_utc_offset = offset;
      if (body.include_answer_keys !== undefined) c.settings.include_answer_keys = !!body.include_answer_keys;
    });
    return { ok: true };
  });

  add('GET', '/export/data', 'admin', () => {
    const c = content();
    requireKeys(c);
    const out = clone(c);
    out.exported_at = nowISO();
    out.keys_stripped = !c.settings.include_answer_keys;
    if (out.keys_stripped) out.questions = out.questions.map(q => ({ ...q, answer_key: '', accepted_answers: '', explanation: '' }));
    const text = '/* Arabic CBT SMP - data publik hasil ekspor aplikasi. Jangan diedit manual. */\nwindow.ACBT_DATA = ' + JSON.stringify(out) + ';\n';
    writeJSON(KEY_META, { ...(readJSON(KEY_META) || {}), exported_rev: c.rev });
    return { filename: 'data.js', content: text, keys_included: !out.keys_stripped };
  });

  add('GET', '/export/backup', 'admin', () => {
    const text = JSON.stringify({ format: 'arabic-cbt-backup', version: 1, created_at: nowISO(), content: content(), activity: activity() });
    return { filename: `cadangan-arabic-cbt-${nowISO().slice(0, 10)}.json`, content: text };
  });

  add('POST', '/import/backup', 'admin', ({ body }) => {
    const b = body.backup;
    if (!b || b.format !== 'arabic-cbt-backup' || b.version !== 1 || !b.content || !b.activity) throw httpError(400, 'Bukan berkas cadangan Arabic CBT yang valid.');
    const c = normalizeContent(b.content);
    if (!c.users.some(u => u.role === 'admin')) throw httpError(400, 'Cadangan tidak memuat akun admin.');
    const a = normalizeActivity(b.activity);
    c.rev = (c.rev || 0) + 1;
    writeJSON(KEY_CONTENT, c);
    writeJSON(KEY_ACTIVITY, a);
    invalidate();
    clearAuth();
    return { ok: true, students: c.users.filter(u => u.role === 'student').length, questions: c.questions.length, results: a.exam_sessions.length };
  });

  add('POST', '/system/discard-draft', 'admin', () => {
    try { ls().removeItem(KEY_CONTENT); ls().removeItem(KEY_META); } catch { /* abaikan */ }
    invalidate();
    return { ok: true };
  });

  // ---------- CSV / Excel ----------
  function parseCSV(text) {
    text = String(text).replace(/^﻿/, '');
    const firstLine = text.split(/\r?\n/, 1)[0];
    const delim = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
    const rows = [];
    let row = [], cur = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; } else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delim) { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    if (!rows.length) return [];
    const header = rows.shift().map(h => h.trim());
    return rows.filter(r => r.some(v => String(v).trim() !== '')).map(r => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
  }

  function templateCSV() {
    const header = ['kelas', 'semester', 'materi', 'jenis_soal', 'pertanyaan_arab', 'terjemahan', 'pilihan_A', 'pilihan_B', 'pilihan_C', 'pilihan_D', 'kunci_jawaban', 'variasi_jawaban', 'pembahasan'];
    const example = ['7', 'Ganjil', 'التعارف', 'pilihan ganda', 'مَا اسْمُكَ؟', 'Siapa namamu?', 'اِسْمِي أَحْمَدُ', 'أَنَا فِي الْبَيْتِ', 'هَذَا كِتَابٌ', 'السَّاعَةُ وَاحِدَةٌ', 'A', '', 'Contoh format. Ganti dengan soal asli.'];
    const q = v => '"' + String(v).replace(/"/g, '""') + '"';
    return '﻿' + [header, example].map(r => r.map(q).join(',')).join('\r\n') + '\r\n';
  }

  function loadSheetJS() {
    if (root.XLSX) return Promise.resolve(root.XLSX);
    return new Promise((resolve, reject) => {
      const s = root.document.createElement('script');
      s.src = SHEETJS_URL;
      s.onload = () => resolve(root.XLSX);
      s.onerror = () => reject(httpError(400, 'Pustaka Excel tidak dapat dimuat (perlu internet). Simpan berkas sebagai CSV lalu impor ulang.'));
      root.document.head.appendChild(s);
    });
  }

  async function importQuestionsFile(file) {
    if (!file) throw httpError(400, 'Pilih berkas Excel terlebih dahulu.');
    if (!/\.(xlsx|xlsm|xls|csv)$/i.test(file.name)) throw httpError(400, 'Format berkas harus Excel atau CSV.');
    if (file.size > 5 * 1024 * 1024) throw httpError(400, 'Ukuran berkas maksimum 5 MB.');
    let rows;
    try {
      if (/\.csv$/i.test(file.name)) rows = parseCSV(await file.text());
      else {
        const XLSX = await loadSheetJS();
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        if (!wb.SheetNames.length) throw new Error('Sheet kosong');
        rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      }
    } catch (err) {
      if (err.status) throw err;
      throw httpError(400, 'Berkas tidak dapat dibaca. Gunakan template yang disediakan.');
    }
    return request('POST', '/questions/import', { rows });
  }

  // ---------- pintu masuk ----------
  async function request(method, url, body) {
    const [path, qs] = String(url).split('?');
    const query = Object.fromEntries(new URLSearchParams(qs || ''));
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(path);
      if (!m) continue;
      const user = currentUser();
      if (r.guard !== 'public' && !user) throw httpError(401, 'Silakan masuk terlebih dahulu.');
      if (r.guard === 'admin' && user.role !== 'admin') throw httpError(403, 'Akses hanya untuk admin/guru.');
      return r.fn({ params: m.groups || {}, query, body: body && typeof body === 'object' ? body : {}, user });
    }
    throw httpError(404, 'Endpoint tidak ditemukan.');
  }

  const Store = {
    request, importQuestionsFile, templateCSV, parseCSV, normalize, hashPassword, verifyPassword,
    _invalidate: invalidate, _setNow: fn => { nowFn = fn || (() => new Date()); },
  };
  root.Store = Store;
  if (typeof module !== 'undefined' && module.exports) module.exports = Store;
})(typeof globalThis !== 'undefined' ? globalThis : this);
