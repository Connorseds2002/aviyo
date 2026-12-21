// Requests that arrive at the same moment: a burst of log-in guesses can't all pass the lock, and the same route sent
// several times at once (a double-click, or the website and the app together) makes one booking.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const { ready, form, register, setup2fa, api, apiKey } = useServer(4031);
let admin, pilot, key;

before(async () => {
  await ready;
  admin = await register('Admin', 'a@x.io');
  await setup2fa(admin); // the first account is admin, and staff must use 2FA
  await form('/admin/airports', { icao: 'YSSY', name: 'Sydney', hub: 1 }, admin);
  await form('/admin/airports', { icao: 'YMML', name: 'Melbourne' }, admin);
  await form('/admin/fleet', { type: 'B738', reg: 'VH-VXA' }, admin);
  await form('/admin/routes', { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738' }, admin);
  pilot = await register('Pilot', 'p@x.io');
  key = await apiKey(pilot);
});

test('log-in guesses sent at once: the first 10 are checked, the other 15 are refused before any password work', async () => {
  const replies = await Promise.all(Array.from({ length: 25 }, () => form('/login', { email: 'burst@x.io', password: 'wrong-guess' })));
  const pages = await Promise.all(replies.map((r) => r.text()));
  assert.equal(pages.filter((p) => /Too many wrong passwords/.test(p)).length, 15);
});

test('vAMSYS transfer requests sent at once: one is saved', async () => {
  const replies = await Promise.all(Array.from({ length: 4 }, () => form('/transfer', { hours: '100', proof: 'https://i.imgur.com/v.png' }, pilot)));
  assert.deepEqual(replies.map((r) => r.status).sort(), [303, 400, 400, 400]);
});

test('the same route sent at once makes one booking, and every answer names it', async () => {
  const replies = await Promise.all(Array.from({ length: 4 }, () => api('/api/acars/book', key, { route_id: 1 })));
  assert.deepEqual(replies.map((r) => r.status), [200, 200, 200, 200]);
  const ids = new Set((await Promise.all(replies.map((r) => r.json()))).map((b) => b.id));
  assert.equal(ids.size, 1, 'every answer names the same booking');
  const { bookings } = await (await api('/api/acars/bookings', key)).json();
  assert.equal(bookings.filter((b) => b.flight === 'QFA1').length, 1, 'one QFA1 on the dashboard, not four');
});
