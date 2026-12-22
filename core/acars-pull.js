// Pulls the newest ACARS installer from its GitHub Release, so a release needs no key and no upload: the ACARS build
// workflow creates the release, and a full admin presses "Update from GitHub" (Admin > Overview).
// The same checks as the key upload (api/release.js): a Windows program of a sensible size, never an older version, and
// version.txt is written last, so apps never see a version whose installer isn't ready.
import { VA_NAME } from './brand.js';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACARS_GITHUB_REPO, ACARS_GITHUB_TOKEN, ACARS_SETUP } from './config.js';
import { bad, compareVersions, HttpError } from './lib.js';

const MAX_BYTES = 200e6; // today's installer is a few MB
const INSTALLER = 'aviyo-acars-setup.exe';

// Reads a download, stopping as soon as it passes max bytes, so an oversized asset never fills memory.
async function readCapped(res, max) {
  const tooLarge = () => bad('The installer is too large to be the ACARS installer.');
  if (Number(res.headers?.get?.('content-length')) > max) tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) tooLarge(); // leaving the loop cancels the rest of the download
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// setup: the installer's path on disk (tests pass a temporary folder). fetchImpl: fetch, unless a test replaces it.
export async function pullFromGitHub(fetchImpl = fetch, setup = fileURLToPath(ACARS_SETUP)) {
  if (!ACARS_GITHUB_REPO) bad(`Set ACARS_GITHUB_REPO to the repository that builds ${VA_NAME} ACARS first.`);
  const dir = dirname(setup);
  const auth = ACARS_GITHUB_TOKEN ? { authorization: `Bearer ${ACARS_GITHUB_TOKEN}` } : {};
  const get = async (url, accept = 'application/vnd.github+json') => {
    const res = await fetchImpl(url, { headers: { 'user-agent': `${VA_NAME}-crew-centre`, accept, ...auth }, signal: AbortSignal.timeout(120e3) });
    if (!res.ok) throw new HttpError(502, `GitHub answered ${res.status} for ${url}`);
    return res;
  };

  const release = await (await get(`https://api.github.com/repos/${ACARS_GITHUB_REPO}/releases/latest`)).json();
  const asset = (name) => release.assets?.find((a) => a.name === name);
  const exe = asset(INSTALLER), txt = asset('version.txt');
  if (!exe || !txt) bad(`The newest GitHub release (${release.tag_name ?? 'none'}) has no ACARS installer. Run the ACARS build first.`);

  // Downloads use the asset's API address (asset.url) with the octet-stream type: that works for a private repository too.
  const version = (await (await get(txt.url, 'application/octet-stream')).text()).trim();
  if (!/^\d{1,5}(\.\d{1,5}){0,3}[A-Za-z]?$/.test(version)) bad(`The release's version.txt says "${version.slice(0, 20)}", not a version number.`);
  const live = existsSync(`${dir}/version.txt`) ? readFileSync(`${dir}/version.txt`, 'utf8').trim() : null;
  if (live && compareVersions(version, live) < 0) bad(`Version ${live} is already published; ${version} is older.`);
  if (live === version) return { version, sha256: null, unchanged: true };

  const buf = await readCapped(await get(exe.url, 'application/octet-stream'), MAX_BYTES);
  if (buf.subarray(0, 2).toString('latin1') !== 'MZ' || buf.length < 500_000) bad('That is not the ACARS installer (not a Windows program, or too small).');
  const sha256 = createHash('sha256').update(buf).digest('hex');

  mkdirSync(dir, { recursive: true });
  const part = `${setup}.${randomBytes(6).toString('hex')}.upload`;
  try {
    writeFileSync(part, buf);
    renameSync(part, setup); // the download switches to the new installer in one step
  } finally { rmSync(part, { force: true }); }
  writeFileSync(`${dir}/version.txt.upload`, version);
  renameSync(`${dir}/version.txt.upload`, `${dir}/version.txt`); // only now do apps see the new version
  return { version, sha256, unchanged: false };
}
