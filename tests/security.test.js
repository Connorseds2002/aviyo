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
