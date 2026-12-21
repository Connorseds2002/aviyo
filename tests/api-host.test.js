// The ACARS app's own API address (API_URL, e.g. https://api.vqfa.co.uk): the same server, but only the API and the
// installer answer there. Website pages are sent to the site, so logins and cookies stay on one address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const PORT = 3986;
const { base, get } = useServer(PORT, { API_URL: `http://127.0.0.1:${PORT}/`, DISCORD_CLIENT_ID: '123456789012345678' });
const viaApi = (path) => fetch(`http://127.0.0.1:${PORT}${path}`, { redirect: 'manual' });

test('api address: the API answers there, and still on the site address for older apps', async () => {
  const j = await (await viaApi('/api/acars-version')).json();
  assert.equal(j.discordAppId, '123456789012345678', 'the app learns which Discord application to show');
  assert.equal((await viaApi('/api/acars/bookings')).status, 401, 'pilot API reached, asks for the key');
  assert.equal((await get('/api/acars/bookings')).status, 401, 'the site address keeps the API too');
  assert.equal((await viaApi('/download/aviyo-acars-setup.exe')).status !== 308, true, 'the installer download is not redirected');
});

test('api address: website pages go to the site address', async () => {
  for (const path of ['/', '/login', '/dashboard?x=1', '/acars/connect', '/acars-logo.png']) {
    const res = await viaApi(path);
    assert.equal(res.status, 308, path);
    assert.equal(res.headers.get('location'), `${base}${path}`, path);
  }
  assert.equal((await get('/login')).status, 200, 'the site itself is unchanged');
  assert.equal((await get('/acars-logo.png')).headers.get('content-type'), 'image/png', 'the Discord status picture');
});
