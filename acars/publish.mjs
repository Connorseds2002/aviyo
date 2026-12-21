// Publish the build to the live crew centre, so pilots' apps update themselves (Engine.cs CheckForUpdate). Run by the
// "ACARS build" workflow after `npm run verify`. Needs AVIYO_URL and ACARS_RELEASE_KEY (the same value as on the server).
// Sent to AVIYO_API_URL when set: the API's own address, which is the only one that takes uploads when the API runs apart.
// Publishes only when acars/package.json has a version the server doesn't have yet: to release, bump that version.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const { AVIYO_URL, AVIYO_API_URL, ACARS_RELEASE_KEY } = process.env;
if (!ACARS_RELEASE_KEY) { console.log('ACARS_RELEASE_KEY is not set: not publishing (download the artifact and upload it by hand).'); process.exit(0); }
if (!AVIYO_URL) throw new Error('Set AVIYO_URL to the crew centre address.');
const base = (AVIYO_API_URL || AVIYO_URL).replace(/\/$/, '');

const version = readFileSync('dist/version.txt', 'utf8').trim();
const setup = readFileSync('dist/aviyo-acars-setup.exe');
const sha256 = createHash('sha256').update(setup).digest('hex');

const live = await (await fetch(`${base}/api/acars-version`)).json();
if (live.version === version) {
  console.log(`Version ${version} is already published (bump the version in acars/package.json to release this build).`);
  process.exit(0);
}

const res = await fetch(`${base}/api/release/acars?version=${encodeURIComponent(version)}&sha256=${sha256}`, {
  method: 'POST', body: setup,
  headers: { authorization: `Bearer ${ACARS_RELEASE_KEY}`, 'content-type': 'application/vnd.microsoft.portable-executable' },
});
if (!res.ok) throw new Error(`Publishing failed: ${res.status} ${(await res.text()).slice(0, 300)}`);

const now = await (await fetch(`${base}/api/acars-version`)).json();
if (now.version !== version || now.sha256 !== sha256) throw new Error(`Published, but the server reports ${now.version} ${now.sha256}`);
console.log(`Published ACARS ${version} (sha256 ${sha256}). Pilots' apps install it the next time they open.`);
