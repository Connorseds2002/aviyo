// Sending email through the server's sendmail program (no login needed).
// Without SENDMAIL set, emails are printed to the server log instead, for local testing.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { SENDMAIL, MAIL_FROM, BASE_URL } from './config.js';

// A live site without email can't sign anyone up, and would print reset links to the hosting logs.
if (!SENDMAIL && BASE_URL.startsWith('https://')) throw new Error('Set SENDMAIL in .env: the site needs it to email login codes (see .env.example).');
if (!SENDMAIL) console.log('SENDMAIL is not set: emails (including login codes) will be printed to this log instead of sent.');

// Long lines and non-ASCII text are safe in mail only when encoded: each part goes as base64 in 76-character lines.
// Subjects can hold a pilot's name: line breaks are removed (they would start new headers), and non-ASCII text is
// sent as an RFC 2047 encoded word, which every mail relay accepts.
export const encodeSubject = (subject) => {
  const s = String(subject).replace(/[\r\n]+/g, ' ');
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  // Each encoded word may be at most 75 characters: 45 bytes of text per word (60 in base64, plus 12), never splitting
  // a character; the words go on folded lines, which mail apps join back into one subject.
  const words = [];
  let chunk = '';
  for (const ch of s) {
    if (Buffer.byteLength(chunk + ch) > 45) { words.push(chunk); chunk = ''; }
    chunk += ch;
  }
  words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\n ');
};
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\n');

// `to` must already be checked with isEmail (no spaces or line breaks), so it can't add extra mail headers.
// `html` (optional): a designed version (see emails.js). Mail apps show it; the plain `text` is the fallback.
export function sendMail(to, subject, text, html = null) {
  if (!SENDMAIL) {
    console.log(`[mail] to ${to}: ${subject} | ${text.replace(/\n/g, ' ')}`);
    return Promise.resolve();
  }
  const boundary = `vqfa-${randomBytes(12).toString('hex')}`;
  const body = html
    ? `MIME-Version: 1.0\nContent-Type: multipart/alternative; boundary="${boundary}"\n\n`
      + `--${boundary}\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: base64\n\n${b64(`${text}\n`)}\n`
      + `--${boundary}\nContent-Type: text/html; charset=utf-8\nContent-Transfer-Encoding: base64\n\n${b64(html)}\n`
      + `--${boundary}--\n`
    : `Content-Type: text/plain; charset=utf-8\n\n${text}\n`;
  return new Promise((done, fail) => {
    // -t: recipients from the To header; -i: a line with only "." doesn't end the message.
    // timeout: a hung mail relay must not leave requests (and sendmail processes) waiting forever.
    const p = spawn(SENDMAIL, ['-t', '-i'], { timeout: 30000 });
    p.on('error', fail);
    p.on('exit', (code, signal) => (code || signal ? fail(new Error(`sendmail failed: ${code ?? signal}`)) : done())); // signal = killed by the timeout
    p.stdin.end(`From: ${MAIL_FROM}\nTo: ${to}\nSubject: ${encodeSubject(subject)}\n${body}`);
  });
}
