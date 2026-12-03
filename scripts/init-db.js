'use strict';
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('../src/db');

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL belum diatur. Gunakan database Neon khusus Arabic CBT.');
  const sql = fs.readFileSync(path.join(__dirname, '../sql/001_initial.sql'), 'utf8');
  await db.query(sql);
  await db.query('INSERT INTO academic_years(name,is_active) VALUES($1,1) ON CONFLICT (name) DO NOTHING', ['2026/2027']);
  const admin = await db.one("SELECT id FROM users WHERE role='admin' LIMIT 1");
  if (!admin && process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length >= 12) {
    const username = process.env.ADMIN_USERNAME || 'admin';
    const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
    await db.query('INSERT INTO users(username,password_hash,full_name,role) VALUES($1,$2,$3,$4)', [username, hash, 'Administrator', 'admin']);
    console.log('Akun administrator awal berhasil dibuat.');
  } else if (!admin) {
    console.log('Tabel berhasil dibuat. Belum ada admin: atur ADMIN_PASSWORD (minimal 12 karakter) lalu jalankan npm run db:init lagi.');
  } else {
    console.log('Skema siap. Admin sudah ada; password tidak diubah.');
  }
}
main().catch(e => { console.error('Gagal inisialisasi database:', e.message); process.exitCode = 1; }).finally(() => db.pool.end());
