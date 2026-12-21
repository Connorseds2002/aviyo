// One-time copy of a SQLite database (vqfa.db, from before the MySQL switch) into the MySQL database set in DB_* (core/config.js).
// Usage:   node scripts/migrate-sqlite.mjs /path/to/vqfa.db --replace
// --replace is required: the MySQL database is emptied first, then filled table by table, and the row counts are checked at the end.
// Keep the SQLite file as it is until the MySQL site has been checked.
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const [file, flag] = process.argv.slice(2);
if (!file || !existsSync(file) || flag !== '--replace') {
  console.error('Usage: node scripts/migrate-sqlite.mjs <path to vqfa.db> --replace\nThis empties the MySQL database (DB_NAME) and fills it from the SQLite file.');
  process.exit(1);
}

// Loading the database module creates the MySQL tables the same way the site does (and seeds the staff structure, replaced below).
const { pool, q, TABLE_NAMES, hashOldSessions, hashOldApiKeys } = await import('../core/db.js');
const { DB } = await import('../core/config.js');
const src = new DatabaseSync(resolve(file), { readOnly: true });
const sqliteVersion = src.prepare('PRAGMA user_version').get().user_version; // 1 = sessions hashed, 2 = API keys hashed (see core/db.js)
const toMysql = (v) => (v === undefined ? null : v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v) : v);

console.log(`Copying ${resolve(file)} into MySQL database "${DB.name}" on ${DB.host}:${DB.port}`);
const conn = await pool.getConnection();
const counts = {};
await conn.query('SET FOREIGN_KEY_CHECKS = 0');
try {
  await conn.beginTransaction();
  for (const table of [...TABLE_NAMES].reverse()) await conn.query(`DELETE FROM \`${table}\``);
  for (const table of TABLE_NAMES) {
    const srcCols = src.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name); // empty if the old file has no such table
    const [dst] = await conn.query('SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table]);
    const cols = dst.map((c) => c.name).filter((c) => srcCols.includes(c));
    const rows = srcCols.length && cols.length ? src.prepare(`SELECT ${cols.map((c) => `"${c}"`).join(', ')} FROM "${table}"`).all() : [];
    for (let i = 0; i < rows.length; i += 500) {
      const values = rows.slice(i, i + 500).map((r) => cols.map((c) => toMysql(r[c])));
      await conn.query(`INSERT INTO \`${table}\` (${cols.map((c) => `\`${c}\``).join(', ')}) VALUES ?`, [values]);
    }
    counts[table] = rows.length;
  }
  // The one-off conversions already ran in the old file, so they are marked done; an older file runs them now (below).
  await conn.query("DELETE FROM settings WHERE `key` IN ('sessions_hashed', 'apikeys_hashed')");
  let flags = 0;
  if (sqliteVersion >= 1) { await conn.query("INSERT INTO settings (`key`, value) VALUES ('sessions_hashed', '1')"); flags++; }
  if (sqliteVersion >= 2) { await conn.query("INSERT INTO settings (`key`, value) VALUES ('apikeys_hashed', '1')"); flags++; }
  counts.settings += flags; // these rows came from the file's version number, not from its settings table
  await conn.commit();
} catch (e) {
  await conn.rollback();
  throw e;
} finally {
  await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  conn.release();
}
if (sqliteVersion < 1) console.log('Hashing session cookies (this file predates it)...', await hashOldSessions());
if (sqliteVersion < 2) console.log('Hashing API keys (this file predates it)...', await hashOldApiKeys());

// Every table must hold the same number of rows as in the file.
let bad = 0;
for (const table of TABLE_NAMES) {
  const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
  const ok = n === counts[table];
  if (!ok) bad++;
  if (counts[table] || n) console.log(`${ok ? 'ok  ' : 'BAD '} ${table}: ${n} rows${ok ? '' : ` (the file has ${counts[table]})`}`);
}
await pool.end();
if (bad) { console.error(`${bad} table(s) do not match. Check the messages above.`); process.exit(1); }
console.log('Done. The MySQL site holds the same rows as the SQLite file.');
