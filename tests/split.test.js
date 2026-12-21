// The website and the API run as two processes on one database (SERVE=web and SERVE=api), as in docker-compose.yml.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createTestDb, dropTestDb, useServer } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'vqfa-split-'));
const DB_NAME = `vqfa_split_${randomBytes(4).toString('hex')}`;
await createTestDb(DB_NAME); // before either server starts: both use this one database
const WEB = 3984, API = 3985;
const site = useServer(WEB, { SERVE: 'web', DB_NAME, API_URL: `http://127.0.0.1:${API}` });
useServer(API, { SERVE: 'api', DB_NAME, API_URL: `http://127.0.0.1:${API}`, BASE_URL: `http://localhost:${WEB}`, BOT_API_KEY: 'k'.repeat(32) });
after(async () => { await dropTestDb(DB_NAME); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }); // after both servers have stopped

const viaApi = (path, init = {}) => fetch(`http://127.0.0.1:${API}${path}`, { redirect: 'manual', ...init });
const postApi = (path, body, key) => viaApi(path, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) }, body: JSON.stringify(body) });

test('split: the API process answers only the API; website pages go to the website', async () => {
  assert.equal((await viaApi('/api/acars-version')).status, 200);
  assert.equal((await viaApi('/api/acars/bookings')).status, 401, 'the app API, asking for its key');
  assert.equal((await viaApi('/api/bot/top')).status, 401, 'the Discord bot API, asking for its key');
  for (const path of ['/', '/login', '/acars/connect', '/style.css']) {
    const res = await viaApi(path);
    assert.equal(res.status, 308, path);
    assert.equal(res.headers.get('location'), `http://localhost:${WEB}${path}`, path);
  }
  assert.equal((await postApi('/api/passkey/login-options', {})).status, 404, "the website's own routes stay with the website");
});

test('split: the website process keeps pages and its own routes, and points the app at the API', async () => {
  assert.equal((await site.get('/login')).status, 200);
  assert.equal((await site.get('/api/live')).status, 200, 'the live map');
  assert.equal((await site.get('/api/acars-version')).status, 200, 'older apps still find the new version here');
  assert.equal((await site.jpost('/api/passkey/login-options', {})).status, 200, 'passkey login');
  const res = await site.get('/api/acars/bookings');
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, new RegExp(`moved to http://127.0.0.1:${API}`), 'the app tells the pilot to update');
  assert.equal((await site.jpost('/api/connect/start', {})).status, 404, 'the app logs in through the API');
});

test('split: an app logs in through the API while the pilot types the code on the website', async () => {
  await site.setup2fa(await site.register('Admin', 'admin@x.io')); // the first account is admin; the pilot is the second
  const pilot = await site.register('Split Pilot', 'split@x.io');
  const { token, code } = await (await postApi('/api/connect/start', {})).json();
  assert.equal((await (await postApi('/api/connect/poll', { token })).json()).status, 'waiting');
  assert.match(await (await site.form('/acars/connect', { code }, pilot)).text(), /Connected/);
  const done = await (await postApi('/api/connect/poll', { token })).json();
  assert.deepEqual([done.status, done.name], ['connected', 'Split Pilot']);
  assert.equal((await (await postApi('/api/connect/poll', { token })).json()).status, 'expired', 'handed over once');
  const bookings = await viaApi('/api/acars/bookings', { headers: { authorization: `Bearer ${done.key}` } });
  assert.equal(bookings.status, 200, 'the key works on the API');
});
