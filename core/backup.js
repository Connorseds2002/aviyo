// Database backups: a copy every day in BACKUP_DIR, plus a download for full admins. A backup is a plain SQL file that rebuilds
// every table and fills it, so it restores with the mysql command or phpMyAdmin's Import.
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { BACKUP_DIR } from './config.js';
import { pool, TABLE_NAMES } from './db.js';
import { logError } from './errors.js';

export { BACKUP_DIR };
const KEEP = 14; // daily copies to keep
const DAY = 86400e3;
// Logins, sessions and codes are never copied: a leaked or restored backup is no login.
const LEFT_OUT = new Set(['sessions', 'app_logins', 'app_connect', 'login_failures']);

// Changes a row before it is copied: API keys are replaced (only hashes are stored, so a restored site needs new keys) and the
// email codes and reset links are cleared. 2FA secrets stay, so 2FA still works after a restore.
const cleaned = (table, row) => (table === 'users' ? { ...row, apikey: randomBytes(32).toString('hex'), email_code: null, reset_token: null } : row);

// A consistent copy of the live database as SQL, written to `path`. Safe to take while the site is running. Every table is read in
// one transaction with a consistent snapshot, so a write made during the copy is either in all of it or in none of it. A dump is
// restored with foreign-key checks off, so a child row whose parent was missed would be left pointing at nothing.
export async function copyDatabase(path) {
  const lines = ['SET FOREIGN_KEY_CHECKS = 0;'];
  const conn = await pool.getConnection();
  let ok = false;
  try {
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
    for (const table of TABLE_NAMES) {
      const [[ddl]] = await conn.query(`SHOW CREATE TABLE \`${table}\``);
      lines.push(`DROP TABLE IF EXISTS \`${table}\`;`, `${ddl['Create Table']};`);
      if (LEFT_OUT.has(table)) continue;
      const [rows] = await conn.query(`SELECT * FROM \`${table}\``);
      for (const row of rows) {
        const data = cleaned(table, row);
        const columns = Object.keys(data).map((c) => `\`${c}\``).join(', ');
        const values = Object.values(data).map((v) => conn.escape(v)).join(', ');
        lines.push(`INSERT INTO \`${table}\` (${columns}) VALUES (${values});`);
      }
    }
    await conn.query('COMMIT');
    ok = true;
  } finally {
    // A connection that failed part way through its transaction is thrown away, never put back in the pool.
    if (ok) conn.release();
    else conn.destroy();
  }
  lines.push('SET FOREIGN_KEY_CHECKS = 1;');
  writeFileSync(path, `${lines.join('\n')}\n`, { mode: 0o600 });
}

const backups = () => readdirSync(BACKUP_DIR).filter((f) => /^vqfa-.*\.sql$/.test(f)).sort(); // names sort by date

export async function dailyBackup(now = Date.now()) {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const last = backups().at(-1);
  if (last && now - statSync(join(BACKUP_DIR, last)).mtimeMs < DAY) return null;
  const name = `vqfa-${new Date(now).toISOString().slice(0, 19).replaceAll(':', '-')}.sql`;
  const part = join(BACKUP_DIR, 'unfinished.part'); // named .sql only once complete, so a copy cut short (disk full) never counts as a backup
  await copyDatabase(part);
  renameSync(part, join(BACKUP_DIR, name));
  for (const old of backups().slice(0, -KEEP)) rmSync(join(BACKUP_DIR, old));
  return name;
}

// Checked hourly, so a restart never skips more than an hour of the schedule.
export function startBackups() {
  const run = async () => { try { await dailyBackup(); } catch (e) { logError(e, 'daily backup'); } };
  run();
  setInterval(run, 3600e3).unref();
}
