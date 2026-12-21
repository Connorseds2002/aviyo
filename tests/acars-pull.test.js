// Update from GitHub (core/acars-pull.js): takes the newest release's installer and version.txt, with the same checks as the key upload.
// GitHub is faked here, and the installer goes to a temporary folder, so this needs no network and no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pullFromGitHub } from '../core/acars-pull.js';

const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(600_000, 1)]);
// A fake GitHub: the newest release, its assets, and their downloads.
function github({ version = '1.2.0', body = exe, names = ['aviyo-acars-setup.exe', 'version.txt'] } = {}) {
  const base = 'https://github.example/assets';
  const release = { tag_name: `acars-v${version}`, assets: names.map((name) => ({ name, url: `${base}/${name}`, browser_download_url: `${base}/${name}` })) };
  const files = { 'aviyo-acars-setup.exe': body, 'version.txt': Buffer.from(version) };
  return async (url) => {
    const respond = (payload) => ({ ok: true, status: 200, json: async () => payload, text: async () => payload.toString(), body: new Blob([payload]).stream() });
    if (url.endsWith('/releases/latest')) return { ok: true, status: 200, json: async () => release };
    const name = url.split('/').pop();
    if (!(name in files)) return { ok: false, status: 404 };
    return respond(files[name]);
  };
}
const folder = () => join(mkdtempSync(join(tmpdir(), 'acars-pull-')), 'aviyo-acars-setup.exe');

test('update from GitHub: installs the newest release, installer first, version.txt last', async () => {
  const setup = folder();
  const got = await pullFromGitHub(github({ version: '1.2.0' }), setup);
  assert.equal(got.version, '1.2.0');
  assert.equal(readFileSync(setup).length, exe.length);
  assert.equal(readFileSync(setup.replace('aviyo-acars-setup.exe', 'version.txt'), 'utf8'), '1.2.0');
});

test('update from GitHub: an older release is refused and nothing changes', async () => {
  const setup = folder();
  await pullFromGitHub(github({ version: '1.2.0' }), setup);
  await assert.rejects(pullFromGitHub(github({ version: '1.1.0' }), setup), /already published/);
  assert.equal(readFileSync(setup.replace('aviyo-acars-setup.exe', 'version.txt'), 'utf8'), '1.2.0');
});

test('update from GitHub: the same version is already live, so nothing is downloaded again', async () => {
  const setup = folder();
  await pullFromGitHub(github({ version: '1.2.0' }), setup);
  assert.equal((await pullFromGitHub(github({ version: '1.2.0' }), setup)).unchanged, true);
});

test('update from GitHub: a release without the installer, or a file that is not a Windows program, is refused', async () => {
  await assert.rejects(pullFromGitHub(github({ names: ['version.txt'] }), folder()), /no ACARS installer/);
  await assert.rejects(pullFromGitHub(github({ body: Buffer.alloc(600_000) }), folder()), /not the ACARS installer/);
  assert.equal(existsSync(folder()), false);
});

test('update from GitHub: a letter at the end of the version counts (0.0.1 < 0.0.1A < 0.0.1B < 0.0.2)', async () => {
  const setup = folder();
  for (const version of ['0.0.1', '0.0.1A', '0.0.1B']) assert.equal((await pullFromGitHub(github({ version }), setup)).version, version);
  await assert.rejects(pullFromGitHub(github({ version: '0.0.1A' }), setup), /already published/);
  assert.equal((await pullFromGitHub(github({ version: '0.0.2' }), setup)).version, '0.0.2');
  await assert.rejects(pullFromGitHub(github({ version: '0.0.3AB' }), setup), /not a version number/);
});
