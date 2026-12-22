// Joining and logging in: email + password, Discord or Google.
// After any of these the login is only half done until the email is confirmed and any 2FA code entered (see verify.js).
import { VA_NAME } from '../../../core/brand.js';
import { BASE_URL, DISCORD, GOOGLE, TURNSTILE } from '../../../core/config.js';
import { q, transaction } from '../../../core/db.js';
import { HttpError, bad, isEmail, html, redirect, send, sqlSafe, passwordError, PASSWORD_MIN, PASSWORD_MAX, EMAIL_TAKEN } from '../../../core/lib.js';
import { sessionId, hashPassword, checkPassword, oldHash, randomToken, startSession, continuePage, reserveTry, loginSucceeded, NO_PASSWORD,
  sendPasswordReset, sha256, RESET_MINUTES, secureCookie, hashAllowed, TOO_MANY_HERE, endAppLogins, closeOldWays, isStaff, isUnlocked, limitHere } from '../../../core/auth.js';
import { getJSON, syncPilot, verifyTurnstile } from '../../../core/external.js';
import { welcome } from '../../../core/notify.js';
import { layout, authForm, agreeBox } from '../../views.js';
import { logError } from '../../../core/errors.js';

// `typed`: the name and email the visitor entered, shown again after an error so nothing has to be retyped (never the password).
const joinPage = async (error, user = null, typed = {}) => await layout('Join', user, authForm(`Join ${VA_NAME}`, '/register', error, true, typed));
const loginPage = async (error, user = null, typed = {}) => await layout('Log in', user, authForm('Log in', '/login', error, false, typed));

// Checks shared by both ways of joining. Returns the clean values, or an error message.
async function checkJoin(f) {
  const email = String(f.email || '').trim().toLowerCase();
  const name = String(f.name || '').trim().slice(0, 60);
  if (!f.agree) return { error: 'Please agree to the terms to join.' };
  if (!isEmail(email)) return { error: 'Enter a valid email.' };
  if (!name) return { error: 'Enter your name.' };
  if (await q('SELECT 1 FROM users WHERE email = ?').get(email)) {
    return { error: 'That email is already registered. Log in, then link Discord or Google in your account settings.' };
  }
  return { email, name };
}

// The new account's session starts at the "confirm your email" step.
async function createAccount(req, res, { email, name, pass, emailVerified = null, set = {} }) {
  const isFirstUser = !await q('SELECT 1 FROM users LIMIT 1').get(); // shortcut: first account becomes admin; fine while staff set the site up first
  // sqlSafe: the same form sent twice at once. checkJoin passed both; the database takes one.
  const id = (await sqlSafe(async () => await q(`INSERT INTO users (email, name, pass, admin, apikey, created, terms_accepted, email_verified)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(email, name, pass, isFirstUser ? 1 : 0, sha256(randomToken()), Date.now(), Date.now(), emailVerified), EMAIL_TAKEN)).lastInsertRowid;
  for (const [column, value] of Object.entries(set)) await q(`UPDATE users SET ${column} = ? WHERE id = ?`).run(value, id);
  if (emailVerified) await welcome(Number(id)); // Google already confirmed the address
  await startSession(req, res, id);
}

// ---------- password reset ----------

const forgotPage = async (note, error, email = '') => await layout('Forgot password', null, html`<section class="card narrow"><h1>Forgot password</h1>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}${note ? html`<p role="status">${note}</p>` : ''}
<form method="post" action="/forgot" class="stack"><label>Email <input name="email" type="email" required maxlength="254" autocomplete="email" value="${email}"></label>
<button>Email me a reset link</button></form></section>`);

const resetAccount = async (token) => (/^[a-f0-9]{64}$/.test(token)
  ? await q('SELECT * FROM users WHERE reset_token = ? AND reset_sent > ? AND suspended = 0').get(sha256(token), Date.now() - RESET_MINUTES * 60e3)
  : null);

const resetPage = async (token, error) => await layout('Choose a new password', null, html`<section class="card narrow"><h1>Choose a new password</h1>
${error ? html`<p class="error" role="alert">${error}</p> <p><a href="/forgot">Get a new link</a></p>` : ''}
${token && await resetAccount(token) ? html`<form method="post" action="/reset" class="stack"><input type="hidden" name="token" value="${token}">
<label>New password <input name="password" type="password" required minlength="${PASSWORD_MIN}" maxlength="${PASSWORD_MAX}" autocomplete="new-password"></label>
<button>Save password</button></form>` : error ? '' : html`<p class="error">This link has expired or was already used.</p> <p><a href="/forgot">Get a new link</a></p>`}
</section>`);

// ---------- Discord and Google (OAuth) ----------

const OAUTH = {
  discord: {
    ...DISCORD, column: 'discord_id', scope: 'identify', extra: { prompt: 'none' },
    authorize: 'https://discord.com/oauth2/authorize', token: 'https://discord.com/api/oauth2/token',
    async profile(auth) {
      const me = await getJSON('https://discord.com/api/users/@me', auth);
      // Discord roles aren't read: the website decides who is staff, and the bot gives roles to match (external.js syncPilot).
      return { id: me.id, name: me.global_name || me.username, email: null, set: { discord_perms: null, discord_roles: null } };
    },
  },
  google: {
    ...GOOGLE, column: 'google_id', scope: 'openid email profile', extra: { prompt: 'select_account' },
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    async profile(auth) {
      const g = await getJSON('https://openidconnect.googleapis.com/v1/userinfo', auth);
      // Only an address Google has confirmed counts as confirmed here.
      return { id: g.sub, name: g.name, email: g.email_verified ? String(g.email).toLowerCase() : null, set: {} };
    },
  },
};
const oauthStates = new Map(); // state -> { provider, userId and session (when linking), expires }
const oauthSignups = new Map(); // token -> { provider, profile, expires }: new pilots finishing the join form
const forget = (map) => { for (const [key, v] of map) if (v.expires < Date.now()) map.delete(key); };

const finishPage = async (token, p, error) => await layout('Finish joining', null, html`<section class="card narrow"><h1>Finish joining ${VA_NAME}</h1>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}
<form method="post" action="/register/oauth" class="stack"><input type="hidden" name="token" value="${token}">
<label>Name <input name="name" required maxlength="60" value="${p.name}" autocomplete="name"></label>
<label>Email <input name="email" type="email" required value="${p.email}" autocomplete="email"></label>
<p class="muted">We'll email you a code to confirm it${p.email ? ", unless it's the address Google already confirmed" : ''}.</p>
${agreeBox}<button>Join ${VA_NAME}</button></form></section>`);

// Which account a Discord / Google profile logs into, or null for a new pilot. Tested in test.js.
// `column` is 'discord_id' or 'google_id'; `p.email` is set only when Google has confirmed the address.
export async function accountForProfile(column, p) {
  const linked = await q(`SELECT * FROM users WHERE ${column} = ?`).get(p.id);
  // isEmail first, as everywhere else an email is looked up.
  if (linked || !isEmail(p.email)) return linked ?? null;
  // Google confirmed they own this email, so link it to the account with that email.
  const account = await q('SELECT * FROM users WHERE email = ?').get(p.email);
  if (!account) return null;
  const staff = await isStaff(account);
  const mine = await transaction(async (tx) => {
    // Locked and read again: it must still have this email when it's linked.
    const now = await tx('SELECT email, email_verified FROM users WHERE id = ? FOR UPDATE').get(account.id);
    if (now?.email !== account.email) return false;
    if (!now.email_verified) { // someone else may have registered this email first
      await closeOldWays(tx, account.id, staff);
      await tx('UPDATE users SET pass = ?, email_verified = ? WHERE id = ?').run(NO_PASSWORD, Date.now(), account.id);
    }
    await tx(`UPDATE users SET ${column} = ? WHERE id = ?`).run(p.id, account.id);
    return true;
  });
  return mine ? await q('SELECT * FROM users WHERE id = ?').get(account.id) : null;
}

const oauthRoutes = {};
for (const [provider, o] of Object.entries(OAUTH)) {
  const callback = `${BASE_URL}/auth/${provider}/callback`;

  // Starts "Log in / Join with ..." (visitor) or "Link ..." (logged-in pilot, from account settings).
  oauthRoutes[`GET /auth/${provider}`] = async (req, res, user) => {
    if (!o.clientId) throw new HttpError(404, `${provider} login is not set up`);
    if (user && !await isUnlocked(req)) return redirect(res, '/account'); // so a stolen session can't add its own way back in
    await limitHere(req, 'oauth'); // each one is kept in memory for 10 minutes
    const state = randomToken();
    forget(oauthStates);
    oauthStates.set(state, { provider, userId: user?.id ?? null, session: user && sessionId(req), expires: Date.now() + 10 * 60e3 });
    const url = `${o.authorize}?${new URLSearchParams({
      client_id: o.clientId, response_type: 'code', scope: o.scope, redirect_uri: callback, state, ...o.extra,
    })}`;
    // Lax so it survives the redirect back; ties the callback to this browser (stops login CSRF).
    redirect(res, url, { 'set-cookie': `dstate=${state}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600${secureCookie(req)}` });
  };

  oauthRoutes[`GET /auth/${provider}/callback`] = async (req, res, user, f) => {
    const login = oauthStates.get(f.state);
    oauthStates.delete(f.state);
    const sameBrowser = (req.headers.cookie || '').includes(`dstate=${f.state}`);
    if (!login || login.provider !== provider || login.expires < Date.now() || !sameBrowser || !f.code) bad('Login expired. Try again.');

    const tokens = await fetch(o.token, {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({
        client_id: o.clientId, client_secret: o.clientSecret, grant_type: 'authorization_code', code: f.code, redirect_uri: callback,
      }),
    }).then((r) => (r.ok ? r.json() : bad('Login failed. Try again.')));
    const p = await o.profile({ authorization: `Bearer ${tokens.access_token}` });
    const set = async (id) => { for (const [c, v] of Object.entries(p.set)) await q(`UPDATE users SET ${c} = ? WHERE id = ?`).run(v, id); };

    if (login.userId) { // linking from account settings
      // Only while the login that started it still exists: a password reset in between ends it.
      const { changes } = await sqlSafe(async () => await q(`UPDATE users SET ${o.column} = ? WHERE id = ? AND EXISTS (SELECT 1 FROM sessions WHERE token = ? AND user_id = users.id)`)
        .run(p.id, login.userId, login.session), 'That account is already linked to another pilot. Unlink it there first.');
      if (!changes) bad('Login expired. Try again.');
      await set(login.userId);
      await syncPilot(login.userId);
      return send(res, 200, continuePage('/account'));
    }

    const account = await accountForProfile(o.column, p);
    if (!account) { // new pilot: ask for name, email and agreement
      const token = randomToken();
      forget(oauthSignups);
      oauthSignups.set(token, { provider, profile: p, expires: Date.now() + 30 * 60e3 });
      return await finishPage(token, { name: p.name || '', email: p.email || '' });
    }
    if (account.suspended) throw new HttpError(403, 'This account is suspended.');
    await set(account.id);
    await syncPilot(account.id);
    await welcome(account.id); // Google may have just confirmed the email (accountForProfile): their welcome, if they never had it
    await startSession(req, res, account.id, { afterOAuth: true });
  };
}

export default {
  ...oauthRoutes,

  'POST /register/oauth': async (req, res, user, f) => {
    await limitHere(req, 'oauth-join', 20); // the answer says whether an email already has an account
    const signup = oauthSignups.get(f.token);
    if (!signup || signup.expires < Date.now()) bad('This sign-up expired. Start again from the Join page.');
    const { provider, profile } = signup;
    const join = await checkJoin(f);
    if (join.error) return await finishPage(f.token, { name: f.name, email: f.email }, join.error);
    if (await q(`SELECT 1 FROM users WHERE ${OAUTH[provider].column} = ?`).get(profile.id)) bad('This account already joined. Log in instead.');
    if (!oauthSignups.delete(f.token)) bad('This account already joined. Log in instead.'); // sent twice at once: the first one has it
    await createAccount(req, res, {
      ...join, pass: NO_PASSWORD,
      emailVerified: profile.email && profile.email === join.email ? Date.now() : null, // Google already confirmed it
      set: { [OAUTH[provider].column]: profile.id, ...profile.set },
    });
  },

  'GET /register': async (req, res, user) => await joinPage(null, user),
  'POST /register': async (req, res, user, f) => {
    const password = String(f.password || '');
    const typed = { name: String(f.name || '').slice(0, 60), email: String(f.email || '').slice(0, 254) }; // shown again on error
    // Captcha first, so bots can't probe which emails exist, and nothing awaits between the email check and the insert.
    if (TURNSTILE) {
      const token = String(f['cf-turnstile-response'] || '');
      if (!token) return await joinPage('Please complete the captcha.', null, typed);
      if (!(await verifyTurnstile(token).catch(() => false))) return await joinPage('Captcha failed. Please try again.', null, typed);
    }
    if (passwordError(password)) return await joinPage(passwordError(password), null, typed);
    if (!await hashAllowed(req)) return await joinPage(TOO_MANY_HERE, null, typed);
    const pass = await hashPassword(password); // before the email check, so a double-click can't slip in between it and the insert
    const join = await checkJoin(f);
    if (join.error) return await joinPage(join.error, null, typed);
    await createAccount(req, res, { ...join, pass });
  },

  // Forgot password: same answer whether or not the email has an account, so it can't be used to find members.
  'GET /forgot': async (req, res, user) => await forgotPage(),
  'POST /forgot': async (req, res, user, f) => {
    const email = String(f.email || '').trim().toLowerCase();
    if (!isEmail(email)) return await forgotPage(null, 'Enter a valid email address, like name@example.com.', String(f.email || '').slice(0, 254));
    await limitHere(req, 'forgot', 20);
    const account = await q('SELECT * FROM users WHERE email = ? AND suspended = 0').get(email);
    // Not awaited, so the answer takes as long whether or not there's an account. A failure is logged; no code is shown.
    if (account) sendPasswordReset(account).catch(async (e) => await logError(e, 'sending password reset', account.id));
    return await forgotPage("If that email has an account, we've sent it a link. Check your spam folder too.");
  },

  'GET /reset': async (req, res, user, f) => await resetPage(String(f.token || '')),
  'POST /reset': async (req, res, user, f) => {
    const token = String(f.token || '');
    const password = String(f.password || '');
    const tooWeak = passwordError(password);
    if (!tooWeak && !await hashAllowed(req)) return await resetPage(token, TOO_MANY_HERE);
    const pass = tooWeak ? null : await hashPassword(password); // hash first: no wait between the link check and its use
    const used = 'This link has expired or was already used. Ask for a new one.';
    const account = await resetAccount(token);
    if (!account) return await resetPage('', used);
    if (!pass) return await resetPage(token, tooWeak);
    // Opening the emailed link also proves they own the email. 2FA (if on) is still asked at login.
    // Only while the link is still live: used once, and not after an email change sent at the same moment.
    const staff = await isStaff(account);
    const saved = await transaction(async (tx) => {
      // A new API key as well: whoever had the old password could have read the old one.
      if (!(await tx('UPDATE users SET pass = ?, reset_token = NULL, apikey = ?, email_verified = coalesce(email_verified, ?) WHERE id = ? AND reset_token = ?')
        .run(pass, sha256(randomToken()), Date.now(), account.id, account.reset_token)).changes) return false;
      if (!account.email_verified) await closeOldWays(tx, account.id, staff);
      return true;
    });
    if (!saved) return await resetPage('', used);
    await welcome(account.id); // the reset link confirmed the email: their welcome, if they never had it
    await q('DELETE FROM sessions WHERE user_id = ?').run(account.id); // log out everywhere, in case the old password leaked
    await endAppLogins(account.id); // the ACARS apps too
    await loginSucceeded(account.email);
    return await layout('Password changed', null, html`<section class="card narrow"><h1>Password changed</h1>
<p>You can now <a href="/login">log in</a> with your new password.</p>
<p>We logged you out everywhere, and your old ACARS API key no longer works.</p>
<p>Think someone else got in? After logging in, open <b>account settings</b> and remove any passkey, Discord or Google link you don't recognise.</p></section>`);
  },

  'GET /login': async (req, res, user) => await loginPage(null, user),
  'POST /login': async (req, res, user, f) => {
    const email = String(f.email || '').trim().toLowerCase();
    const password = String(f.password || '');
    const typed = { email: String(f.email || '').slice(0, 254) }; // shown again on error (never the password)
    // Only a real email address and a password of a sensible length get as far as the database and the hashing.
    // Anything else (SQL, scripts, control characters, megabytes of text) is turned away here with a plain message.
    // Neither check says whether an account exists, so they give nothing away.
    if (!isEmail(email)) return await loginPage('Enter a valid email address, like name@example.com.', null, typed);
    if (!password || password.length > PASSWORD_MAX) return await loginPage('Wrong email or password.', null, typed);
    // Count the try before the password check, in one step, so 100 guesses sent at once can't all slip past the lock.
    if (!await reserveTry(email)) return await loginPage('Too many wrong passwords. Try again in 15 minutes.', null, typed);
    if (!await hashAllowed(req)) return await loginPage(TOO_MANY_HERE, null, typed);
    const account = await q('SELECT * FROM users WHERE email = ?').get(email);
    // The password is hashed even when there's no such account, so the reply's timing doesn't say which emails are members.
    const ok = await checkPassword(password, account?.pass ?? NO_PASSWORD);
    if (!account || !ok) return await loginPage('Wrong email or password.', null, typed);
    await loginSucceeded(email);
    let pass = account.pass;
    if (oldHash(pass)) { // upgrade to the stronger cost
      pass = await hashPassword(password);
      await q('UPDATE users SET pass = ? WHERE id = ? AND pass = ?').run(pass, account.id, account.pass);
    }
    if (account.suspended) return await loginPage('This account is suspended. Contact staff on Discord.', null, typed);
    await syncPilot(account.id); // also repairs a role someone removed by hand
    // The password may have been reset while this was checked: the old one must not start a session after that.
    if (!await q('SELECT 1 FROM users WHERE id = ? AND pass = ?').get(account.id, pass)) return await loginPage('Wrong email or password.', null, typed);
    await startSession(req, res, account.id);
  },
};
