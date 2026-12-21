// "Log in" for the vQFA ACARS app without copying an API key, the way TV apps sign in:
//   1. The app asks for a code (POST /api/connect/start, api/connect.js) and shows it, e.g. "K7PQ-2DXA".
//   2. It opens /acars/connect in the browser (web/pages/members/acars-connect.js). The pilot logs in there however they
//      normally do (password, Discord, Google, passkey, 2FA) and types the code.
//   3. The app keeps asking (POST /api/connect/poll) until the code is approved, then receives the pilot's ACARS key.
// The pilot types the code; it's never in a link. So a link someone else sends can't connect their app to your account.
import { randomBytes } from 'node:crypto';
import { q } from './db.js';
import { HttpError } from './lib.js';
import { randomToken, sha256, reserveTry, startAppLogin } from './auth.js';

const MINUTES = 10;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 letters and digits, no look-alikes (0/O, 1/I)
// Waiting logins are in the database (app_connect), not memory: the app asks the API, the pilot types the code on the
// website, and those can be two processes (SERVE). Only a hash of the app's secret token is stored.

const newCode = () => [...randomBytes(8)].map((b, i) => (i === 4 ? '-' : '') + ALPHABET[b & 31]).join('');
const clean = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// A new code for an app. `ip` is the app's network: per IP, so one script can't fill the 1000 slots below and stop everyone logging in.
export async function startConnect(ip) {
  const lock = `connect-start:${ip}`;
  if (!await reserveTry(lock)) throw new HttpError(429, 'Too many login attempts from this network. Try again in 15 minutes.'); // every start counts
  await q('DELETE FROM app_connect WHERE expires < ?').run(Date.now());
  if ((await q('SELECT COUNT(*) AS n FROM app_connect').get()).n > 1000) throw new HttpError(503, 'Too many apps connecting right now. Try again in a minute.');
  const token = randomToken(), code = newCode();
  await q('INSERT INTO app_connect (token, code, expires) VALUES (?, ?, ?)').run(sha256(token), clean(code), Date.now() + MINUTES * 60e3);
  return { token, code, expiresIn: MINUTES * 60 };
}

// The app asking whether its code has been typed yet.
export async function pollConnect(token) {
  const hash = sha256(String(token || ''));
  const p = await q('SELECT user_id, expires FROM app_connect WHERE token = ?').get(hash);
  if (!p || p.expires < Date.now()) return { status: 'expired' };
  if (!p.user_id) return { status: 'waiting' };
  // Handed over once: only the poll that deletes the row gets the key.
  if (!(await q('DELETE FROM app_connect WHERE token = ? AND user_id IS NOT NULL').run(hash)).changes) return { status: 'expired' };
  const pilot = await q('SELECT name FROM users WHERE id = ? AND suspended = 0 AND email_verified IS NOT NULL').get(p.user_id);
  // A login of its own for this app (auth.js), not the pilot's API key: it expires unused and can be signed out alone.
  return pilot ? { status: 'connected', key: await startAppLogin(p.user_id), name: pilot.name } : { status: 'expired' };
}

// The pilot typed a code on the website. True if it matched a waiting app, which is now theirs.
export async function approveCode(userId, code) {
  const typed = clean(code);
  if (!typed) return false;
  return (await q(`UPDATE app_connect SET user_id = ? WHERE code = ? AND user_id IS NULL AND expires > ? LIMIT 1`).run(userId, typed, Date.now())).changes > 0;
}
