// Account security rules, one test per rule: what must stop working when an account changes hands, and what needs the password again.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { dbFor, useServer } from './helpers.js';
import { codeAt, stepNow } from '../core/totp.js';

// The test server never reaches Discord: whoever logs in there is the user named by the code.
const FAKE_DISCORD = `data:text/javascript,${encodeURIComponent(`const real = fetch;
globalThis.fetch = async (url, o) => !String(url).startsWith('https://discord.com/') ? real(url, o)
  : Response.json(o.method === 'POST' ? { access_token: o.body.get('code') } : { id: o.headers.authorization.slice(7), username: 'x' });`)}`;
const { ready, base, dbName, form, jpost, get, page, sid, register, mailed, unlock, setup2fa, api, apiKey } = useServer(4041, { DISCORD_CLIENT_ID: '123456789012345678', NODE_OPTIONS: `--import ${FAKE_DISCORD}` });
const db = dbFor(dbName);
let admin;
before(async () => { await ready; admin = await register('Admin', 'admin@x.io'); }); // the first account is the full admin; the tests use ordinary pilots
const resetLink = (email) => mailed(email, /reset\?token=([a-f0-9]{64})/, () => form('/forgot', { email }));

test('changing the email ends a reset link sent to the old address', async () => {
  const cookie = await register('Mover', 'old@x.io');
  const token = await resetLink('old@x.io');
  assert.match(await page(`/reset?token=${token}`), /New password/, 'the link works before the change');
  const saved = await form('/profile', { name: 'Mover', email: 'new@x.io', current_password: 'password1' }, cookie);
  assert.equal(saved.headers.get('location'), '/dashboard');
  assert.match(await (await form('/reset', { token, password: 'password2' })).text(), /expired or was already used/);
  const user = await db.prepare("SELECT email_verified FROM users WHERE email = 'new@x.io'").get();
  assert.equal(user.email_verified, null, 'the new address still has to be confirmed');
});

test('a reset link that confirms an address for the first time closes every older way in', async () => {
  await register('First', 'first@x.io');
  const { id } = await db.prepare("SELECT id FROM users WHERE email = 'first@x.io'").get();
  await db.prepare("UPDATE users SET email_verified = NULL, discord_id = 'd-1', google_id = 'g-1', apikey = 'old' WHERE id = ?").run(id);
  await db.prepare("INSERT INTO passkeys (id, user_id, public_key, alg, name, created) VALUES ('pk-1', ?, 'x', -7, 'Old', 1)").run(id);
  await form('/reset', { token: await resetLink('first@x.io'), password: 'password2' });
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  assert.ok(user.email_verified);
  assert.deepEqual([user.discord_id, user.google_id], [null, null]);
  assert.notEqual(user.apikey, 'old');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM passkeys WHERE user_id = ?').get(id)).n, 0);
});

test('staff with a passkey must use it: a password alone cannot set up new two-factor login', async () => {
  await register('Staffer', 'staffer@x.io');
  const { id } = await db.prepare("SELECT id FROM users WHERE email = 'staffer@x.io'").get();
  await db.prepare("UPDATE users SET perms = 'users' WHERE id = ?").run(id);
  const login = async () => sid(await form('/login', { email: 'staffer@x.io', password: 'password1' }));
  assert.match(await page('/2fa/setup', await login()), /name="secret"/, 'no passkey yet: they set 2FA up');
  await db.prepare("INSERT INTO passkeys (id, user_id, public_key, alg, name, created) VALUES ('pk-2', ?, 'x', -7, 'Phone', 1)").run(id);
  const cookie = await login();
  assert.match(await page('/2fa/setup', cookie), /Use your passkey/);
  const secret = 'A'.repeat(32);
  assert.match(await (await form('/2fa/setup', { secret, code: codeAt(secret, stepNow()) }, cookie)).text(), /Use your passkey/);
  assert.equal((await db.prepare('SELECT totp_secret FROM users WHERE id = ?').get(id)).totp_secret, null);
});

test('a reset link sent to a new address that is not confirmed yet leaves staff their 2FA and passkey', async () => {
  const cookie = await register('Movingstaff', 'before@x.io');
  const secret = await setup2fa(cookie);
  const { id } = await db.prepare("SELECT id FROM users WHERE email = 'before@x.io'").get();
  await db.prepare("UPDATE users SET perms = 'users', totp_last = NULL WHERE id = ?").run(id);
  await db.prepare("INSERT INTO passkeys (id, user_id, public_key, alg, name, created) VALUES ('pk-3', ?, 'x', -7, 'Phone', 1)").run(id);
  await unlock(cookie, codeAt(secret, stepNow()));
  await form('/profile', { name: 'Movingstaff', email: 'after@x.io', current_password: 'password1' }, cookie);
  await form('/reset', { token: await resetLink('after@x.io'), password: 'password2' });
  const user = await db.prepare('SELECT email, email_verified, totp_secret FROM users WHERE id = ?').get(id);
  assert.ok(user.email_verified);
  assert.deepEqual([user.email, user.totp_secret], ['after@x.io', secret]);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM passkeys WHERE user_id = ?').get(id)).n, 1);
});

test('linking Discord or Google needs account settings opened with the password first', async () => {
  const cookie = await register('Linker', 'linker@x.io');
  assert.equal((await get('/auth/discord', cookie)).headers.get('location'), '/account');
  await unlock(cookie);
  assert.match(await page('/account', cookie), /Link Discord/);
  assert.match((await get('/auth/discord', cookie)).headers.get('location'), /^https:\/\/discord\.com\/oauth2/);
  assert.match((await get('/auth/discord')).headers.get('location'), /^https:\/\/discord\.com\/oauth2/, 'visitors logging in are not affected');
});

test('a 2FA code works once, even when several logins send it at the same moment', async () => {
  const secret = await setup2fa(await register('Coder', 'coder@x.io'));
  await db.prepare("UPDATE users SET totp_last = NULL WHERE email = 'coder@x.io'").run(); // setting 2FA up used the current code
  const logins = [];
  for (let i = 0; i < 8; i++) logins.push(sid(await form('/login', { email: 'coder@x.io', password: 'password1' })));
  const code = codeAt(secret, stepNow());
  const results = await Promise.all(logins.map((cookie) => form('/verify', { code }, cookie)));
  assert.equal(results.filter((r) => r.status === 303).length, 1);
});

test('account settings: a correct password does not reset the count of wrong 2FA codes', async () => {
  const cookie = await register('Guesser', 'guesser@x.io');
  await setup2fa(cookie);
  for (let i = 0; i < 10; i++) await form('/account', { password: 'password1', code: '000000' }, cookie);
  await form('/login', { email: 'guesser@x.io', password: 'password1' }); // clears the password count
  assert.match(await (await form('/account', { password: 'password1', code: '000000' }, cookie)).text(), /Too many wrong codes/);
});

test('things sent twice at the same moment: one account per email, and never without a way to log in', async () => {
  const joins = await Promise.all(Array.from({ length: 4 }, () => form('/register', { name: 'Twice', email: 'twice@x.io', password: 'password1', agree: 'on' })));
  assert.deepEqual(joins.map((r) => r.status).filter((s) => s >= 500), [], 'the others get a normal message');
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM users WHERE email = 'twice@x.io'").get()).n, 1);

  const cookie = await register('Linked', 'linked@x.io');
  await unlock(cookie);
  for (let i = 0; i < 5; i++) {
    await db.prepare("UPDATE users SET pass = 'none', discord_id = 'd-9', google_id = 'g-9' WHERE email = 'linked@x.io'").run();
    await Promise.all([form('/auth/discord/unlink', {}, cookie), form('/auth/google/unlink', {}, cookie)]);
    const u = await db.prepare("SELECT discord_id, google_id FROM users WHERE email = 'linked@x.io'").get();
    assert.ok(u.discord_id || u.google_id, 'one of the two stays');
  }
});

test('downloading a backup needs account settings opened with the password first', async () => {
  await setup2fa(admin);
  await db.prepare('UPDATE sessions SET unlocked = NULL').run();
  assert.equal((await get('/admin/backup', admin)).status, 400);
  assert.match(await page('/admin', admin), /open account settings<\/a> with your password first/);
  await unlock(admin);
  assert.match(await page('/admin', admin), /Download a backup now/);
  assert.equal((await get('/admin/backup', admin)).status, 200);
});

test('broken requests get a 400 and never reach the error log', async () => {
  const errors = async () => (await db.prepare('SELECT COUNT(*) n FROM errors').get()).n;
  const before = await errors();
  // fetch() tidies addresses up, so this one is sent as it is
  const status = await new Promise((ok, fail) => request({ port: new URL(base).port, path: '//' }, (res) => { res.resume(); ok(res.statusCode); }).on('error', fail).end());
  assert.equal(status, 400);
  for (const body of [null, 5, 'text', []]) assert.equal((await jpost('/api/connect/poll', body)).status, 400, JSON.stringify(body));
  assert.equal((await jpost('/api/connect/poll', { token: { toString: 1, valueOf: 1 } })).status, 200);
  const nothing = Buffer.from('null').toString('base64url');
  assert.equal((await jpost('/api/passkey/login', { clientDataJSON: nothing })).status, 400);
  // a visitor who leaves half way through sending a form
  await new Promise((done) => {
    const req = request({ port: new URL(base).port, path: '/login', method: 'POST', headers: { 'content-length': 100 } });
    req.on('error', done);
    req.write('email=');
    setTimeout(() => req.destroy(new Error('left')), 100);
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await errors(), before);
});

test('unfinished logins are limited per network', async () => {
  const from = (ip) => ({ headers: { 'x-forwarded-for': ip }, redirect: 'manual' });
  const passkey = async (ip) => (await fetch(`${base}/api/passkey/login-options`, { method: 'POST', ...from(ip) })).status;
  const discord = async (ip) => (await fetch(`${base}/auth/discord`, from(ip))).status;
  const tries = await Promise.all(Array.from({ length: 101 }, () => passkey('192.0.2.1')));
  assert.equal(tries.filter((s) => s === 429).length, 1, '100 are allowed');
  assert.equal((await Promise.all(Array.from({ length: 101 }, () => discord('192.0.2.1')))).filter((s) => s === 429).length, 1);
  assert.equal(await passkey('192.0.2.2'), 200, 'another network is unaffected');
});

test('airport pages: weather only for airports we know', async () => {
  await db.prepare("INSERT INTO airports (icao, name, alternates) VALUES ('YSSY', 'Sydney', 'YSCB,YMML')").run();
  assert.equal((await get('/airport?icao=YSSY')).status, 200);
  assert.equal((await get('/airport?icao=YMML')).status, 200, 'an alternate is linked from the page, so it opens');
  assert.equal((await get('/airport?icao=ZZZZ')).status, 404);
});

test('live map: updates sent in a burst keep one point of the path', async () => {
  const key = await apiKey(await register('Sender', 'sender@x.io'));
  const send = (lat) => api('/api/acars/position', key, { callsign: 'QFA9', lat, lon: 151, alt: 3000, gs: 200, hdg: 90 });
  const sent = await Promise.all(Array.from({ length: 20 }, (_, i) => send(-33 - i / 100)));
  assert.ok(sent.every((r) => r.status === 200), 'the map itself always takes them');
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM track WHERE callsign = 'QFA9'").get()).n, 1);
});

test('forgot password: each network may ask 20 times in 15 minutes', async () => {
  const ask = async (ip) => (await fetch(`${base}/forgot`, { method: 'POST', body: new URLSearchParams({ email: 'nobody@x.io' }), headers: { 'x-forwarded-for': ip } })).status;
  const asked = await Promise.all(Array.from({ length: 21 }, () => ask('192.0.2.9')));
  assert.equal(asked.filter((s) => s === 429).length, 1);
  assert.equal(await ask('192.0.2.10'), 200, 'other networks are unaffected');
});

test('joining with Discord or Google: each network may try 20 times in 15 minutes', async () => {
  const join = async () => (await fetch(`${base}/register/oauth`, { method: 'POST', body: new URLSearchParams({ token: 'x' }), headers: { 'x-forwarded-for': '192.0.2.20' } })).status;
  const tries = await Promise.all(Array.from({ length: 21 }, join));
  assert.deepEqual([tries.filter((s) => s === 400).length, tries.filter((s) => s === 429).length], [20, 1]);
});

test('a password reset also ends the old API key', async () => {
  const key = await apiKey(await register('Resetter', 'resetter@x.io'));
  assert.equal((await api('/api/acars/bookings', key)).status, 200);
  const done = await (await form('/reset', { token: await resetLink('resetter@x.io'), password: 'password2' })).text();
  assert.match(done, /old ACARS API key no longer works/);
  assert.equal((await api('/api/acars/bookings', key)).status, 401);
});

test('a password reset also ends an app that was approved but not connected yet', async () => {
  const cookie = await register('Connector', 'connector@x.io');
  const { token, code } = await (await jpost('/api/connect/start', {})).json();
  assert.match(await (await form('/acars/connect', { code }, cookie)).text(), /Connected/);
  await form('/reset', { token: await resetLink('connector@x.io'), password: 'password2' });
  assert.equal((await (await jpost('/api/connect/poll', { token })).json()).status, 'expired');
});

test('a password reset also ends a Discord link that was started but not finished', async () => {
  const cookie = await register('Halflink', 'halflink@x.io');
  const start = async () => new URL((await get('/auth/discord', cookie)).headers.get('location')).searchParams.get('state');
  const finish = async (state, id) => (await get(`/auth/discord/callback?state=${state}&code=${id}`, `dstate=${state}`)).status;
  const linked = async () => (await db.prepare("SELECT discord_id FROM users WHERE email = 'halflink@x.io'").get()).discord_id;
  await unlock(cookie);
  assert.equal(await finish(await start(), '1001'), 200);
  assert.equal(await linked(), '1001', 'linking works while logged in');
  const state = await start();
  await form('/reset', { token: await resetLink('halflink@x.io'), password: 'password2' });
  assert.equal(await finish(state, '1002'), 400);
  assert.equal(await linked(), '1001');
});

test('unlinking Discord or Google needs account settings opened with the password first', async () => {
  const cookie = await register('Unlinker', 'unlinker@x.io');
  await db.prepare("UPDATE users SET discord_id = 'd-7', google_id = 'g-7' WHERE email = 'unlinker@x.io'").run();
  const unlinkBoth = async () => [(await form('/auth/discord/unlink', {}, cookie)).status, (await form('/auth/google/unlink', {}, cookie)).status];
  assert.deepEqual(await unlinkBoth(), [400, 400]);
  await unlock(cookie);
  assert.deepEqual(await unlinkBoth(), [303, 303]);
  assert.deepEqual({ ...await db.prepare("SELECT discord_id, google_id FROM users WHERE email = 'unlinker@x.io'").get() }, { discord_id: null, google_id: null });
});
