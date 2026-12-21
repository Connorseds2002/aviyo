// ACARS_MIN_VERSION: apps older than it are asked to update, but a flight already in the air can still be filed.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const { ready, register, setup2fa, apiKey } = useServer(3992, { ACARS_MIN_VERSION: '1.1.0' });
let key;
const app = (path, version, body) => fetch(`http://localhost:3992${path}`, { method: body ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(version && { 'x-acars-version': version }) },
  body: body && JSON.stringify(body) });

before(async () => {
  await ready;
  await setup2fa(await register('Admin', 'a@x.io')); // the first account is admin, and staff must use 2FA
  key = await apiKey(await register('Pilot', 'p@x.io'));
});

test('an app older than ACARS_MIN_VERSION is told to update before starting anything', async () => {
  for (const version of [null, '1.0.0', '1.0.9']) { // null: apps before 1.1.0 send no version
    const res = await app('/api/acars/bookings', version);
    assert.equal(res.status, 426, `${version} is too old`);
    assert.match((await res.json()).error, /too old.*1\.1\.0 or newer from http:\/\/localhost:\d+\/acars/, 'the app shows where to download it');
    assert.equal((await app('/api/acars/flight/start', version, {})).status, 426, 'no new flight');
  }
});

test('the minimum version and newer work as normal', async () => {
  for (const version of ['1.1.0', '1.1.1', '1.10.0', '2.0']) assert.equal((await app('/api/acars/bookings', version)).status, 200, version);
});

test('an old app can still finish a flight already in the air, and sign out', async () => {
  const pos = await app('/api/acars/position', '1.0.0', { callsign: 'QFA1', lat: -33.9, lon: 151.2, alt: 3000, gs: 200, hdg: 90, dep: 'YSSY', arr: 'YMML' });
  assert.equal(pos.status, 200, 'the live map still gets its position');
  assert.notEqual((await app('/api/acars/pirep', '1.0.0', {})).status, 426, 'filing is never blocked by the version (this empty one is refused for its content)');
  assert.equal((await app('/api/acars/abort', null, {})).status, 200);
  assert.equal((await app('/api/acars/signout', null, {})).status, 200);
});
