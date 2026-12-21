// Role tests: a plain member (no staff permissions) can't open admin pages, and can't see another member's account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const { ready, get, page, form, register } = useServer(3994);
let owner, ann, ben; // the first account made is the site owner (admin), so make it first

const adminGets = ['/admin', '/admin/backup', '/admin/errors', '/admin/review', '/admin/user', '/admin/users',
  '/admin/routes', '/admin/fleet', '/admin/airports', '/admin/tours', '/admin/events'];

test('setup: two members', async () => {
  await ready;
  owner = await register('Owner', 'owner@roles.test');
  ann = await register('Ann Member', 'ann@roles.test');
  ben = await register('Ben Member', 'ben@roles.test');
});

test('a member without staff permissions is kept out of every admin page', async () => {
  for (const path of adminGets) {
    const res = await get(path, ann);
    assert.notEqual(res.status, 200, `${path} opened for a plain member`);
  }
});

test("a member cannot edit another member's account", async () => {
  const res = await form('/admin/user', { id: '3', name: 'Hacked', email: 'ben@roles.test', password: 'password1' }, ann);
  assert.notEqual(res.status, 200);
  assert.doesNotMatch(await page('/dashboard', ben), /Hacked/);
  assert.match(await page('/dashboard', ben), /Ben Member/, 'Ben\'s name must be unchanged');
});

test("a member's dashboard shows their own account only, never another member's email", async () => {
  const html = await page('/dashboard', ann);
  assert.match(html, /ann@roles\.test/);
  assert.doesNotMatch(html, /ben@roles\.test/);
  assert.doesNotMatch(html, /Ben Member/);
});
