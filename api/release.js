// Publishing a new ACARS app version from the GitHub "ACARS build" workflow (acars/publish.mjs). Not for browsers or pilots.
// It sends "Authorization: Bearer <ACARS_RELEASE_KEY>" and the installer as the body: POST /api/release/acars?version=1.2.0&sha256=<hex>.
// Without ACARS_RELEASE_KEY set, this answers 404 as if it didn't exist.
// The installer goes in first and version.txt last, so the version check never advertises a version whose download isn't ready.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createWriteStream, renameSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { ACARS_RELEASE_KEY, ACARS_SETUP } from '../core/config.js';
import { json, HttpError, bad, compareVersions } from '../core/lib.js';
import { acarsVersion } from '../core/data.js';

const MAX_BYTES = 200e6; // today's installer is a few MB
const digest = (text) => createHash('sha256').update(String(text)).digest();

// Called by server.js for every /api/release/ request, before the page runs.
export function checkReleaseKey(req) {
  if (!ACARS_RELEASE_KEY) throw new HttpError(404);
  const sent = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
  // Compare hashes, so the comparison takes the same time whatever the length of the key that was sent.
  if (!sent || !timingSafeEqual(digest(sent), digest(ACARS_RELEASE_KEY))) throw new HttpError(401, 'Missing or invalid release key');
}

// Streams the body to a temporary file, hashing it on the way. Returns the hash and the first two bytes.
async function receive(req, file) {
  const hash = createHash('sha256'), out = createWriteStream(file);
  let size = 0, head = Buffer.alloc(0);
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new HttpError(413);
      if (head.length < 2) head = Buffer.concat([head, chunk]).subarray(0, 2);
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
    }
  } finally { await new Promise((ok, fail) => out.end((e) => (e ? fail(e) : ok()))); }
  return { sha256: hash.digest('hex'), size, head: head.toString('latin1') };
}

export default {
  'POST /api/release/acars': async (req, res, user, f) => {
    const version = String(f.version || ''), sha256 = String(f.sha256 || '').toLowerCase();
    if (!/^\d{1,5}(\.\d{1,5}){0,3}[A-Za-z]?$/.test(version)) bad('version must look like 1.2.0');
    if (!/^[0-9a-f]{64}$/.test(sha256)) bad('sha256 must be the installer\'s SHA-256 in hex');
    // Never backwards: apps only update to a newer version, so publishing an older one would just strand new installs on it.
    const live = acarsVersion();
    if (live && compareVersions(version, live) < 0) throw new HttpError(409, `Version ${live} is already published; ${version} is older`);

    const setup = fileURLToPath(ACARS_SETUP), dir = dirname(setup), part = `${setup}.${randomBytes(6).toString('hex')}.upload`;
    mkdirSync(dir, { recursive: true }); // `part` has its own name each time: two uploads at once must not write into one checked file
    try {
      const got = await receive(req, part);
      if (got.sha256 !== sha256) bad('The upload doesn\'t match its sha256: it was cut off or changed on the way');
      if (got.head !== 'MZ' || got.size < 500_000) bad('That is not the ACARS installer (not a Windows program, or too small)');
      renameSync(part, setup); // the download switches to the new installer in one step
    } finally { rmSync(part, { force: true }); }
    writeFileSync(`${dir}/version.txt.upload`, version);
    renameSync(`${dir}/version.txt.upload`, `${dir}/version.txt`); // only now do apps see the new version
    json(res, { version, sha256 });
  },
};
