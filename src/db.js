'use strict';
const { Pool } = require('pg');

// Gunakan DATABASE_URL Neon yang pooled (-pooler), simpan hanya di environment.
// JANGAN menempatkan URL database atau password di repository / browser.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 15000,
  allowExitOnIdle: true,
});
pool.on('error', err => console.error('Koneksi PostgreSQL idle terputus:', err.message));

async function query(sql, params = []) {
  return pool.query(sql, params);
}
async function one(sql, params = []) {
  const result = await query(sql, params);
  return result.rows[0] || null;
}
async function many(sql, params = []) {
  const result = await query(sql, params);
  return result.rows;
}
async function transaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tx = {
      query: (sql, params = []) => client.query(sql, params),
      one: async (sql, params = []) => (await client.query(sql, params)).rows[0] || null,
      many: async (sql, params = []) => (await client.query(sql, params)).rows,
    };
    const result = await callback(tx);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
module.exports = { pool, query, one, many, transaction };
