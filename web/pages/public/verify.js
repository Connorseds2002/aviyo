// The steps between "password (or Discord / Google) accepted" and "logged in":
// confirm the email with an emailed code, enter the 2FA app code, and (staff) turn 2FA on.
// Wrong codes have their own 10-tries-per-15-minutes lock (key "code:<email>"), separate from wrong passwords,
// so someone spamming wrong passwords can't also block the code step of a Discord or Google login.
import { VA_NAME } from '../../../core/brand.js';
import { randomInt } from 'node:crypto';
import { q } from '../../../core/db.js';
import { html, bad, isEmail, redirect, sqlSafe, EMAIL_TAKEN } from '../../../core/lib.js';
import { webLogin, sessionId, reserveTry, loginSucceeded, isStaff, sha256, isUnlocked } from '../../../core/auth.js';
import { newSecret, isSecret, checkCode, appLink } from '../../../core/totp.js';
import { sendMail } from '../../../core/mail.js';
import { logError } from '../../../core/errors.js';
import { syncPilot } from '../../../core/external.js';
import { welcome } from '../../../core/notify.js';
import { layout, postButton } from '../../views.js';

const CODE_MINUTES = 15;
// Tied to the address it was sent to: if the email changes, the old code stops working.
const hash = (email, code) => sha256(`${email}:${code}`);
const codeLive = (u) => u.email_code && u.email_code_sent > Date.now() - CODE_MINUTES * 60e3;
const newAccount = (u) => u.created > Date.now() - 86400e3;
const codeKey = (u) => `code:${u.email}`;
const LOCKED = 'Too many wrong codes. Try again in 15 minutes.';

// The half-done login for this browser, or back to /login (or on to the dashboard if it's already done).
async function pending(req, res, step) {
  const login = await webLogin(req);
  if (!login) return redirect(res, '/login');
  if (login.step !== step) return redirect(res, login.step === '2fa-setup' ? '/2fa/setup' : login.step ? '/verify' : '/dashboard');
  return login.user;
}

async function sendEmailCode(u) {
  const code = String(randomInt(1e6)).padStart(6, '0');
  await q('UPDATE users SET email_code = ?, email_code_sent = ? WHERE id = ?').run(hash(u.email, code), Date.now(), u.id);
  await sendMail(u.email, `Your ${VA_NAME} code`, `Your ${VA_NAME} code is ${code}. It expires in ${CODE_MINUTES} minutes.\n\nIf you didn't ask for it, you can ignore this email.`);
}

const page = async (title, body, error, note) => await layout(title, null, html`<section class="card narrow"><h1>${title}</h1>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}${note ? html`<p role="status">${note}</p>` : ''}${body}
<form method="post" action="/logout"><button class="link">Cancel and log out</button></form></section>`);
const codeInput = html`<label>Code <input name="code" class="code" required inputmode="numeric" autocomplete="one-time-code"
 pattern="[0-9 ]{6,7}" maxlength="7" autofocus></label>`;

const emailPage = async (u, error, note) => await page('Confirm your email', html`<p>We sent a 6-digit code to <b>${u.email}</b>.
 It may take a minute, and check your spam folder.</p>
<form method="post" action="/verify" class="stack">${codeInput}<button>Confirm</button></form>
<p>${postButton('/verify/resend', {}, 'Send a new code', 'alt small')}</p>
${newAccount(u) ? html`<details><summary>Wrong email?</summary><form method="post" action="/verify/email" class="stack">
<label>Email <input name="email" type="email" required autocomplete="email"></label><button class="alt">Use this email</button></form></details>` : ''}`,
error, note);

const appPage = async (error) => await page('Two-factor code', html`<p>Enter the 6-digit code from your authenticator app.</p>
<form method="post" action="/verify" class="stack">${codeInput}<button>Log in</button></form>
<p class="muted">Lost your phone? Ask an admin to turn off 2FA on your account.</p>`, error);

// Shown to staff (forced) and to pilots turning it on from the dashboard.
const setupPage = async (u, secret, forced, error) => await layout('Turn on 2FA', null, html`<section class="card narrow"><h1>Turn on two-factor login</h1>
${forced ? html`<p><b>Staff accounts need 2FA</b> before using the site or the admin panel.</p>` : ''}
${error ? html`<p class="error" role="alert">${error}</p>` : ''}
<ol><li>Install an authenticator app, such as Google Authenticator, Microsoft Authenticator, Authy or 1Password.</li>
<li>Scan this code with it, or on your phone <a href="${appLink(secret, u.email)}">tap here</a>.
 <div id="qr" data-link="${appLink(secret, u.email)}"></div>
 Or type in this key: <code>${secret.match(/.{4}/g).join(' ')}</code></li>
<li>Enter the 6-digit code the app shows.</li></ol>
<form method="post" action="/2fa/setup" class="stack"><input type="hidden" name="secret" value="${secret}">${codeInput}
<button>Turn on 2FA</button></form>
${forced ? html`<form method="post" action="/logout"><button class="link">Cancel and log out</button></form>` : html`<p><a href="/dashboard">Back</a></p>`}
</section><script src="/qrcode.js"></script>`); // web/assets/site.js draws the QR code from #qr's data-link

// Staff who already have a passkey log in with it: their password alone must not be enough to set up a new second factor.
const usePasskeyPage = async () => await layout('Use your passkey', null, html`<section class="card narrow"><h1>Use your passkey</h1>
<p>Staff accounts need two-factor login, and yours has a passkey.</p>
<p>Log out, then choose <b>Log in with a passkey</b>.</p>
<form method="post" action="/logout"><button>Log out</button></form>
<p class="muted">Lost your passkey? Ask an admin to turn off 2FA on your account.</p></section>`);

// Staff must use 2FA, so it's forced at setup and can't be turned off by them.
async function setupUser(req, res) {
  const login = await webLogin(req);
  if (!login) return redirect(res, '/login');
  if (login.step === '2fa-setup' && await q('SELECT 1 FROM passkeys WHERE user_id = ?').get(login.user.id)) return { passkey: true };
  if (login.step === '2fa-setup' || (!login.step && !login.user.totp_secret)) return { user: login.user, forced: !!login.step };
  return redirect(res, login.step ? '/verify' : '/dashboard');
}

export default {
  'GET /verify': async (req, res) => {
    const login = await webLogin(req);
    if (!login) return redirect(res, '/login');
    if (login.step === '2fa') return await appPage();
    if (login.step !== 'email') return await pending(req, res, 'email');
    const u = login.user;
    if (codeLive(u)) return await emailPage(u);
    try {
      await sendEmailCode(u);
    } catch (e) {
      await q('UPDATE users SET email_code = NULL WHERE id = ?').run(u.id); // never sent, so don't treat it as waiting in their inbox
      return await emailPage(u, `We couldn't send the email. Try again in a few minutes, or give staff error code ${await logError(e, 'sending email code', u.id)}.`);
    }
    return await emailPage(u);
  },

  'POST /verify': async (req, res, user, f) => {
    const login = await webLogin(req);
    if (!login || !['email', '2fa'].includes(login.step)) return await pending(req, res, 'email');
    const u = login.user;
    if (!await reserveTry(codeKey(u))) return login.step === 'email' ? await emailPage(u, LOCKED) : await appPage(LOCKED);

    if (login.step === 'email') {
      const code = String(f.code || '').replace(/\s/g, '');
      if (!codeLive(u) || hash(u.email, code) !== u.email_code) {
        return await emailPage(u, codeLive(u) ? 'That code is wrong.' : 'That code has expired. Send a new one.');
      }
      // Only while this code is still the live one: an email change sent at the same moment clears it.
      if (!(await q('UPDATE users SET email_verified = ?, email_code = NULL WHERE id = ? AND email_code = ?').run(Date.now(), u.id, u.email_code)).changes) {
        return await emailPage(u, 'That code has expired. Send a new one.');
      }
      await syncPilot(u.id); // a pilot who joined with Discord gets the Pilot role now
      await welcome(u.id); // first confirmation only: the welcome email with their pilot ID
    } else {
      const step = checkCode(u.totp_secret, f.code, u.totp_last);
      if (step === null) {
        return await appPage('That code is wrong or already used. Wait for the next one.');
      }
      await q('UPDATE users SET totp_last = ? WHERE id = ?').run(step, u.id);
      await q('UPDATE sessions SET totp_ok = 1 WHERE token = ?').run(sessionId(req));
    }
    await loginSucceeded(codeKey(u));
    redirect(res, '/dashboard'); // on to the next step, if there is one
  },

  'POST /verify/resend': async (req, res) => {
    const u = await pending(req, res, 'email');
    if (!u?.id) return;
    if (u.email_code_sent > Date.now() - 60e3) return await emailPage(u, 'Please wait a minute before asking for another code.');
    await sendEmailCode(u).catch(async (e) => bad(`We couldn't send the email. Try again in a few minutes, or give staff error code ${await logError(e, 'sending email code', u.id)}.`));
    return await emailPage(u, null, 'New code sent.');
  },

  'POST /verify/email': async (req, res, user, f) => {
    const u = await pending(req, res, 'email');
    if (!u?.id) return;
    const email = String(f.email || '').trim().toLowerCase();
    if (!isEmail(email)) return await emailPage(u, 'Enter a valid email.');
    // Only for typos right after joining: otherwise a stolen password would be enough to swap in the thief's email.
    if (!newAccount(u)) return await emailPage(u, 'To change the email on an older account, contact staff.');
    if (u.email_code_sent > Date.now() - 60e3) return await emailPage(u, 'Please wait a minute before changing the email.'); // no email flooding
    await sqlSafe(async () => await q('UPDATE users SET email = ?, email_code = NULL, reset_token = NULL WHERE id = ?').run(email, u.id), EMAIL_TAKEN);
    redirect(res, '/verify'); // sends a code to the new address
  },

  // Turning 2FA on by choice needs account settings opened with the password first, so a stolen session can't enrol its own
  // factor and lock the pilot out. Staff who must set it up before anything else (s.forced) have no other way in, so they skip it.
  'GET /2fa/setup': async (req, res) => {
    const s = await setupUser(req, res);
    if (s?.passkey) return await usePasskeyPage();
    if (s?.user && !s.forced && !await isUnlocked(req)) return redirect(res, '/account');
    if (s?.user) return await setupPage(s.user, newSecret(), s.forced);
  },

  'POST /2fa/setup': async (req, res, user, f) => {
    const s = await setupUser(req, res);
    if (s?.passkey) return await usePasskeyPage();
    if (!s?.user) return;
    if (!s.forced && !await isUnlocked(req)) return redirect(res, '/account');
    const secret = String(f.secret || '');
    if (!isSecret(secret)) bad('Start again from the 2FA page.');
    if (!await reserveTry(codeKey(s.user))) return await setupPage(s.user, secret, s.forced, LOCKED);
    const step = checkCode(secret, f.code);
    if (step === null) return await setupPage(s.user, secret, s.forced, "That code didn't match. Check the time on your phone is right and try the next code.");
    await loginSucceeded(codeKey(s.user));
    await q('UPDATE users SET totp_secret = ?, totp_last = ? WHERE id = ?').run(secret, step, s.user.id);
    await q('UPDATE sessions SET totp_ok = 1 WHERE token = ?').run(sessionId(req));
    await q('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(s.user.id, sessionId(req)); // other devices log in again with 2FA
    redirect(res, '/dashboard');
  },

  // Pilots only; needs a current code so someone at an unlocked computer can't switch it off.
  'POST /2fa/off': async (req, res, user, f) => {
    if (!user.totp_secret) return redirect(res, '/dashboard');
    if (await isStaff(user)) bad('Staff accounts must keep 2FA on.');
    if (!await reserveTry(codeKey(user))) bad(LOCKED);
    const step = checkCode(user.totp_secret, f.code, user.totp_last);
    if (step === null) bad('That code is wrong or already used.');
    await loginSucceeded(codeKey(user));
    await q('UPDATE users SET totp_secret = NULL, totp_last = NULL WHERE id = ?').run(user.id);
    redirect(res, '/dashboard');
  },
};
