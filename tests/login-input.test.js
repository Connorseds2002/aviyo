// Login form input: only a real email address and a sensible password get through. SQL, scripts, control characters
// and oversized input are refused with a plain message, never reach the database as anything but a value, and log nobody in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, scryptSync, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { isEmail, passwordError } from '../core/lib.js';
import { dbFor, useServer } from './helpers.js';

const { dir, dbName, form, page, register } = useServer(3989);

test('isEmail: allowlist of plain addresses', () => {
  for (const ok of ['pilot@vqfa.com', 'first.last+acars@mail.example.co.uk', "o'brien@x.io", 'a_b-c@sub-domain.x.io']) {
    assert.ok(isEmail(ok), ok);
  }
  for (const bad of ["' OR 1=1 --", "a@x.io' --", 'a@x.io; DROP TABLE users', 'admin"--@x.io', 'a@x', '@x.io', 'a@@x.io',
    'a b@x.io', 'a@x.io\r\nBcc: b@y.io', 'a\u0000@x.io', '<script>@x.io', 'a@x.io,b@y.io', 'ünï@x.io', 'a@-x.io', 'a@x..io',
    `${'a'.repeat(65)}@x.io`, `a@${'b'.repeat(250)}.io`, '', 42, null]) {
    assert.ok(!isEmail(bad), JSON.stringify(bad));
  }
});

test('passwordError: 8 to 256 characters, any characters', () => {
  assert.match(passwordError('short'), /at least 8/);
  assert.match(passwordError('x'.repeat(257)), /at most 256/);
  assert.equal(passwordError("' OR '1'='1' --"), null, 'SQL-looking text is just a password: it is only ever hashed');
});

test('login: SQL and junk in the email or password log nobody in', async () => {
  await register('Target', 't@x.io');
  const loggedIn = (res) => res.status === 303 && /sid=[a-f0-9]{64}/.test(res.headers.get('set-cookie') || '');

  for (const email of ["' OR '1'='1", "t@x.io' --", "t@x.io' OR 1=1 --", 't@x.io"; DROP TABLE users; --', '<script>alert(1)</script>',
    't@x.io\u0000', 'x'.repeat(5000)]) {
    const res = await form('/login', { email, password: 'password1' });
    assert.ok(!loggedIn(res), JSON.stringify(email));
    const text = await res.text();
    assert.match(text, /Enter a valid email address/, JSON.stringify(email));
    assert.ok(!text.includes('<script>alert(1)'), 'what was typed is never echoed back as HTML');
  }
  for (const password of ["' OR '1'='1", "' OR 1=1 --", "password1' --", 'x'.repeat(300)]) {
    const res = await form('/login', { email: 't@x.io', password });
    assert.ok(!loggedIn(res), JSON.stringify(password));
    assert.match(await res.text(), /Wrong email or password/);
  }
  // the users table is still there and the real login still works
  assert.ok(loggedIn(await form('/login', { email: 't@x.io', password: 'password1' })));
});

test('join, forgot and reset refuse the same junk', async () => {
  assert.match(await (await form('/register', { name: 'X', email: "x@x.io' --", password: 'password1', agree: 'on' })).text(), /valid email/);
  assert.match(await (await form('/register', { name: 'X', email: 'x@x.io', password: 'p'.repeat(300), agree: 'on' })).text(), /at most 256/);
  assert.match(await (await form('/forgot', { email: "' OR 1=1 --" })).text(), /Enter a valid email address/);
});

test('login page: fields carry their limits, checked on leaving the field by /site.js', async () => {
  const html = await page('/login');
  assert.match(html, /name="email" type="email" required maxlength="254"/);
  assert.match(html, /name="password" type="password" required minlength="8" maxlength="256"/);
  assert.match(html, /<script src="\/site.js" defer>/);
});

test('passwords: only a salted scrypt hash is stored, and old hashes are upgraded at login', async () => {
  await register('Hashed', 'h@x.io');
  const db = dbFor(dbName);
  const pass = async () => (await db.prepare("SELECT pass FROM users WHERE email = 'h@x.io'").get()).pass;
  assert.match(await pass(), /^s2:[a-f0-9]{32}:[a-f0-9]{128}$/, 'stronger scrypt hash, random salt');
  assert.ok(!(await pass()).includes('password1'));
  await register('Other', 'h2@x.io');
  assert.notEqual((await db.prepare("SELECT pass FROM users WHERE email = 'h2@x.io'").get()).pass.split(':')[2], (await pass()).split(':')[2],
    'same password, different salt, different hash');

  // an account hashed the old way (Node's default scrypt cost) still logs in, and its hash is replaced with the stronger one
  const salt = randomBytes(16).toString('hex');
  await db.prepare("UPDATE users SET pass = ? WHERE email = 'h@x.io'").run(`${salt}:${scryptSync('password1', salt, 64).toString('hex')}`);
  assert.equal((await form('/login', { email: 'h@x.io', password: 'wrong-one' })).status, 200);
  assert.equal((await form('/login', { email: 'h@x.io', password: 'password1' })).status, 303);
  assert.match(await pass(), /^s2:/, 'upgraded on login');
  assert.equal((await form('/login', { email: 'h@x.io', password: 'password1' })).status, 303, 'and still logs in');
  db.close();
});

test('API keys: the database holds only a hash of the key, shown once when made', async () => {
  const cookie = await register('Keyed', 'k@x.io');
  assert.equal((await form('/apikey', {}, cookie)).status, 400, 'account settings must be opened with the password first');
  assert.equal((await form('/account', { password: 'password1' }, cookie)).status, 303);
  const page1 = await (await form('/apikey', {}, cookie)).text();
  const key = /id="apikey">([a-f0-9]{64})</.exec(page1)[1];
  const db = dbFor(dbName);
  const stored = (await db.prepare("SELECT apikey FROM users WHERE email = 'k@x.io'").get()).apikey;
  db.close();
  assert.notEqual(stored, key);
  assert.equal(stored, createHash('sha256').update(key).digest('hex'));
  assert.ok(!(await page('/dashboard', cookie)).includes(key), 'never shown again');
});
