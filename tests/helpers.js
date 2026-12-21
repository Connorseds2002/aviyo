// Shared by the API and website tests: boots the real server on its own port and temp database,
// plus small helpers to post forms, call the API and finish the login steps like a pilot would.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { createHash } from 'node:crypto';
import { codeAt, stepNow } from '../core/totp.js';

// The tests' MySQL server (the same DB_* settings as the site). Every server gets a database of its own, dropped after the test.
export const TEST_DB = () => ({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD ?? '' });
const admin = async (sql) => {
  const c = await mysql.createConnection({ ...TEST_DB(), ssl: { rejectUnauthorized: false } });
  try { await c.query(sql); } finally { await c.end(); }
};
export const createTestDb = async (name) => await admin(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
const TEST_DB_ENV = () => ({ DB_HOST: TEST_DB().host, DB_PORT: String(TEST_DB().port), DB_USER: TEST_DB().user, DB_PASSWORD: TEST_DB().password });
// Reads and writes a test's database directly (what staff would do in phpMyAdmin). Calls are async: await them.
export const dbFor = (dbName) => {
  const query = async (sql, params = []) => {
    const c = await mysql.createConnection({ ...TEST_DB(), database: dbName, multipleStatements: true, ssl: { rejectUnauthorized: false } });
    try { return (await c.query(sql, params))[0]; } finally { await c.end(); }
  };
  return {
    prepare: (sql) => ({ run: (...p) => query(sql, p), get: async (...p) => (await query(sql, p))[0], all: (...p) => query(sql, p) }),
    exec: (sql) => query(sql),
    close: () => {},
  };
};
export const dropTestDb = async (name) => { try { await admin(`DROP DATABASE IF EXISTS \`${name}\``); } catch { /* already gone */ } };

// `env`: extra settings for this server, e.g. { BASE_URL: 'https://...' } to test an https site.
export function useServer(port, env = {}) {
  const base = `http://localhost:${port}`;
  const dir = mkdtempSync(join(tmpdir(), 'vqfa-'));
  // A database named by the caller is shared with other servers (split.test.js), and the caller drops it; otherwise this server owns one.
  const dbName = env.DB_NAME ?? `vqfa_t${port}_${randomBytes(4).toString('hex')}`;
  const ownsDb = !env.DB_NAME;
  let srv, log = ''; // log: server output, where emails go when SENDMAIL is unset

  // Started straight away; `ready` resolves once it listens. A test file's own setup hook must `await ready` first,
  // because node:test doesn't wait for one before() hook to finish before starting the next.
  const ready = (async () => {
    if (ownsDb) await createTestDb(dbName);
    return new Promise((ok, fail) => {
    srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: port, DB_NAME: dbName, ...TEST_DB_ENV(), BACKUP_DIR: join(dir, 'backups'), BASE_URL: '',
      DISCORD_PILOT_ROLE_ID: '111111111111111111', CONTACT_EMAIL: 'privacy@x.io', ...env } }); // no bot token: nothing reaches Discord
    srv.stderr.on('data', (d) => process.stderr.write(d));
    srv.stdout.on('data', (d) => { log += d; if (String(d).includes('listening')) ok(); });
    srv.on('exit', fail);
    });
  })();
  before(() => ready);
  // Wait for the server to exit before deleting its database: on Windows the file stays locked until then (EPERM otherwise).
  after(async () => {
    if (srv && srv.exitCode === null && srv.signalCode === null) await new Promise((done) => { srv.once('exit', done); srv.kill(); }); // still running
    if (ownsDb) await dropTestDb(dbName);
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const form = (path, data, cookie) => fetch(base + path, { method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie && { cookie }) }, body: new URLSearchParams(data) });
  const get = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  const page = async (path, cookie) => (await get(path, cookie)).text();
  const api = (path, key, body) => fetch(base + path, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const jpost = (path, body, cookie) => fetch(base + path, { method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/json', ...(cookie && { cookie }) }, body: JSON.stringify(body) });
  const sid = (res) => res.headers.get('set-cookie').split(';')[0];

  // Runs `action`, then returns the part of the email sent to `email` (printed to the server log) that matches `re`.
  async function mailed(email, re, action) {
    const start = log.length;
    await action();
    for (let i = 0; i < 100; i++) {
      const line = log.slice(start).split('\n').find((l) => l.startsWith(`[mail] to ${email}:`));
      if (line) return re.exec(line)[1];
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail(`nothing emailed to ${email}`);
  }
  // Runs `action`, then checks nothing was emailed to `email` within a moment (emails go out in the background).
  async function notMailed(email, action) {
    const start = log.length;
    const result = await action();
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(!log.slice(start).split('\n').some((l) => l.startsWith(`[mail] to ${email}:`)), `something was emailed to ${email}`);
    return result;
  }
  // Opens /verify (which emails a code) and returns the code.
  const emailCode = (cookie, email) => mailed(email, /code is (\d{6})/, () => get('/verify', cookie));
  // Joins and confirms the email. Returns the session cookie.
  const register = async (name, email) => {
    const cookie = sid(await form('/register', { name, email, password: 'password1', agree: 'on' }));
    assert.equal((await form('/verify', { code: await emailCode(cookie, email) }, cookie)).headers.get('location'), '/dashboard');
    return cookie;
  };
  // Turns on 2FA from the setup page, like a phone app would. Returns the secret.
  async function setup2fa(cookie) {
    await unlock(cookie); // choosing to turn 2FA on needs account settings opened first (forced staff setup does not)
    const secret = /name="secret" value="([A-Z2-7]{32})"/.exec(await page('/2fa/setup', cookie))[1];
    assert.equal((await form('/2fa/setup', { secret, code: codeAt(secret, stepNow()) }, cookie)).headers.get('location'), '/dashboard');
    return secret;
  }
  const unlock = async (cookie) => {
    const token = createHash('sha256').update(/sid=([a-f0-9]{64})/.exec(cookie)[1]).digest('hex');
    const c = await mysql.createConnection({ ...TEST_DB(), database: dbName, ssl: { rejectUnauthorized: false } });
    try { await c.query('UPDATE sessions SET unlocked = ? WHERE token = ?', [Date.now() + 600000, token]); } finally { await c.end(); }
    return true;
  };
  // Makes a new API key, as the dashboard button does, and returns it (it's shown only on that one page).
  // Account settings are locked until the password is typed again; the helper opens them straight in the database, so 2FA accounts need no code.
  const apiKey = async (cookie) => (await unlock(cookie)) && /id="apikey">([a-f0-9]{64})</.exec(await (await form('/apikey', {}, cookie)).text())[1];

  return { ready, base, dir, dbName, form, get, page, api, jpost, sid, mailed, notMailed, emailCode, register, setup2fa, apiKey, unlock };
}
