// Logins: passwords, website sessions, ACARS API keys and staff permissions.
import { VA_NAME } from './brand.js';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { q, transaction } from './db.js';
import { PERMS, BASE_URL } from './config.js';
import { isFlightOps, isExec, isOwner } from './staff.js';
import { sendMail } from './mail.js';
import { checkCode } from './totp.js';
import { HttpError, bad, html, send, redirect } from './lib.js';

const SESSION_DAYS = 30;

export const randomToken = () => randomBytes(32).toString('hex');

// Passwords are never stored, logged or sent anywhere: only a salted scrypt hash goes in the database, so a leaked copy of
// it doesn't give away anyone's password. scrypt is slow and memory-hungry on purpose, which makes guessing offline costly.
// Stored as "s2:salt:hash" (cost N=2^14, r=8, p=5: OWASP's 16 MB scrypt setting). Older rows are "salt:hash" from Node's
// lighter default (p=1); they still log in, and are re-hashed at the stronger cost the next time that pilot logs in.
// Async scrypt runs on a worker thread: the hashing doesn't freeze every other request.
const scryptAsync = promisify(scrypt);
const STRONG = { N: 2 ** 14, r: 8, p: 5 };
const derive = (password, salt, legacy) => scryptAsync(password, salt, 64, legacy ? {} : STRONG);
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `s2:${salt}:${(await derive(password, salt)).toString('hex')}`;
}
export const NO_PASSWORD = 'none'; // accounts made with Discord or Google; password login always fails
// A hash from before the stronger cost: worth replacing (with hashPassword) once the pilot has typed the right password.
export const oldHash = (stored) => /^[a-f0-9]{32}:[a-f0-9]{128}$/.test(String(stored));
// No account, or one without a password (`stored` = NO_PASSWORD): hashed anyway and refused, so a login that fails
// takes as long either way and its timing can't tell anyone which emails have accounts.
export async function checkPassword(password, stored) {
  const legacy = oldHash(stored);
  const parts = String(stored).split(':');
  const [salt, hash] = legacy ? parts : parts[0] === 's2' ? parts.slice(1) : [];
  const tried = await derive(password, hash ? salt : 'no-password', legacy);
  return !!hash && timingSafeEqual(Buffer.from(hash, 'hex'), tried);
}

// How many ways this pilot can log in: password, Discord, Google, passkeys. Removing the last one would lock them out.
// Removes one with remove(tx), or refuses with `message`. The pilot's row is locked, so two removals at the same moment take turns.
export const removeLoginWay = async (userId, message, remove) => await transaction(async (tx) => {
  const user = await tx('SELECT pass, discord_id, google_id FROM users WHERE id = ? FOR UPDATE').get(userId);
  const ways = [user.pass !== NO_PASSWORD, user.discord_id, user.google_id].filter(Boolean).length
    + (await tx('SELECT COUNT(*) n FROM passkeys WHERE user_id = ?').get(userId)).n;
  if (ways < 2) bad(message);
  await remove(tx);
});

// ---------- password reset by email ----------
// Nobody, staff included, can set someone else's password: they get a link and choose it themselves.
export const sha256 = (text) => createHash('sha256').update(String(text)).digest('hex');
export const RESET_MINUTES = 60;

export async function sendPasswordReset(user) {
  if (user.reset_sent > Date.now() - 60e3) return; // at most one email a minute, so nobody can flood an inbox
  const token = randomToken();
  // Not if the email changed since `user` was read: the link would go to the old address.
  if (!(await q('UPDATE users SET reset_token = ?, reset_sent = ? WHERE id = ? AND email = ?').run(sha256(token), Date.now(), user.id, user.email)).changes) return;
  await sendMail(user.email, `Reset your ${VA_NAME} password`, `To choose a new ${VA_NAME} password, open this link within ${RESET_MINUTES} minutes:
${BASE_URL}/reset?token=${token}

If you didn't ask for this, ignore this email. Your password stays the same.`);
}

// ---------- login throttle ----------
// After 10 wrong passwords for one email within 15 minutes, refuse that email until the window ends.
// Keyed by email, not IP, so it can't be dodged by switching IPs or faking proxy headers.
// Stored in the login_failures table, so it survives restarts. server.js clears ended windows every minute.
const MAX_FAILURES = 10;
const LOCK_WINDOW = 15 * 60e3;
const throttleKey = (key) => (key.length > 254 ? sha256(key) : key); // "code:" plus a very long email doesn't fit the column

// Counts one try against `key` (an email, a code, or one network's hash budget) and says whether it may go ahead.
// Every try counts, right or wrong, before its check. The count and the check are one transaction, so tries sent at the
// same moment can't all pass before one of them has counted. loginSucceeded clears the count after a correct password or code.
export async function reserveTry(what, max = MAX_FAILURES) {
  const key = throttleKey(what), now = Date.now();
  await q('DELETE FROM login_failures WHERE email = ? AND `until` < ?').run(key, now); // an ended window starts again from 1
  return await transaction(async (tx) => {
    await tx(`INSERT INTO login_failures (email, count, \`until\`) VALUES (?, 1, ?) AS new
       ON DUPLICATE KEY UPDATE count = login_failures.count + 1`).run(key, now + LOCK_WINDOW);
    // FOR UPDATE: this count is the one this try made, and no other try can change it until this one ends.
    const row = await tx('SELECT count FROM login_failures WHERE email = ? FOR UPDATE').get(key);
    return row.count <= max;
  });
}
// Rows whose 15-minute window has ended (server.js runs this every minute).
export const expireLoginFailures = async (now = Date.now()) => (await q('DELETE FROM login_failures WHERE `until` < ?').run(now)).changes;
export const loginSucceeded = async (what) => await q('DELETE FROM login_failures WHERE email = ?').run(throttleKey(what));

// The visitor's IP address. Behind the host's proxy (see README) that's the last X-Forwarded-For entry, which the proxy adds;
// without a proxy anyone could write that header, so the per-network limits below need one.
export const clientIp = (req) => networkOf(String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress);

// What the limits count by: an IPv4 address, or the first half (/64) of an IPv6 one. One home gets a whole /64, so counting
// single IPv6 addresses would limit nobody. Anything that isn't an address is kept as it is, cut to fit the table.
export function networkOf(address) {
  const ip = String(address ?? '').replace(/^::ffff:(?=\d+\.)/i, ''); // IPv4 written as IPv6
  if (isIP(ip) !== 6) return ip.slice(0, 64);
  const [head, tail] = ip.split('%')[0].split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) while (groups.length < 4 && groups.length + (tail ? tail.split(':').length : 0) < 8) groups.push('0');
  const four = [...groups, ...(tail ? tail.split(':') : [])].slice(0, 4).map((g) => parseInt(g, 16).toString(16));
  return `${four.join(':')}::/64`;
}

// Password hashing for visitors, per network: scrypt is slow on purpose, and a login with a made-up email is hashed too
// (so its timing doesn't give away which emails have accounts). The per-email lock can't stop a stream of different
// made-up emails keeping the server busy, so log in, join and password reset share this budget per IP address.
// Every hash counts, right password or wrong; a busy home or office network won't come near it.
export const IP_HASHES = 100;
export const TOO_MANY_HERE = 'Too many attempts from your network. Try again in 15 minutes.';
// true, and one hash counted, if this visitor's network may run another password hash now; false once it has used its budget.
export async function hashAllowed(req) {
  return await reserveTry(`hash:${clientIp(req)}`, IP_HASHES);
}

// Requests anyone can send without logging in, that leave something behind: each network may make `max` of them in 15 minutes.
export async function limitHere(req, what, max = 100) {
  if (!await reserveTry(`${what}:${clientIp(req)}`, max)) throw new HttpError(429, TOO_MANY_HERE);
}

// ---------- website sessions (cookie "sid") ----------
// The browser holds the token; the sessions table holds only its sha256, like emailed codes and reset links.
// So a copy of the database is not a way in: nobody can turn a stored row back into a cookie.
// (db.js converted the tokens of sessions started before this.)

export const sessionToken = (req) => /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
// This browser's row in the sessions table (its `token` column), or null without a session cookie.
export const sessionId = (req) => {
  const token = sessionToken(req);
  return token ? sha256(token) : null;
};

// "; Secure" (cookie sent over https only) on an https site, or when this request itself came over https.
export const secureCookie = (req) => (BASE_URL.startsWith('https://') || req.socket.encrypted
  || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '');

// What a login still needs before it counts: 'email' (confirm with emailed code), '2fa' (app code),
// '2fa-setup' (staff must turn 2FA on), or null when done. Checked on every request, so it also
// catches sessions that were open before a pilot became staff.
export async function nextStep(user) {
  if (!user.email_verified) return 'email';
  if (user.totp_secret && !user.totp_ok) return '2fa';
  if (!user.totp_secret && !user.totp_ok && await isStaff(user)) return '2fa-setup'; // a passkey login already counts as 2FA
  return null;
}

// This browser's session, done or not: { user, step }, or null. `user.totp_ok` comes from the session.
export async function webLogin(req) {
  const id = sessionId(req);
  if (!id) return null;
  const user = await q(`SELECT u.*, s.totp_ok FROM sessions s JOIN users u ON u.id = s.user_id
                  WHERE s.token = ? AND s.expires > ? AND u.suspended = 0`).get(id, Date.now());
  if (user && isOwner(user)) user.admin = 1; // the owner is always a full admin, whatever the column says
  return user ? { user, step: await nextStep(user) } : null;
}

// ---------- ACARS app logins ----------
// "Log in" in the app (core/app-connect.js) gives each app its own token, never the pilot's API key. The app holds the token,
// the app_logins table only its sha256. It ends after APP_DAYS without use, when the pilot signs out (in the app or on the
// dashboard), or with the website sessions when the account is secured (password reset, 2FA reset, takeover).
export const APP_DAYS = 30;
const bearer = (req) => /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];

export async function startAppLogin(userId) {
  const token = randomToken(), now = Date.now();
  await q('DELETE FROM app_logins WHERE expires < ?').run(now);
  await q('INSERT INTO app_logins (token, user_id, created, last_used, expires) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(token), userId, now, now, now + APP_DAYS * 86400e3);
  return token;
}
export const endAppLogin = async (req) => await q('DELETE FROM app_logins WHERE token = ?').run(sha256(bearer(req)));
export async function endAppLogins(userId) {
  await q('DELETE FROM app_connect WHERE user_id = ?').run(userId); // first: an app whose code was typed but hasn't collected its login yet
  await q('DELETE FROM app_logins WHERE user_id = ?').run(userId);
}

// Checks a 2FA code and uses it up in one step, so the same code sent twice at the same moment works once.
export async function takeCode(user, code) {
  const step = checkCode(user.totp_secret, code, user.totp_last);
  return step !== null && (await q('UPDATE users SET totp_last = ? WHERE id = ? AND totp_secret = ? AND (totp_last IS NULL OR totp_last < ?)')
    .run(step, user.id, user.totp_secret, step)).changes > 0;
}

// The email's owner has just proved it's theirs, on an account that was never confirmed: someone else may have made it.
// Shuts every way in they could have left (the caller sets the password). An account changing its email is unconfirmed too, so an
// email alone never turns off a second factor: 2FA stays, and staff's passkeys (`staff`: isStaff, read before the transaction).
export async function closeOldWays(tx, userId, staff) {
  await tx(`UPDATE users SET discord_id = NULL, discord_perms = NULL, discord_roles = NULL, rank_id = NULL, google_id = NULL,
    reset_token = NULL, apikey = ? WHERE id = ?`).run(sha256(randomToken()), userId);
  for (const table of ['sessions', 'app_logins', 'app_connect', ...(staff ? [] : ['passkeys'])]) await tx(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
}

// The app sends "Authorization: Bearer <token>": an app login, or the pilot's API key (dashboard, for other clients).
export async function apiUser(req) {
  const key = bearer(req);
  if (!key) return null;
  const now = Date.now();
  const user = await q(`SELECT u.* FROM app_logins a JOIN users u ON u.id = a.user_id
                  WHERE a.token = ? AND a.expires > ? AND u.suspended = 0 AND u.email_verified IS NOT NULL`).get(sha256(key), now);
  if (user) {
    await q('UPDATE app_logins SET last_used = ?, expires = ? WHERE token = ?').run(now, now + APP_DAYS * 86400e3, sha256(key));
    return user;
  }
  return await q('SELECT * FROM users WHERE apikey = ? AND suspended = 0 AND email_verified IS NOT NULL').get(sha256(key)) ?? null;
}

// ---------- API keys ----------
// Like sessions and app logins, users.apikey holds only the sha256 of the key, so a leaked copy of the database can't be
// used to file flights as anyone. The pilot sees the key once, when it's made (POST /apikey); after that it can only be
// replaced, not shown. (db.js converted the keys stored before this.)
export async function newApiKey(userId) {
  const key = randomToken();
  await q('UPDATE users SET apikey = ? WHERE id = ?').run(sha256(key), userId);
  return key;
}

// Log the user in and send them to their dashboard.
// `strong`: the login itself was two-factor (a passkey), so no 2FA app code is asked. `json`: answer a fetch() call.
export async function startSession(req, res, userId, { afterOAuth = false, strong = false, json = false } = {}) {
  const token = randomToken();
  const maxAge = SESSION_DAYS * 86400;
  await q('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  await q('INSERT INTO sessions (token, user_id, expires, totp_ok) VALUES (?, ?, ?, ?)').run(sha256(token), userId, Date.now() + maxAge * 1000, strong ? 1 : 0);

  // SameSite=Strict is the CSRF defence: the browser never sends this cookie on cross-site form posts.
  const cookie = { 'set-cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureCookie(req)}` };

  // After returning from discord.com the browser won't send a Strict cookie on a redirect,
  // so hop through a tiny same-site page instead.
  if (afterOAuth) return send(res, 200, continuePage('/dashboard'), undefined, cookie);
  if (json) return send(res, 200, '{"ok":true}', 'application/json', cookie);
  redirect(res, '/dashboard', cookie);
}

// How long ago this browser logged in (a session lasts SESSION_DAYS from its login).
export async function sessionAge(req) {
  const s = await q('SELECT expires FROM sessions WHERE token = ?').get(sessionId(req));
  return s ? Date.now() - (s.expires - SESSION_DAYS * 86400e3) : Infinity;
}

// Account settings (API key, passkeys, deleting the account) ask for the password and 2FA code again, then stay open for 10 minutes.
export const UNLOCK_MS = 10 * 60e3;
export const unlockSession = async (req) => { await q('UPDATE sessions SET unlocked = ? WHERE token = ?').run(Date.now() + UNLOCK_MS, sessionId(req)); };
export const isUnlocked = async (req) => ((await q('SELECT unlocked FROM sessions WHERE token = ?').get(sessionId(req)))?.unlocked ?? 0) > Date.now();

export async function endSession(req, res) {
  const id = sessionId(req);
  if (id) await q('DELETE FROM sessions WHERE token = ?').run(id);
  redirect(res, '/', { 'set-cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
}

export const continuePage = (to) => html`<!doctype html><meta http-equiv="refresh" content="0;url=${to}"><a href="${to}">Continue</a>`.text;

// ---------- staff permissions ----------

// Everything this user may do in the admin panel: manual permissions + Discord-role permissions.
export async function permsOf(user) {
  if (!user) return new Set();
  const given = new Set(String(user.perms || '').split(',').filter(Boolean)); // set on the website only; Discord roles grant nothing
  const perms = user.admin || isOwner(user) || given.has('*') ? new Set(PERMS) : given;
  // Reviewing flights (and the review rules) belongs to Flight Operations only (staff.js): being in that department
  // gives it, and nothing else does, whatever the manual or Discord permissions say.
  if (await isFlightOps(user)) perms.add('pireps'); else perms.delete('pireps');
  return perms;
}

// Staff: any admin permission, or the CEO/DCEO position (staff.js). Staff must use 2FA.
export const isStaff = async (user) => (await permsOf(user)).size > 0 || await isExec(user);

export async function need(user, perm) {
  if (!(await permsOf(user)).has(perm)) throw new HttpError(403, 'You do not have permission for this.');
}
