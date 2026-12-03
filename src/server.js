'use strict';
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const multer = require('multer');
const XLSX = require('xlsx');
const path = require('path');
const db = require('./db');

const app = express();
const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;
if (isProduction && (!process.env.DATABASE_URL || !process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32 || /^(GANTI|CHANGE|REPLACE)/i.test(process.env.SESSION_SECRET))) {
  throw new Error('Production memerlukan DATABASE_URL dan SESSION_SECRET (minimal 32 karakter).');
}
const secret = process.env.SESSION_SECRET || 'hanya-untuk-pengembangan-lokal-ganti-ini';
const localOffset = /^[-+]\d{2}:\d{2}$/.test(process.env.EXAM_UTC_OFFSET || '+07:00')
  ? (process.env.EXAM_UTC_OFFSET || '+07:00') : '+07:00';
const upload = multer({
  storage: multer.memoryStorage(), // Vercel filesystem tidak dipakai untuk upload.
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!/\.(xlsx|xlsm|xls|csv)$/i.test(file.originalname)) return cb(new Error('Format berkas harus Excel atau CSV.'));
    cb(null, true);
  },
});

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(session({
  store: new PgSession({ pool: db.pool, tableName: 'session', createTableIfMissing: false }),
  name: 'arabic_cbt_sid', secret, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProduction, maxAge: 8 * 60 * 60 * 1000 },
}));
app.use(express.static(path.join(__dirname, '..', 'public')));

// Proteksi tambahan untuk permintaan browser lintas situs (cookie + SameSite).
app.use('/api', (req, res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin')) {
    try {
      if (new URL(req.get('origin')).host !== req.get('host')) return res.status(403).json({ error: 'Asal permintaan tidak diizinkan.' });
    } catch { return res.status(403).json({ error: 'Asal permintaan tidak valid.' }); }
  }
  next();
});

const route = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);
const auth = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Silakan masuk terlebih dahulu.' });
const adminOnly = (req, res, next) => req.session.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Akses hanya untuk admin/guru.' });
const publicUser = u => ({ id: u.id, username: u.username, full_name: u.full_name, role: u.role, class_level: u.class_level, student_number: u.student_number });
const audit = (id, action, details = '') => db.query('INSERT INTO audit_logs(user_id,action,details) VALUES($1,$2,$3)', [id, action, details]);
const validClass = level => [7, 8, 9].includes(Number(level));
const asId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const parseOptions = q => ({ ...q, options: JSON.parse(q.options_json || '[]') });
function optionalExamDate(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text) && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(text)) throw Object.assign(new Error('Tanggal ujian tidak valid.'), { status: 400 });
  const parsed = new Date(`${text}${localOffset}`);
  if (Number.isNaN(parsed.getTime())) throw Object.assign(new Error('Tanggal ujian tidak valid.'), { status: 400 });
  return parsed.toISOString();
}
function normalize(v) {
  return String(v ?? '').trim().toLocaleLowerCase('id').replace(/[ًٌٍَُِّْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ');
}

app.get('/api/me', (req, res) => res.json({ user: req.session.user || null }));
app.post('/api/login', route(async (req, res) => {
  const { username, password } = req.body || {};
  const u = await db.one('SELECT * FROM users WHERE username=$1 AND is_active=1', [String(username || '').trim()]);
  if (!u || !(await bcrypt.compare(String(password || ''), u.password_hash))) return res.status(401).json({ error: 'Nama pengguna atau kata sandi tidak tepat.' });
  await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
  req.session.user = publicUser(u);
  await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
  await audit(u.id, 'LOGIN');
  res.json({ user: req.session.user });
}));
app.post('/api/logout', auth, route(async (req, res) => {
  await audit(req.session.user.id, 'LOGOUT');
  await new Promise((resolve, reject) => req.session.destroy(err => err ? reject(err) : resolve()));
  res.clearCookie('arabic_cbt_sid');
  res.json({ ok: true });
}));
app.post('/api/change-password', auth, route(async (req, res) => {
  const current = String(req.body?.current_password || '');
  const next = String(req.body?.new_password || '');
  if (next.length < 12) return res.status(400).json({ error: 'Kata sandi baru minimal 12 karakter.' });
  const u = await db.one('SELECT password_hash FROM users WHERE id=$1', [req.session.user.id]);
  if (!u || !(await bcrypt.compare(current, u.password_hash))) return res.status(403).json({ error: 'Kata sandi saat ini tidak tepat.' });
  await db.query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(next, 12), req.session.user.id]);
  await audit(req.session.user.id, 'CHANGE_PASSWORD');
  res.json({ ok: true });
}));

app.get('/api/dashboard', auth, route(async (req, res) => {
  if (req.session.user.role === 'admin') {
    const [students, questions, exams, activeExams, recent] = await Promise.all([
      db.one("SELECT COUNT(*)::int n FROM users WHERE role='student'"),
      db.one('SELECT COUNT(*)::int n FROM questions WHERE is_active=1'),
      db.one("SELECT COUNT(*)::int n FROM exams WHERE status!='archived'"),
      db.one("SELECT COUNT(*)::int n FROM exams WHERE status='active'"),
      db.many('SELECT e.*, (SELECT COUNT(*)::int FROM exam_questions eq WHERE eq.exam_id=e.id) question_count FROM exams e ORDER BY e.id DESC LIMIT 5'),
    ]);
    return res.json({ role: 'admin', students: students.n, questions: questions.n, exams: exams.n, activeExams: activeExams.n, recent });
  }
  const u = req.session.user;
  const [exams, history] = await Promise.all([
    db.many("SELECT e.*, (SELECT COUNT(*)::int FROM exam_questions eq WHERE eq.exam_id=e.id) question_count, (SELECT status FROM exam_sessions s WHERE s.exam_id=e.id AND s.student_id=$1) session_status FROM exams e WHERE e.class_level=$2 AND e.status IN ('scheduled','active') ORDER BY e.id DESC", [u.id, u.class_level]),
    db.many('SELECT s.id session_id, CASE WHEN e.show_result=1 THEN s.score ELSE NULL END score,s.status,s.submitted_at,e.title,e.semester,e.academic_year FROM exam_sessions s JOIN exams e ON e.id=s.exam_id WHERE s.student_id=$1 ORDER BY s.id DESC LIMIT 5', [u.id]),
  ]);
  res.json({ role: 'student', exams, history });
}));

app.get('/api/students', adminOnly, route(async (_req, res) => {
  res.json(await db.many("SELECT id,username,full_name,class_level,student_number,is_active,created_at FROM users WHERE role='student' ORDER BY class_level,full_name"));
}));
app.post('/api/students', adminOnly, route(async (req, res) => {
  const { username, password, full_name, class_level, student_number } = req.body || {};
  if (!username || String(password || '').length < 8 || !full_name || !validClass(class_level)) return res.status(400).json({ error: 'Nama pengguna, kata sandi minimal 8 karakter, nama lengkap, dan kelas VII/VIII/IX wajib diisi.' });
  try {
    const u = await db.one("INSERT INTO users(username,password_hash,full_name,role,class_level,student_number) VALUES($1,$2,$3,'student',$4,$5) RETURNING id", [String(username).trim(), await bcrypt.hash(password, 10), String(full_name).trim(), Number(class_level), student_number || '']);
    await audit(req.session.user.id, 'CREATE_STUDENT', String(username));
    res.json({ id: u.id, ok: true });
  } catch (err) {
    if (err.code === '23505' || err.code === '23514') return res.status(400).json({ error: 'Nama pengguna sudah digunakan atau data tidak valid.' });
    throw err;
  }
}));
app.patch('/api/students/:id/status', adminOnly, route(async (req, res) => {
  await db.query("UPDATE users SET is_active=$1 WHERE id=$2 AND role='student'", [req.body?.active ? 1 : 0, req.params.id]);
  res.json({ ok: true });
}));
app.post('/api/students/:id/reset-password', adminOnly, route(async (req, res) => {
  const pw = String(req.body?.password || '');
  if (pw.length < 8) return res.status(400).json({ error: 'Kata sandi minimal 8 karakter.' });
  await db.query("UPDATE users SET password_hash=$1 WHERE id=$2 AND role='student'", [await bcrypt.hash(pw, 10), req.params.id]);
  res.json({ ok: true });
}));

app.get('/api/materials', auth, route(async (req, res) => {
  const params = []; let sql = 'SELECT * FROM materials';
  if (req.session.user.role === 'student') { sql += ' WHERE class_level=$1'; params.push(req.session.user.class_level); }
  res.json(await db.many(sql + ' ORDER BY class_level,semester,title', params));
}));
app.post('/api/materials', adminOnly, route(async (req, res) => {
  const { class_level, semester, title, description } = req.body || {};
  if (!validClass(class_level) || !title) return res.status(400).json({ error: 'Kelas dan nama materi wajib diisi.' });
  const row = await db.one('INSERT INTO materials(class_level,semester,title,description) VALUES($1,$2,$3,$4) RETURNING id', [Number(class_level), semester || 'Ganjil', title, description || '']);
  res.json({ id: row.id });
}));
app.delete('/api/materials/:id', adminOnly, route(async (req, res) => {
  await db.query('DELETE FROM materials WHERE id=$1', [req.params.id]); res.json({ ok: true });
}));

app.get('/api/questions', adminOnly, route(async (req, res) => {
  const { class_level, semester, question_type } = req.query;
  let sql = 'SELECT q.*,m.title material_title FROM questions q LEFT JOIN materials m ON m.id=q.material_id WHERE 1=1';
  const p = [];
  if (class_level) { p.push(class_level); sql += ` AND q.class_level=$${p.length}`; }
  if (semester) { p.push(semester); sql += ` AND q.semester=$${p.length}`; }
  if (question_type) { p.push(question_type); sql += ` AND q.question_type=$${p.length}`; }
  res.json((await db.many(sql + ' ORDER BY q.class_level,q.id DESC', p)).map(parseOptions));
}));
app.post('/api/questions', adminOnly, route(async (req, res) => {
  const q = req.body || {};
  if (!validClass(q.class_level) || !q.question_text || !['pilihan_ganda', 'isian', 'benar_salah'].includes(q.question_type)) return res.status(400).json({ error: 'Kelas, pertanyaan, dan jenis soal wajib benar.' });
  const options = Array.isArray(q.options) ? q.options : [];
  if (q.question_type === 'pilihan_ganda' && options.length < 2) return res.status(400).json({ error: 'Pilihan ganda minimal memiliki dua pilihan.' });
  const row = await db.one('INSERT INTO questions(class_level,semester,material_id,question_type,question_text,translation,options_json,answer_key,accepted_answers,explanation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id', [Number(q.class_level), q.semester || 'Ganjil', asId(q.material_id), q.question_type, q.question_text, q.translation || '', JSON.stringify(options), q.answer_key || '', q.accepted_answers || '', q.explanation || '']);
  await audit(req.session.user.id, 'CREATE_QUESTION', String(row.id));
  res.json({ id: row.id });
}));
app.put('/api/questions/:id', adminOnly, route(async (req, res) => {
  const q = req.body || {};
  if (!validClass(q.class_level) || !['pilihan_ganda', 'isian', 'benar_salah'].includes(q.question_type) || !q.question_text) return res.status(400).json({ error: 'Data soal tidak valid.' });
  await db.query('UPDATE questions SET class_level=$1,semester=$2,material_id=$3,question_type=$4,question_text=$5,translation=$6,options_json=$7,answer_key=$8,accepted_answers=$9,explanation=$10,updated_at=now() WHERE id=$11', [Number(q.class_level), q.semester, asId(q.material_id), q.question_type, q.question_text, q.translation || '', JSON.stringify(q.options || []), q.answer_key || '', q.accepted_answers || '', q.explanation || '', req.params.id]);
  res.json({ ok: true });
}));
app.patch('/api/questions/:id/archive', adminOnly, route(async (req, res) => {
  await db.query('UPDATE questions SET is_active=0,updated_at=now() WHERE id=$1', [req.params.id]); res.json({ ok: true });
}));
app.post('/api/questions/import', adminOnly, upload.single('file'), route(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Pilih berkas Excel terlebih dahulu.' });
  let rows;
  try {
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    if (!wb.SheetNames.length) throw new Error('Sheet kosong');
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  } catch { return res.status(400).json({ error: 'Berkas tidak dapat dibaca. Gunakan template Excel yang disediakan.' }); }
  if (rows.length > 5000) return res.status(400).json({ error: 'Maksimal 5.000 baris per impor.' });
  let imported = 0; const errors = [];
  await db.transaction(async tx => {
    for (const [i, r] of rows.entries()) {
      const kelas = Number(r.kelas || r.class_level);
      const jenis = String(r.jenis_soal || r.question_type || '').toLowerCase();
      const type = { 'pilihan ganda': 'pilihan_ganda', pilihan_ganda: 'pilihan_ganda', 'isian singkat': 'isian', isian: 'isian', 'benar/salah': 'benar_salah', benar_salah: 'benar_salah' }[jenis];
      const questionText = String(r.pertanyaan_arab || r.question_text || '').trim();
      const answerKey = String(r.kunci_jawaban || r.answer_key || '').trim();
      if (!validClass(kelas) || !type || !questionText || !answerKey) {
        errors.push({ baris: i + 2, pesan: 'Kelas, jenis soal, pertanyaan, atau kunci jawaban tidak valid.' }); continue;
      }
      const options = [];
      for (const letter of ['A', 'B', 'C', 'D', 'E']) if (r[`pilihan_${letter}`] || r[`pilihan ${letter}`]) options.push({ label: letter, text: String(r[`pilihan_${letter}`] || r[`pilihan ${letter}`]) });
      await tx.query('INSERT INTO questions(class_level,semester,question_type,question_text,translation,options_json,answer_key,accepted_answers,explanation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [kelas, String(r.semester || 'Ganjil'), type, questionText, String(r.terjemahan || ''), JSON.stringify(options), answerKey, String(r.variasi_jawaban || ''), String(r.pembahasan || '')]);
      imported++;
    }
  });
  res.json({ imported, errors });
}));

app.get('/api/exams', auth, route(async (req, res) => {
  let sql = 'SELECT e.*,COUNT(eq.question_id)::int question_count FROM exams e LEFT JOIN exam_questions eq ON eq.exam_id=e.id';
  const p = [];
  if (req.session.user.role === 'student') { sql += " WHERE e.class_level=$1 AND e.status IN ('scheduled','active')"; p.push(req.session.user.class_level); }
  res.json(await db.many(sql + ' GROUP BY e.id ORDER BY e.id DESC', p));
}));
app.post('/api/exams', adminOnly, route(async (req, res) => {
  const e = req.body || {};
  if (!e.title || !validClass(e.class_level)) return res.status(400).json({ error: 'Judul ujian dan kelas wajib diisi.' });
  const ids = Array.isArray(e.question_ids) ? e.question_ids.map(asId) : [];
  if (ids.length > 1000 || ids.some(x => x === null) || ids.length !== new Set(ids).size) return res.status(400).json({ error: 'Pilihan soal tidak valid atau berulang.' });
  const start = optionalExamDate(e.starts_at), end = optionalExamDate(e.ends_at);
  if (start && end && end <= start) return res.status(400).json({ error: 'Waktu selesai harus setelah waktu mulai.' });
  if (!['draft', 'scheduled', 'active', 'archived'].includes(e.status || 'draft')) return res.status(400).json({ error: 'Status ujian tidak valid.' });
  const id = await db.transaction(async tx => {
    if (ids.length) {
      const count = await tx.one('SELECT COUNT(*)::int n FROM questions WHERE id=ANY($1::int[]) AND class_level=$2 AND is_active=1', [ids, Number(e.class_level)]);
      if (count.n !== ids.length) throw Object.assign(new Error('Pastikan semua soal aktif dan berasal dari kelas yang dipilih.'), { status: 400 });
    }
    const row = await tx.one('INSERT INTO exams(title,class_level,semester,academic_year,duration_minutes,instructions,status,starts_at,ends_at,shuffle_questions,show_result) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id', [e.title, Number(e.class_level), e.semester || 'Ganjil', e.academic_year || '2026/2027', Number(e.duration_minutes) || 60, e.instructions || '', e.status || 'draft', start, end, e.shuffle_questions ? 1 : 0, e.show_result === false ? 0 : 1]);
    for (const [i, questionId] of ids.entries()) await tx.query('INSERT INTO exam_questions(exam_id,question_id,sort_order,points) VALUES($1,$2,$3,$4)', [row.id, questionId, i + 1, Number(e.points) || 1]);
    return row.id;
  });
  res.json({ id });
}));
app.get('/api/exams/:id', auth, route(async (req, res) => {
  const exam = await db.one('SELECT * FROM exams WHERE id=$1', [req.params.id]);
  if (!exam) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });
  if (req.session.user.role === 'student' && (exam.class_level !== req.session.user.class_level || !['scheduled', 'active'].includes(exam.status))) return res.status(403).json({ error: 'Ujian ini tidak tersedia untuk akun Anda.' });
  const questions = (await db.many('SELECT q.id,q.class_level,q.question_type,q.question_text,q.translation,q.options_json,eq.sort_order,eq.points FROM exam_questions eq JOIN questions q ON q.id=eq.question_id WHERE eq.exam_id=$1 ORDER BY eq.sort_order', [exam.id])).map(parseOptions);
  res.json({ ...exam, questions });
}));
app.put('/api/exams/:id/status', adminOnly, route(async (req, res) => {
  if (!['draft', 'scheduled', 'active', 'archived'].includes(req.body?.status)) return res.status(400).json({ error: 'Status tidak valid.' });
  await db.query('UPDATE exams SET status=$1 WHERE id=$2', [req.body.status, req.params.id]); res.json({ ok: true });
}));
app.delete('/api/exams/:id', adminOnly, route(async (req, res) => {
  const used = await db.one('SELECT COUNT(*)::int n FROM exam_sessions WHERE exam_id=$1', [req.params.id]);
  if (used.n) return res.status(400).json({ error: 'Ujian sudah memiliki riwayat pengerjaan. Arsipkan ujian, jangan hapus.' });
  await db.query('DELETE FROM exams WHERE id=$1', [req.params.id]); res.json({ ok: true });
}));

app.post('/api/exams/:id/start', auth, route(async (req, res) => {
  if (req.session.user.role !== 'student') return res.status(403).json({ error: 'Hanya siswa yang dapat memulai ujian.' });
  const exam = await db.one('SELECT * FROM exams WHERE id=$1', [req.params.id]);
  if (!exam || exam.class_level !== req.session.user.class_level || !['active', 'scheduled'].includes(exam.status)) return res.status(403).json({ error: 'Ujian tidak tersedia untuk akun atau kelas Anda.' });
  const now = new Date();
  if (exam.starts_at && now < new Date(exam.starts_at)) return res.status(403).json({ error: 'Ujian belum dimulai.' });
  if (exam.ends_at && now > new Date(exam.ends_at)) return res.status(403).json({ error: 'Jadwal ujian telah berakhir.' });
  const sessionRow = await db.one(`INSERT INTO exam_sessions(exam_id,student_id,started_at) VALUES($1,$2,now()) ON CONFLICT(exam_id,student_id) DO UPDATE SET exam_id=EXCLUDED.exam_id RETURNING id, started_at, status`, [exam.id, req.session.user.id]);
  if (sessionRow.status === 'submitted') return res.status(400).json({ error: 'Ujian ini sudah dikumpulkan.' });
  res.json({ session_id: sessionRow.id, started_at: sessionRow.started_at, deadline: new Date(new Date(sessionRow.started_at).getTime() + exam.duration_minutes * 60000).toISOString() });
}));
app.get('/api/sessions/:id', auth, route(async (req, res) => {
  const s = await db.one('SELECT s.*,e.title,e.duration_minutes,e.show_result,e.class_level FROM exam_sessions s JOIN exams e ON e.id=s.exam_id WHERE s.id=$1', [req.params.id]);
  if (!s) return res.status(404).json({ error: 'Sesi tidak ditemukan.' });
  if (req.session.user.role !== 'admin' && s.student_id !== req.session.user.id) return res.status(403).json({ error: 'Tidak memiliki akses.' });
  const answers = await db.many('SELECT question_id,answer_text FROM student_answers WHERE session_id=$1', [s.id]);
  if (req.session.user.role !== 'admin' && !s.show_result) s.score = null;
  res.json({ ...s, answers });
}));
app.put('/api/sessions/:id/answer', auth, route(async (req, res) => {
  if (req.session.user.role !== 'student') return res.status(403).json({ error: 'Hanya siswa yang dapat menjawab.' });
  const id = asId(req.params.id), questionId = asId(req.body?.question_id);
  if (!id || !questionId || typeof req.body?.answer_text !== 'string' || req.body.answer_text.length > 10000) return res.status(400).json({ error: 'Data jawaban tidak valid.' });
  await db.transaction(async tx => {
    // Kunci sesi: autosave tidak bisa menyusul submit dan menimpa nilai.
    const s = await tx.one('SELECT s.*,e.duration_minutes FROM exam_sessions s JOIN exams e ON e.id=s.exam_id WHERE s.id=$1 FOR UPDATE OF s', [id]);
    if (!s || s.student_id !== req.session.user.id || s.status !== 'in_progress') throw Object.assign(new Error('Sesi tidak aktif atau tidak memiliki akses.'), { status: 403 });
    if (Date.now() > new Date(s.started_at).getTime() + s.duration_minutes * 60000) throw Object.assign(new Error('Waktu ujian telah habis. Silakan kumpulkan jawaban.'), { status: 403 });
    const allowed = await tx.one('SELECT 1 AS found FROM exam_questions WHERE exam_id=$1 AND question_id=$2', [s.exam_id, questionId]);
    if (!allowed) throw Object.assign(new Error('Soal tidak termasuk dalam ujian ini.'), { status: 400 });
    await tx.query(`INSERT INTO student_answers(session_id,question_id,answer_text,updated_at) VALUES($1,$2,$3,now())
      ON CONFLICT(session_id,question_id) DO UPDATE SET answer_text=excluded.answer_text,updated_at=now(),is_correct=NULL,points_awarded=0`, [id, questionId, req.body.answer_text]);
  });
  res.json({ ok: true });
}));
app.post('/api/sessions/:id/submit', auth, route(async (req, res) => {
  if (req.session.user.role !== 'student') return res.status(403).json({ error: 'Hanya siswa yang dapat mengumpulkan.' });
  const id = asId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Sesi tidak valid.' });
  const result = await db.transaction(async tx => {
    const s = await tx.one('SELECT * FROM exam_sessions WHERE id=$1 FOR UPDATE', [id]);
    if (!s || s.student_id !== req.session.user.id) throw Object.assign(new Error('Tidak memiliki akses ke sesi ujian.'), { status: 403 });
    if (s.status === 'submitted') { const exam = await tx.one('SELECT show_result FROM exams WHERE id=$1', [s.exam_id]); return { ok: true, already_submitted: true, score: exam?.show_result ? s.score : null, manual_review: 0 }; }
    if (s.status !== 'in_progress') throw Object.assign(new Error('Sesi tidak aktif.'), { status: 403 });
    const questions = await tx.many('SELECT q.*,eq.points FROM exam_questions eq JOIN questions q ON q.id=eq.question_id WHERE eq.exam_id=$1', [s.exam_id]);
    const answers = await tx.many('SELECT * FROM student_answers WHERE session_id=$1', [id]);
    const byId = new Map(answers.map(a => [a.question_id, a]));
    let total = 0, earned = 0, manual = 0;
    for (const q of questions) {
      const max = Number(q.points) || 1;
      total += max;
      const a = byId.get(q.id);
      if (!a || !String(a.answer_text || '').trim()) continue;
      const given = normalize(a.answer_text);
      const graded = !(q.question_type === 'isian' && !String(q.accepted_answers || '').trim());
      if (!graded) manual++;
      const keys = [q.answer_key, ...String(q.accepted_answers || '').split('|')].map(normalize);
      const correct = graded && keys.includes(given);
      const points = correct ? max : 0;
      earned += points;
      await tx.query('UPDATE student_answers SET is_correct=$1,points_awarded=$2 WHERE id=$3', [graded ? (correct ? 1 : 0) : null, points, a.id]);
    }
    const score = total ? Math.round(earned / total * 10000) / 100 : 0;
    await tx.query("UPDATE exam_sessions SET status='submitted',submitted_at=now(),score=$1 WHERE id=$2", [score, id]);
    const exam = await tx.one('SELECT show_result FROM exams WHERE id=$1', [s.exam_id]);
    return { ok: true, score: exam?.show_result ? score : null, manual_review: manual, total_questions: questions.length };
  });
  res.json(result);
}));

app.get('/api/results', adminOnly, route(async (req, res) => {
  const { class_level, exam_id } = req.query;
  let sql = 'SELECT s.id session_id,s.score,s.status,s.started_at,s.submitted_at,u.full_name,u.username,u.class_level,e.title exam_title,e.semester,e.academic_year FROM exam_sessions s JOIN users u ON u.id=s.student_id JOIN exams e ON e.id=s.exam_id WHERE 1=1';
  const p = [];
  if (class_level) { p.push(class_level); sql += ` AND u.class_level=$${p.length}`; }
  if (exam_id) { p.push(exam_id); sql += ` AND e.id=$${p.length}`; }
  res.json(await db.many(sql + ' ORDER BY s.submitted_at DESC NULLS LAST', p));
}));
app.get('/api/results/mine', auth, route(async (req, res) => {
  if (req.session.user.role !== 'student') return res.status(403).json({ error: 'Khusus siswa.' });
  res.json(await db.many('SELECT s.id session_id,CASE WHEN e.show_result=1 THEN s.score ELSE NULL END score,s.status,s.submitted_at,e.title exam_title,e.semester,e.academic_year FROM exam_sessions s JOIN exams e ON e.id=s.exam_id WHERE s.student_id=$1 ORDER BY s.id DESC', [req.session.user.id]));
}));
app.get('/api/template-soal', route(async (_req, res) => {
  const rows = [{ kelas: 7, semester: 'Ganjil', materi: 'التعارف', jenis_soal: 'pilihan ganda', pertanyaan_arab: 'مَا اسْمُكَ؟', terjemahan: 'Siapa namamu?', pilihan_A: 'اِسْمِي أَحْمَدُ', pilihan_B: 'أَنَا فِي الْبَيْتِ', pilihan_C: 'هَذَا كِتَابٌ', pilihan_D: 'السَّاعَةُ وَاحِدَةٌ', kunci_jawaban: 'A', variasi_jawaban: '', pembahasan: 'Contoh format. Ganti dengan soal asli.' }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Bank Soal');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', 'attachment; filename="template-bank-soal-arabic-cbt.xlsx"');
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(buffer);
}));
app.get('/api/health', route(async (_req, res) => {
  await db.one('SELECT 1 AS connected');
  res.json({ ok: true, app: 'Arabic CBT SMP', database: 'PostgreSQL' });
}));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.use((err, _req, res, _next) => {
  const status = Number(err.status || err.statusCode) || (err instanceof multer.MulterError || /Format berkas/.test(err.message) ? 400 : 500);
  if (status >= 500) console.error('Kesalahan server:', err.message);
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: status < 500 ? err.message : 'Kesalahan server. Silakan coba kembali.' });
});

if (require.main === module) app.listen(PORT, () => console.log(`Arabic CBT SMP berjalan di http://localhost:${PORT}`));
module.exports = app; // Vercel mendeteksi src/server.js sebagai entry point Express.
