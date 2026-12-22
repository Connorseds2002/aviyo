// Account security rules, one test per rule: what must stop working when an account changes hands, and what needs the password again.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { dbFor, useServer } from './helpers.js';

const { ready, dbName, form, page, register, mailed } = useServer(4041);
const db = dbFor(dbName);
before(async () => { await ready; await register('Admin', 'admin@x.io'); }); // the first account is the full admin; the tests use ordinary pilots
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
