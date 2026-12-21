// Authenticator-app codes (TOTP, RFC 6238): the 6-digit codes Google Authenticator, Authy, 1Password etc. show.
import { VA_NAME } from './brand.js';
import { createHmac, randomBytes } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// 32 base32 characters = 160 random bits, the size RFC 4226 recommends.
export const newSecret = () => [...randomBytes(32)].map((b) => BASE32[b & 31]).join('');
export const isSecret = (s) => /^[A-Z2-7]{32}$/.test(s);

function decode(secret) {
  const bits = [...secret].map((c) => BASE32.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
}

// The code for one 30-second time step.
export function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', decode(secret)).update(counter).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}

export const stepNow = (now = Date.now()) => Math.floor(now / 30000);

// The time step `code` matches (allowing 30 s of phone clock drift either way), or null.
// Steps up to `lastUsed` are refused, so a code can't be used twice.
export function checkCode(secret, code, lastUsed = 0, now = Date.now()) {
  const step = stepNow(now);
  const clean = String(code ?? '').replace(/\s/g, '');
  return [step - 1, step, step + 1].find((s) => s > (lastUsed ?? 0) && codeAt(secret, s) === clean) ?? null;
}

export const appLink = (secret, email) =>
  `otpauth://totp/${encodeURIComponent(VA_NAME)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(VA_NAME)}`;
