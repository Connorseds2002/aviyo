// Passkeys (WebAuthn): log in with the phone's or computer's fingerprint, face or PIN instead of a password.
// A pilot adds one from the dashboard; after that "Log in with a passkey" works. A passkey login counts as two-factor.
// The browser side is web/assets/passkey.js; removing one is a dashboard form (web/pages/members/passkeys.js).
// The browser hands us the public key directly (getPublicKey()),
// so there's no attestation format to decode; we check the challenge, the site, the "user verified" flag and the signature.
import { VA_NAME } from '../core/brand.js';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { BASE_URL } from '../core/config.js';
import { q } from '../core/db.js';
import { bad, json, sqlSafe } from '../core/lib.js';
import { startSession, isUnlocked, limitHere } from '../core/auth.js';

const RP_ID = new URL(BASE_URL).hostname; // passkeys only work on this exact site name
const ORIGIN = new URL(BASE_URL).origin;
const ALGS = { [-7]: 'sha256', [-257]: 'sha256', [-8]: null }; // ES256, RS256, Ed25519 (null: Ed25519 hashes internally)

// One-time challenges, so an old passkey answer can't be replayed. shortcut: kept in memory, fine for one server process.
const challenges = new Map(); // challenge -> { userId (adding) or null (logging in), expires }
function newChallenge(userId) {
  for (const [c, v] of challenges) if (v.expires < Date.now()) challenges.delete(c);
  const challenge = randomBytes(32).toString('base64url');
  challenges.set(challenge, { userId, expires: Date.now() + 5 * 60e3 });
  return challenge;
}

const sha256 = (data) => createHash('sha256').update(data).digest();
const FAILED = 'The passkey check failed. Try again.';

// Checks what every passkey answer has in common, and returns the signed bytes' parts.
function checkAnswer(f, type, userId) {
  let clientDataJSON, clientData, authData;
  try {
    clientDataJSON = Buffer.from(String(f.clientDataJSON), 'base64url');
    clientData = JSON.parse(clientDataJSON);
    authData = Buffer.from(String(f.authenticatorData), 'base64url');
  } catch {
    bad(FAILED);
  }
  const challenge = challenges.get(clientData?.challenge);
  challenges.delete(clientData?.challenge);
  if (!challenge || challenge.expires < Date.now() || challenge.userId !== userId) bad('That took too long. Try again.');
  if (clientData.type !== type || clientData.origin !== ORIGIN) bad(FAILED);
  // authenticator data: 32 bytes hash of the site name, 1 byte flags (0x01 user present, 0x04 user verified), 4 bytes counter
  if (authData.length < 37 || !authData.subarray(0, 32).equals(sha256(RP_ID)) || (authData[32] & 0x05) !== 0x05) bad(FAILED);
  return { authData, clientHash: sha256(clientDataJSON) };
}

export default {
  // Adding a passkey (logged-in pilot). The browser asks for the fingerprint / PIN, then sends us the new public key.
  // Both steps need account settings opened with the password first, so a stolen session can't add its own way back in.
  'POST /api/passkey/add-options': async (req, res, user) => {
    if (!await isUnlocked(req)) bad('Open account settings and enter your password first.');
    await limitHere(req, 'passkey');
    json(res, {
      challenge: newChallenge(user.id), rpId: RP_ID, rpName: VA_NAME, userId: Buffer.from(`vqfa-${user.id}`).toString('base64url'),
      name: user.email, displayName: user.name,
      exclude: (await q('SELECT id FROM passkeys WHERE user_id = ?').all(user.id)).map((p) => p.id), // don't add the same one twice
    });
  },

  'POST /api/passkey/add': async (req, res, user, f) => {
    if (!await isUnlocked(req)) bad('Open account settings and enter your password first.');
    checkAnswer(f, 'webauthn.create', user.id);
    const alg = Number(f.alg);
    if (!(alg in ALGS) || !/^[\w-]{16,1400}$/.test(String(f.id))) bad('This passkey type is not supported. Try another device.');
    let key;
    try {
      key = createPublicKey({ key: Buffer.from(String(f.publicKey), 'base64url'), format: 'der', type: 'spki' }).export({ format: 'der', type: 'spki' });
    } catch {
      bad('This passkey type is not supported. Try another device.');
    }
    const name = String(f.name || '').trim().slice(0, 40) || 'Passkey';
    await sqlSafe(async () => await q('INSERT INTO passkeys (id, user_id, public_key, alg, name, created) VALUES (?, ?, ?, ?, ?, ?)')
      .run(String(f.id), user.id, key, alg, name, Date.now()), 'That passkey is already added.');
    json(res, { ok: true });
  },

  // Logging in: the browser lets the pilot pick one of their passkeys for this site, so no email is needed.
  'POST /api/passkey/login-options': async (req, res) => {
    await limitHere(req, 'passkey'); // each challenge is kept in memory for 5 minutes
    json(res, { challenge: newChallenge(null), rpId: RP_ID });
  },

  'POST /api/passkey/login': async (req, res, user, f) => {
    const { authData, clientHash } = checkAnswer(f, 'webauthn.get', null);
    const key = await q('SELECT * FROM passkeys WHERE id = ?').get(String(f.id));
    if (!key) bad(`This passkey is not on any ${VA_NAME} account. Log in another way, then add it on your dashboard.`);
    let ok = false;
    try {
      ok = verify(ALGS[key.alg], Buffer.concat([authData, clientHash]),
        { key: key.public_key, format: 'der', type: 'spki' }, Buffer.from(String(f.signature), 'base64url'));
    } catch { /* malformed signature: ok stays false */ }
    const count = authData.readUInt32BE(33);
    // Many passkeys always send 0. A counter that doesn't go up when it's used means the key was copied.
    if (!ok || (count && count <= key.sign_count)) bad(FAILED);
    await q('UPDATE passkeys SET sign_count = ?, last_used = ? WHERE id = ?').run(count, Date.now(), key.id);
    const account = await q('SELECT suspended FROM users WHERE id = ?').get(key.user_id);
    if (account.suspended) bad('This account is suspended. Contact staff on Discord.');
    await startSession(req, res, key.user_id, { strong: true, json: true }); // the email step still applies if it's unconfirmed
  },

};
