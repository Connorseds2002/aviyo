// Publishing an ACARS version from the GitHub build (/api/release/acars): its own key, a checked installer, never backwards.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { useServer } from './helpers.js';

const KEY = 'r'.repeat(40), DIR = mkdtempSync(join(tmpdir(), 'vqfa-release-'));
const { ready, get } = useServer(3991, { ACARS_RELEASE_KEY: KEY, ACARS_DIR: DIR });
const off = useServer(3990, {});
const installer = (tag) => Buffer.concat([Buffer.from('MZ'), Buffer.alloc(600_000, tag)]);
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const publish = (version, body, { key = KEY, hash = sha(body), port = 3991 } = {}) =>
  fetch(`http://localhost:${port}/api/release/acars?version=${version}&sha256=${hash}`,
    { method: 'POST', body, headers: key ? { authorization: `Bearer ${key}` } : {} });

before(() => Promise.all([ready, off.ready]));

test('release: off without ACARS_RELEASE_KEY, and needs the key', async () => {
  assert.equal((await publish('1.2.0', installer(1), { port: 3990 })).status, 404);
  assert.equal((await publish('1.2.0', installer(1), { key: null })).status, 401);
  assert.equal((await publish('1.2.0', installer(1), { key: 'x'.repeat(40) })).status, 401);
  assert.equal(existsSync(join(DIR, 'version.txt')), false, 'nothing published');
});

test('release: a damaged or wrong file is refused and the live version stays', async () => {
  assert.equal((await publish('1.2.0', installer(1), { hash: sha(installer(2)) })).status, 400, 'hash mismatch');
  assert.equal((await publish('1.2.0', Buffer.alloc(600_000, 1))).status, 400, 'not a Windows program');
  assert.equal((await publish('1.2.0', Buffer.from('MZ small'))).status, 400, 'too small');
  assert.equal((await publish('1.2.0;rm', installer(1))).status, 400, 'version must be a number');
  assert.equal((await (await get('/api/acars-version')).json()).version, null);
});

test('release: publishes installer then version, then the app sees it; never goes backwards', async () => {
  const first = installer(1);
  assert.equal((await publish('1.2.0', first)).status, 200);
  assert.deepEqual(await (await get('/api/acars-version')).json(), { version: '1.2.0', sha256: sha(first), size: first.length, discordAppId: null });
  assert.ok(readFileSync(join(DIR, 'aviyo-acars-setup.exe')).equals(first));
  assert.ok(Buffer.from(await (await get('/download/aviyo-acars-setup.exe')).arrayBuffer()).equals(first), 'pilots download it');

  assert.equal((await publish('1.1.9', installer(3))).status, 409, 'older version refused');
  const fixed = installer(4);
  assert.equal((await publish('1.2.0', fixed)).status, 200, 'the same version can be republished (a fixed build)');
  assert.equal((await (await get('/api/acars-version')).json()).sha256, sha(fixed));
});
