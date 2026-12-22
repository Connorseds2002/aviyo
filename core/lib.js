// Small helpers used everywhere: errors, safe HTML, input checks, and sending responses.
import http from 'node:http';

// ---------- errors ----------

// Throw one of these to show the visitor an error page (or a JSON error on the API).
export class HttpError extends Error {
  constructor(status, message) {
    super(message || http.STATUS_CODES[status]);
    this.status = status;
  }
}

// Reject bad input with a message the visitor can act on.
export function bad(message) {
  throw new HttpError(400, message);
}

// Return the row, or show "not found" if there isn't one.
export function found(row, message) {
  if (!row) throw new HttpError(404, message);
  return row;
}

export const EMAIL_TAKEN = 'That email is already used by another pilot.';

// Turn database "constraint failed" errors (duplicates, rows still in use) into a friendly 400.
// Runs a database change. A duplicate, or a row another one still uses, becomes a message for the visitor. MySQL names these
// ER_DUP_ENTRY (a duplicate) and ER_ROW_IS_REFERENCED / ER_NO_REFERENCED_ROW (a foreign key), the same as SQLite's "constraint" errors.
const CONSTRAINT_CODES = new Set(['ER_DUP_ENTRY', 'ER_ROW_IS_REFERENCED', 'ER_ROW_IS_REFERENCED_2', 'ER_NO_REFERENCED_ROW', 'ER_NO_REFERENCED_ROW_2']);
export async function sqlSafe(fn, message = 'That already exists, or it is still in use (e.g. a route with bookings: hide it instead).') {
  try {
    return await fn();
  } catch (e) {
    if (/constraint/i.test(e.message) || CONSTRAINT_CODES.has(e.code)) bad(message);
    throw e;
  }
}

// ---------- safe HTML ----------
// Pages are written as html`<p>${value}</p>`. Every ${value} is escaped, so text a pilot typed
// can never inject HTML. Already-built html`...` is marked Raw and passed through untouched.

export class Raw {
  constructor(text) { this.text = text; }
}
const escape = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const toHtml = (v) => (v instanceof Raw ? v.text : Array.isArray(v) ? v.map(toHtml).join('') : escape(v));
export const html = (strings, ...values) => new Raw(strings.reduce((out, s, i) => out + toHtml(values[i - 1]) + s));

// ---------- input checks (return the clean value, or null / an error) ----------

// ' yssy' -> 'YSSY'; anything that isn't 4 letters -> null
export function icao(value) {
  const s = String(value ?? '').trim().toUpperCase();
  return /^[A-Z]{4}$/.test(s) ? s : null;
}

// A number between min and max, else null. Blank is null, not 0.
export function num(value, min, max) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

// A database row id from a form field.
export const toId = (value) => num(value, 1, 1e12);

// VATSIM CID / IVAO VID: digits, or blank for "not set".
export function networkId(value) {
  const s = String(value ?? '').trim();
  if (!/^\d{0,10}$/.test(s)) bad('Network IDs must be digits only');
  return s || null;
}

// Optional http(s) link. Other schemes (javascript: etc.) are refused because links are shown to other users.
export function httpUrl(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (!/^https?:\/\/\S+$/.test(s)) bad('Links must start with http:// or https://');
  return s.slice(0, 500);
}

// One plain address, checked against an allowlist: the same pattern browsers use for <input type="email">
// (web/assets/site.js checks it too, when the visitor leaves the field). Spaces, quotes, commas, semicolons, brackets,
// backslashes, control characters and non-ASCII are all refused, so nothing but a real address reaches sendmail or the
// database (every query is parameterised anyway: see tests/sql-names.test.js). The domain needs a dot, e.g. "x.io".
export const EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const isEmail = (s) => typeof s === 'string' && s.length <= 254 && EMAIL_PATTERN.test(s);

// Passwords: at least 8 characters, at most 256 (anything longer is refused before hashing, so nobody can send a
// megabyte "password" to keep scrypt busy). Any characters are allowed: a password is only ever hashed, never put in
// SQL or a page, so quotes or SQL in it are just characters of the password.
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 256;
export const passwordError = (p) => (p.length < PASSWORD_MIN ? `Password must be at least ${PASSWORD_MIN} characters.`
  : p.length > PASSWORD_MAX ? `Password must be at most ${PASSWORD_MAX} characters.` : null);

// Great-circle distance in nautical miles.
export function nmBetween(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180, a = Math.sin(((lat2 - lat1) * r) / 2) ** 2
    + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(a));
}

// 1763389200000 -> "2025-11-17 14:20Z"
// > 0 if version a is newer than b ("1.10.0" > "1.9.2"). A letter at the end counts last: 0.0.1 < 0.0.1A < 0.0.1B < 0.0.2. Same rule as the app's Checks.CompareVersions.
export function compareVersions(a, b) {
  const x = String(a).split('.'), y = String(b).split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0);
    if (d) return Math.sign(d);
  }
  const letter = (v) => (/[a-z]$/i.exec(v)?.[0].toUpperCase().charCodeAt(0) ?? 0);
  return Math.sign(letter(a) - letter(b));
}

export const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';

// ---------- requests and responses ----------

export function send(res, status, body, type = 'text/html; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'content-type': type, ...headers });
  res.end(body);
}
export const json = (res, data, status = 200) => send(res, status, JSON.stringify(data), 'application/json');
export function redirect(res, to, headers = {}) {
  res.writeHead(303, { location: to, ...headers });
  res.end();
}

// Read a POST body: JSON from the ACARS app, a normal HTML form, or a form with a file in it. Capped at 1 MB.
export async function readBody(req) {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1e6) throw new HttpError(413, 'That is too large to send (the limit is 1 MB).');
      chunks.push(chunk);
    }
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(400, 'The connection closed before everything was sent.'); // the visitor went away: not our error
  }
  const raw = Buffer.concat(chunks);
  const type = req.headers['content-type'] || '';
  if (/^multipart\/form-data/i.test(type)) return parseMultipart(raw, type);
  const text = raw.toString();
  if (!type.includes('json')) return Object.fromEntries(new URLSearchParams(text));
  let data;
  try {
    // A field that is an object with its own toString or valueOf would make String(field) throw.
    data = JSON.parse(text || '{}', (key, value) => (key === 'toString' || key === 'valueOf' ? undefined : value));
  } catch { /* not JSON: refused below */ }
  if (!data || typeof data !== 'object' || Array.isArray(data)) bad('Invalid JSON');
  return data;
}

// A form with a file ("multipart/form-data", e.g. the logo in Admin > Partners). Text fields come back as strings and a chosen
// file as { filename, type, data: Buffer }. It works on the bytes themselves and never turns them into text, so a picture isn't
// damaged. A file box left empty is left out. The file's name and type are only what the browser said: check the bytes (data).
// The next real delimiter at or after `from`: one that starts a line (the body's start, or right after a CRLF) and is followed by
// a line break or "--". The same bytes inside a file are just data, so a file that contains the boundary text is kept whole.
function delimiterAt(body, delimiter, from) {
  for (let at = body.indexOf(delimiter, from); at !== -1; at = body.indexOf(delimiter, at + 1)) {
    const startsLine = at === 0 || (at >= 2 && body[at - 2] === 0x0d && body[at - 1] === 0x0a);
    const after = body.subarray(at + delimiter.length, at + delimiter.length + 2).toString('latin1');
    if (startsLine && (after === '\r\n' || after === '--')) return at;
  }
  return -1;
}

export function parseMultipart(body, contentType) {
  const boundary = /;\s*boundary=(?:"([^"]{1,200})"|([^;\s]{1,200}))/i.exec(contentType);
  if (!boundary) bad('That form was not sent properly. Please try again.');
  const delimiter = Buffer.from(`--${boundary[1] ?? boundary[2]}`);
  const entries = []; // Object.fromEntries below: a field called __proto__ is then just a field
  let at = delimiterAt(body, delimiter, 0);
  while (at !== -1 && entries.length < 100) {
    at += delimiter.length;
    if (body.subarray(at, at + 2).toString('latin1') === '--') break; // the closing delimiter
    const headEnd = body.indexOf('\r\n\r\n', at);
    const next = headEnd === -1 ? -1 : delimiterAt(body, delimiter, headEnd + 4);
    if (next === -1) bad('That form was not sent properly. Please try again.');
    const head = body.subarray(at, headEnd).toString('utf8');
    const data = body.subarray(headEnd + 4, Math.max(headEnd + 4, next - 2)); // without the line break before the next delimiter
    at = next;
    const name = /;\s*name="([^"]*)"/i.exec(head)?.[1];
    if (name === undefined) continue;
    const filename = /;\s*filename="([^"]*)"/i.exec(head)?.[1];
    if (filename === undefined) entries.push([name, data.toString('utf8')]);
    // A file box with nothing chosen has an empty name and is left out. A chosen file is kept even when it is empty, so the page can refuse it.
    else if (filename) {
      entries.push([name, { filename, type: /^content-type:\s*([^\r\n;]+)/im.exec(head)?.[1].trim().toLowerCase() ?? '', data: Buffer.from(data) }]);
    }
  }
  return Object.fromEntries(entries);
}
