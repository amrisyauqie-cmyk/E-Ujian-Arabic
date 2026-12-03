-- Arabic CBT SMP: PostgreSQL / Neon, skema untuk instalasi BARU.
-- Aman diulang karena menggunakan IF NOT EXISTS. Jangan jalankan di database proyek lain.
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'student')),
  class_level INTEGER,
  student_number TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academic_years (
  id SERIAL PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS materials (
  id SERIAL PRIMARY KEY,
  class_level INTEGER NOT NULL CHECK(class_level BETWEEN 7 AND 9),
  semester TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS questions (
  id SERIAL PRIMARY KEY,
  class_level INTEGER NOT NULL CHECK(class_level BETWEEN 7 AND 9),
  semester TEXT NOT NULL DEFAULT 'Ganjil',
  material_id INTEGER REFERENCES materials(id) ON DELETE SET NULL,
  question_type TEXT NOT NULL CHECK (question_type IN ('pilihan_ganda', 'isian', 'benar_salah')),
  question_text TEXT NOT NULL,
  translation TEXT DEFAULT '',
  options_json TEXT DEFAULT '[]',
  answer_key TEXT NOT NULL DEFAULT '',
  accepted_answers TEXT DEFAULT '',
  explanation TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS exams (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  class_level INTEGER NOT NULL CHECK(class_level BETWEEN 7 AND 9),
  semester TEXT NOT NULL,
  academic_year TEXT NOT NULL DEFAULT '2026/2027',
  duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK(duration_minutes > 0),
  instructions TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','scheduled','active','archived')),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  shuffle_questions INTEGER NOT NULL DEFAULT 0 CHECK (shuffle_questions IN (0,1)),
  show_result INTEGER NOT NULL DEFAULT 1 CHECK (show_result IN (0,1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS exam_questions (
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  points DOUBLE PRECISION NOT NULL DEFAULT 1,
  PRIMARY KEY (exam_id, question_id)
);
CREATE TABLE IF NOT EXISTS exam_sessions (
  id SERIAL PRIMARY KEY,
  exam_id INTEGER NOT NULL REFERENCES exams(id),
  student_id INTEGER NOT NULL REFERENCES users(id),
  started_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','submitted')),
  score DOUBLE PRECISION,
  UNIQUE(exam_id, student_id)
);
CREATE TABLE IF NOT EXISTS student_answers (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  answer_text TEXT DEFAULT '',
  is_correct INTEGER CHECK(is_correct IN (0,1)),
  points_awarded DOUBLE PRECISION DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(session_id, question_id)
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Sesi autentikasi yang persisten pada Neon, bukan MemoryStore Express.
CREATE TABLE IF NOT EXISTS "session" (
  sid VARCHAR NOT NULL PRIMARY KEY,
  sess JSON NOT NULL,
  expire TIMESTAMP(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_expire ON "session" (expire);
CREATE INDEX IF NOT EXISTS idx_users_role_class ON users(role, class_level);
CREATE INDEX IF NOT EXISTS idx_questions_class_semester ON questions(class_level, semester, is_active);
CREATE INDEX IF NOT EXISTS idx_exams_class_status ON exams(class_level, status);
CREATE INDEX IF NOT EXISTS idx_exam_sessions_student ON exam_sessions(student_id);
CREATE INDEX IF NOT EXISTS idx_student_answers_session ON student_answers(session_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
