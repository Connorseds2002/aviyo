// Logged-in pilots: dashboard, leaderboard, bookings, profile, API key, manual claims, Discord link, log out.
import { VA_NAME, VA_SLUG } from '../../../core/brand.js';
import { PREFIX, DISCORD, GOOGLE } from '../../../core/config.js';
import { q } from '../../../core/db.js';
import { html, json, redirect, send, bad, isEmail, networkId, httpUrl, toId, sqlSafe, HttpError, EMAIL_TAKEN, when } from '../../../core/lib.js';
import { randomToken, endSession, permsOf, isStaff, removeLoginWay, checkPassword, sessionAge, isUnlocked, reserveTry, loginSucceeded, NO_PASSWORD, APP_DAYS, newApiKey } from '../../../core/auth.js';
import { metar, simbriefOfp, simbriefDispatchUrl, syncPilot, discordPilot } from '../../../core/external.js';
import { logError } from '../../../core/errors.js';
import { parseReport, saveReport } from '../../../core/pireps.js';
import { pilotMessages } from '../../../core/flight-messages.js';
import { bookingsFor, activeRoutes, locationOf, pilotId, totalsOf, rankOf, round1, allRanks, pickRank, totalsOfMany } from '../../../core/data.js';
import { staffAmong } from '../../../core/staff.js';
import { bookRoute, openAutolandQuestion } from '../../../core/booking.js';
import { transferSection, saveTransfer } from './transfer.js';
import { layout, postButton, metarList, oauthButton, reportTable, routeSearch } from '../../views.js';

const bookingsSection = async (bookings, weather, here) => {
  // Routes leaving from where the pilot is, so the next leg is one click away.
  const next = here ? (await activeRoutes()).filter((r) => r.dep === here && !bookings.some((b) => b.flight === r.flight)).slice(0, 5) : [];
  return html`<section class="card"><h2>My bookings</h2>
${bookings.length ? html`<ul class="list">${bookings.map((b) => html`<li>
<b>${b.flight}</b> ${b.dep} → ${b.arr} · ${b.aircraft}
<a class="btn small" href="${simbriefDispatchUrl(b)}" target="_blank" rel="noopener">Plan in SimBrief</a>
${postButton('/bookings/cancel', { id: b.id }, 'Cancel', 'small danger')}</li>`)}</ul>`
    : html`<p class="muted">No bookings yet.</p>`}
${next.length ? html`<h3>Fly next from ${here}</h3><ul class="list">${next.map((r) => html`<li>
<b>${r.flight}</b> ${r.dep} → ${r.arr} <span class="muted">${r.arr_name}</span> · ${r.aircraft}
${postButton('/book', { route_id: r.id }, 'Book', 'small alt')}</li>`)}</ul>` : ''}
<p><a class="btn alt" href="/book">Book on the globe</a></p>
${routeSearch('')}
${weather.length ? html`<h3>Weather at your airports</h3>${metarList(weather)}` : ''}</section>`;
};

// `full` is the pilot's "full" SimBrief layout preference: adds the alternate and the reserve fuel.
const simbriefSection = (ofp, full = false) => (ofp ? html`<section class="card"><h2>Latest SimBrief OFP</h2>
<p><b>${ofp.general?.icao_airline}${ofp.general?.flight_number}</b>
${ofp.origin?.icao_code} → ${ofp.destination?.icao_code} · ${ofp.aircraft?.icao_code}
· ramp fuel ${ofp.fuel?.plan_ramp} ${ofp.params?.units}</p>
${full ? html`<p>Alternate ${ofp.alternate?.icao_code || '–'} · reserve fuel ${ofp.fuel?.reserve ?? '–'} ${ofp.params?.units}</p>` : ''}
<p><code>${ofp.general?.route}</code></p></section>` : '');

// A manual claim. `typed` and `error` come back when a claim didn't save: what was typed is shown again, with the reason.
const claimForm = (bookings, typed = {}, error = '') => html`<details${error ? html` open` : ''}><summary>ACARS didn't record a flight? Claim it manually</summary>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}
<form method="post" action="/claim" class="row">
<label>Flight <input name="flight" required placeholder="${PREFIX}1" value="${typed.flight ?? ''}"></label>
<label>From <input name="dep" required placeholder="YSSY" value="${typed.dep ?? ''}"></label>
<label>To <input name="arr" required placeholder="YMML" value="${typed.arr ?? ''}"></label>
<label>Aircraft <input name="aircraft" placeholder="B738" value="${typed.aircraft ?? ''}"></label>
<label>Minutes <input name="flight_time_min" type="number" min="1" required value="${typed.flight_time_min ?? ''}"></label>
<label>Fuel kg <input name="fuel_kg" type="number" min="0" value="${typed.fuel_kg ?? ''}"></label>
<label>Landing fpm <input name="landing_rate" type="number" value="${typed.landing_rate ?? ''}"></label>
${bookings.length ? html`<label>Booking <select name="booking_id"><option value="">None</option>
${bookings.map((b) => html`<option value="${b.id}"${String(b.id) === String(typed.booking_id ?? '') ? html` selected` : ''}>${b.flight} ${b.dep}-${b.arr}</option>`)}</select></label>` : ''}
<label class="wide">Proof link (screenshot, VATSIM/IVAO log) <input name="proof" type="url" required placeholder="https://" value="${typed.proof ?? ''}"></label>
<button>Submit claim</button></form></details>`;

// The profile form. `typed` and `error` come back when a save didn't go through: what was typed is shown again, and nothing was saved.
const profileSection = (user, typed = null, error = '') => {
  const v = typed ?? user;
  return html`<section class="card"><h2>Profile</h2>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}
<form method="post" action="/profile" class="stack">
<label>Name <input name="name" value="${v.name}" required maxlength="60"></label>
<label>Email <span class="muted">(changing it means confirming the new one with a code${user.totp_secret ? '; open account settings first, for your 2FA code' : ''})</span>
 <input name="email" type="email" value="${v.email}" required autocomplete="email"></label>
${user.pass === NO_PASSWORD ? '' : html`<label>Current password <span class="muted">(only needed to change your email)</span>
 <input name="current_password" type="password" autocomplete="current-password"></label>`}
<label>VATSIM CID <input name="vatsim" value="${v.vatsim}" inputmode="numeric" pattern="\\d*"></label>
<label>IVAO VID <input name="ivao" value="${v.ivao}" inputmode="numeric" pattern="\\d*"></label>
<label>SimBrief username <input name="simbrief" value="${v.simbrief}" maxlength="40"></label>
<button>Save</button></form></section>`;
};

// In account settings: a linked account is a way to log in, so linking one needs the password first (GET /auth/<provider>).
const linkedSection = (user) => (DISCORD.clientId || GOOGLE.clientId ? html`<section class="card"><h2>Discord and Google</h2>
${DISCORD.clientId ? html`<h3>Discord</h3>${user.discord_id
    ? html`<p>Linked. Our bot gives you the Pilot role, your rank's role and any staff roles that match your account here.</p>
${postButton('/auth/discord/unlink', {}, 'Unlink Discord', 'alt')}`
    : html`<p>${oauthButton('discord', 'Link Discord')}</p>`}` : ''}
${GOOGLE.clientId ? html`<h3>Google</h3>${user.google_id
    ? html`<p>Linked. You can log in with Google.</p>${postButton('/auth/google/unlink', {}, 'Unlink Google', 'alt')}`
    : html`<p>${oauthButton('google', 'Link Google')}</p>`}` : ''}</section>` : '');

// Every vQFA ACARS app logged in to this account (auth.js app_logins). id = the stored sha256, not the app's token.
const appsSection = async (user) => {
  const apps = await q('SELECT token, created, last_used FROM app_logins WHERE user_id = ? AND expires > ? ORDER BY last_used DESC').all(user.id, Date.now());
  return html`<section class="card"><h2>ACARS apps</h2>
<p>${VA_NAME} ACARS on each computer that's logged in to your account. A login ends after ${APP_DAYS} days without use.
Don't recognise one? Sign it out and change your password.</p>
${apps.length ? html`<ul class="list">${apps.map((a) => html`<li><span>Logged in ${when(a.created)} <span class="muted">· last used ${when(a.last_used)}</span></span>
${postButton('/acars/signout', { id: a.token }, 'Sign out', 'small alt', 'Sign out this app? It will need to log in again.')}</li>`)}</ul>`
    : html`<p class="muted">No apps logged in.</p>`}</section>`;
};

export const passkeySection = async (user) => {
  const keys = await q('SELECT id, name, created, last_used FROM passkeys WHERE user_id = ? ORDER BY created').all(user.id);
  return html`<section class="card"><h2>Passkeys</h2>
<p>Log in with your phone's or computer's fingerprint, face or PIN instead of a password. It counts as two-factor login.</p>
${keys.length ? html`<ul class="list">${keys.map((k) => html`<li><b>${k.name}</b>
<span class="muted">added ${when(k.created)}${k.last_used ? html`, last used ${when(k.last_used)}` : ''}</span>
${postButton('/passkeys/delete', { id: k.id }, 'Remove', 'small alt', 'Remove this passkey?')}</li>`)}</ul>` : ''}
<div class="row" id="passkey-add"><label>Name <input id="passkey-name" maxlength="40" placeholder="My phone"></label>
<button type="button" id="add-passkey">Add a passkey</button></div>
<p class="error" id="passkey-error" role="alert"></p><script src="/passkey.js"></script></section>`;
};

export const twoFactorSection = async (user) => html`<section class="card"><h2>Two-factor login (2FA)</h2>
${user.totp_secret
    ? html`<p>On. You'll be asked for a code from your authenticator app each time you log in.</p>
${await isStaff(user) ? html`<p class="muted">Staff accounts must keep 2FA on.</p>`
        : html`<details><summary>Turn off 2FA</summary><form method="post" action="/2fa/off" class="row">
<label>Current code <input name="code" class="code" required inputmode="numeric" autocomplete="one-time-code"></label>
<button class="alt">Turn off</button></form></details>`}`
    : html`<p>Add a code from an authenticator app to every login, so a stolen password isn't enough.</p>
<p><a class="btn" href="/2fa/setup">Turn on 2FA</a></p>`}</section>`;

// Unlinking the only way to log in would lock the pilot out (accounts made with Discord/Google have no password).
async function unlink(req, user, column) {
  if (!await isUnlocked(req)) bad('Open account settings and enter your password first.');
  await removeLoginWay(user.id, 'This is your only way to log in, so it cannot be unlinked.',
    async (tx) => await tx(`UPDATE users SET ${column} = NULL WHERE id = ?`).run(user.id));
}

// The dashboard. `shown` is what a save that failed had typed, and why it failed (POST /profile and POST /claim).
const autolandNotice = async (user) => {
  const asked = await openAutolandQuestion(user.id);
  return asked ? html`<section class="card" role="alert"><h2>A question about ${asked.flight}</h2>
<p>${VA_NAME} ACARS saw the autopilot on when ${asked.flight} touched down. <a href="/pirep?id=${asked.id}">Tell staff why it was an autoland</a>.
You can book your next flight once you've answered.</p></section>` : '';
};

async function dashboardPage(user, shown = {}) {
  const bookings = (await bookingsFor(user.id, await locationOf(user))).reverse(); // newest first
  const pireps = await q('SELECT * FROM pireps WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(user.id);
  const messages = await pilotMessages(user.id);
  const [weather, ofp] = await Promise.all([
    metar(bookings.flatMap((b) => [b.dep, b.arr])),
    user.simbrief ? simbriefOfp(user.simbrief) : null,
  ]);
  const totals = await totalsOf(user.id), { rank, next } = await rankOf(totals);
  return await layout('Dashboard', user, html`<h1>Welcome, ${user.name}</h1>
<p class="muted">Pilot ID <b>${pilotId(user)}</b>${rank ? html` · <b>${rank.name}</b>` : ''} · ${round1(totals.hours)} hours and ${totals.points} points from accepted flights${await q("SELECT 1 FROM transfers WHERE user_id = ? AND status = 'approved'").get(user.id) ? ' and your vAMSYS transfer' : ''}.
${next ? html`Next rank: ${next.name}${next.min_hours > totals.hours ? ` in ${round1(next.min_hours - totals.hours)} more hours` : ''} (at ${next.min_hours} hours${next.min_points ? ` / ${next.min_points} points` : ''}).` : ''}</p>
${user.terms_accepted ? '' : html`<section class="card"><h2>Our terms and privacy policy</h2>
<p>We've published <a href="/terms">terms of use</a> and a <a href="/privacy">privacy policy</a>. Please read them and confirm.</p>
${postButton('/terms/accept', {}, 'I agree to the terms')}</section>`}
${await autolandNotice(user)}
${await bookingsSection(bookings, weather, await locationOf(user))}
${simbriefSection(ofp, user.ofp_format === 'full')}
<section class="card"><h2>My PIREPs</h2>
${pireps.length ? await reportTable(pireps, false, undefined, !!user.imperial) : html`<p class="muted">No flights filed yet. Fly a booking with <a href="/acars">${VA_NAME} ACARS</a>.</p>`}
${claimForm(bookings, shown.claim, shown.claimError)}</section>
${await transferSection(user, shown.transfer, shown.transferError)}
${profileSection(user, shown.profile, shown.profileError)}
${await appsSection(user)}
${messages.length ? html`<section class="card"><h2>Messages from your flights</h2>
<p class="muted">Messages you sent from ${VA_NAME} ACARS during a flight. Staff reply here and in the app.</p>
<ul class="list">${messages.map((m) => html`<li><b>${m.label}</b> · ${m.dep} → ${m.arr} · ${when(m.created)}${m.pirep_id ? html` · PIREP #${m.pirep_id}` : html` · ${m.closed ? 'flight not filed' : 'not filed yet'}`}
<br>${m.body}<br>${m.staff_reply ? html`<span><b>Staff:</b> ${m.staff_reply}</span>` : html`<span class="muted">Waiting for staff</span>`}</li>`)}</ul></section>` : ''}
<section class="card"><h2>Account settings</h2><p>Passkeys, two-factor login, linking Discord or Google, your API key, your data and deleting your account are in <a href="/account">account settings</a>. You'll be asked for your password (and 2FA code) first.</p></section>`);
}

// Saves the profile form. A problem throws a 400 with a message for the pilot, and then nothing has been changed:
// every check (network IDs, the password for an email change, the email being free) runs before the first UPDATE.
async function saveProfile(req, user, f) {
  const name = String(f.name || '').trim().slice(0, 60) || user.name;
  const simbrief = String(f.simbrief || '').trim().slice(0, 40) || null;
  const email = String(f.email ?? user.email).trim().toLowerCase();
  const vatsim = networkId(f.vatsim), ivao = networkId(f.ivao);
  if (!isEmail(email)) bad('Enter a valid email');
  // A new email plus "Forgot password" would hand over the account, so a stolen session or password isn't enough:
  // prove it's you with the current password, or (Discord/Google accounts, no password) a login in the last 10 minutes.
  if (email !== user.email) {
    if (user.pass === NO_PASSWORD) {
      if (await sessionAge(req) > 10 * 60e3) bad('To change your email, log out and log in again with Discord or Google, then change it within 10 minutes.');
    } else {
      if (!await reserveTry(user.email)) bad('Too many wrong passwords. Try again in 15 minutes.');
      if (!(await checkPassword(String(f.current_password || '').slice(0, 257), user.pass))) bad('To change your email, enter your current password.');
      await loginSucceeded(user.email);
    }
    if (user.totp_secret && !await isUnlocked(req)) bad('To change your email, open account settings first (it asks for your 2FA code), then change it here within 10 minutes.');
    if (await q('SELECT 1 FROM users WHERE email = ? AND id != ?').get(email, user.id)) bad(EMAIL_TAKEN);
  }
  await q('UPDATE users SET name = ?, vatsim = ?, ivao = ?, simbrief = ? WHERE id = ?').run(name, vatsim, ivao, simbrief, user.id);
  // A new email must be confirmed before the pilot can carry on (the login goes back to the "confirm your email" step).
  // A reset link sent to the old address ends here: opening one confirms the address (POST /reset).
  if (email !== user.email) await sqlSafe(async () => await q('UPDATE users SET email = ?, email_verified = NULL, email_code = NULL, reset_token = NULL WHERE id = ?').run(email, user.id), EMAIL_TAKEN);
  await syncPilot(user.id); // new nickname; an unconfirmed new email loses the role until confirmed
}

export default {
  'GET /dashboard': (req, res, user) => {
    // Every login ends here. A pilot who was connecting the ACARS app goes back to that page (only ever that page: no open redirect).
    if (/(?:^|;\s*)next=acars(?:;|$)/.test(req.headers.cookie || '')) return redirect(res, '/acars/connect', { 'set-cookie': 'next=; Path=/; Max-Age=0' });
    return dashboardPage(user);
  },

  // Top 20 pilots by hours and by points from accepted flights, this month (UTC) and all time.
  'GET /leaderboard': async (req, res, user) => {
    const now = new Date(), monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const top = async (order, since) => await q(`SELECT u.*, SUM(p.flight_time_min) / 60.0 hours, SUM(p.points) points
      FROM pireps p JOIN users u ON u.id = p.user_id WHERE p.status = 'accepted' AND p.source <> 'jumpseat' AND p.created >= ? AND u.suspended = 0
      GROUP BY u.id ORDER BY ${order} DESC, u.id LIMIT 20`).all(since);
    // Names: staff see everyone's; a member sees only their own. Everyone else sees the pilot ID.
    const staff = (await permsOf(user)).size > 0;
    // Each pilot's rank (the honorary one if they chose to show it). Worked out for every listed pilot together, in a few queries.
    const ranks = await allRanks(), shown = new Map();
    const rankAll = async (boards) => {
      const rows = [...new Map(boards.flat().map((r) => [r.id, r])).values()];
      const [totals, staffIds] = await Promise.all([totalsOfMany(rows.map((r) => r.id)), staffAmong(rows)]);
      for (const r of rows) shown.set(r.id, pickRank(r, staffIds.has(r.id), ranks, totals.get(r.id) ?? { hours: 0, points: 0 })?.name ?? '–');
      for (const r of boards.flat()) r.rank = shown.get(r.id);
    };
    const board = (title, rows) => html`<section class="card"><h2>${title}</h2>${rows.length ? html`<div class="scroll" role="region" tabindex="0" aria-label="${title}"><table>
<thead><tr><th>#</th><th>Pilot ID</th><th>Name</th><th>Rank</th><th>Hours</th><th>Points</th></tr></thead><tbody>
${rows.map((r, i) => html`<tr><td>${i + 1}</td><td>${pilotId(r)}</td><td>${staff || r.id === user.id ? r.name : '–'}</td><td>${r.rank}</td><td>${round1(r.hours)}</td><td>${r.points ?? 0}</td></tr>`)}
</tbody></table></div>` : html`<p class="muted">No accepted flights yet.</p>`}</section>`;
    const boards = [await top('hours', monthStart), await top('points', monthStart), await top('hours', 0), await top('points', 0)];
    await rankAll(boards);
    return await layout('Leaderboard', user, html`<h1>Leaderboard</h1>
${board('Hours this month (UTC)', boards[0])}${board('Points this month (UTC)', boards[1])}
${board('Hours, all time', boards[2])}${board('Points, all time', boards[3])}`);
  },

  // A save that doesn't go through is shown again with what was typed and the reason. The current password is never shown back.
  'POST /profile': async (req, res, user, f) => {
    try {
      await saveProfile(req, user, f);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 400) throw e;
      return send(res, 400, (await dashboardPage(user, { profile: f, profileError: e.message })).text);
    }
    redirect(res, '/dashboard');
  },

  'POST /acars/signout': async (req, res, user, f) => {
    await q('DELETE FROM app_logins WHERE token = ? AND user_id = ?').run(String(f.id || ''), user.id); // only the pilot's own
    redirect(res, '/dashboard');
  },

  // Shown once, on this page only: the database keeps just its sha256 (auth.js).
  'POST /apikey': async (req, res, user) => !await isUnlocked(req) ? bad('Open account settings and enter your password first.') : await layout('New API key', user, html`<section class="card narrow"><h1>Your new API key</h1>
<p>Copy it now: it won't be shown again. Keep it secret, because it files flights as you. Your old key no longer works.</p>
<p><code id="apikey">${await newApiKey(user.id)}</code></p><p><a class="btn" href="/dashboard">Done</a></p></section>`),

  // A claim that doesn't save is shown again with what was typed and the reason, so nothing has to be retyped.
  'POST /claim': async (req, res, user, f) => {
    try {
      const proof = httpUrl(f.proof) ?? bad('A proof link is required for claims');
      await saveReport(user, await parseReport(f, user), 'claim', 'Claim', proof);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 400) throw e;
      return send(res, 400, (await dashboardPage(user, { claim: f, claimError: e.message })).text);
    }
    redirect(res, '/dashboard');
  },

  // Ask for vAMSYS hours and points (transfer.js). A problem shows the dashboard again with what was typed.
  'POST /transfer': async (req, res, user, f) => {
    try {
      await saveTransfer(user, f);
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 400) throw e;
      return send(res, 400, (await dashboardPage(user, { transfer: f, transferError: e.message })).text);
    }
    redirect(res, '/dashboard');
  },

  'POST /book': async (req, res, user, f) => {
    await bookRoute(user, f.route_id);
    redirect(res, '/dashboard');
  },

  'POST /bookings/cancel': async (req, res, user, f) => {
    await q("UPDATE bookings SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'booked'").run(toId(f.id), user.id);
    redirect(res, '/dashboard');
  },

  'POST /auth/discord/unlink': async (req, res, user) => {
    await unlink(req, user, 'discord_id');
    discordPilot(user.discord_id, null).catch(async (e) => await logError(e, 'Discord pilot role', user.id));
    await q('UPDATE users SET discord_perms = NULL, discord_roles = NULL, rank_id = NULL WHERE id = ?').run(user.id); // rank_id: a newly linked account gets its rank role
    redirect(res, '/dashboard');
  },

  'POST /auth/google/unlink': async (req, res, user) => {
    await unlink(req, user, 'google_id');
    redirect(res, '/dashboard');
  },

  'POST /terms/accept': async (req, res, user) => {
    await q('UPDATE users SET terms_accepted = ? WHERE id = ?').run(Date.now(), user.id);
    redirect(res, '/dashboard');
  },

  // Everything we hold about this pilot, as JSON (privacy law: right of access and portability).
  // Never the password hash or login secrets: a leaked export mustn't be enough to log in.
  'GET /account/export': async (req, res, user) => {
    if (!await isUnlocked(req)) bad('Open account settings and enter your password first.');
    const { pass, totp_secret, email_code, totp_ok, apikey, reset_token, ...profile } = user;
    profile.two_factor = !!totp_secret;
    profile.passkeys = await q('SELECT name, created, last_used FROM passkeys WHERE user_id = ?').all(user.id);
    res.setHeader('content-disposition', `attachment; filename="my-${VA_SLUG}-data.json"`);
    json(res, {
      profile,
      // The ACARS apps logged in to this account: when each was connected, last used and when it ends. Never their login tokens.
      acars_logins: await q('SELECT created, last_used, expires FROM app_logins WHERE user_id = ?').all(user.id),
      bookings: await q('SELECT * FROM bookings WHERE user_id = ?').all(user.id),
      pireps: await q('SELECT * FROM pireps WHERE user_id = ?').all(user.id),
      // Comments on their flights, theirs and staff's (who on staff isn't shown, as on the flight's page).
      pirep_comments: await q(`SELECT c.pirep_id, c.staff, c.action, c.body, c.created FROM pirep_comments c JOIN pireps p ON p.id = c.pirep_id
        WHERE p.user_id = ? ORDER BY c.id`).all(user.id),
      flight_messages: await q('SELECT kind, body, dep, arr, created, pirep_id, staff_reply, replied FROM flight_messages WHERE user_id = ?').all(user.id),
      vamsys_transfers: await q('SELECT id, old_id, hours, points, proof, note, status, approved_hours, approved_points, staff_note, reviewed, created FROM transfers WHERE user_id = ?').all(user.id),
      live_position: await q('SELECT * FROM positions WHERE user_id = ?').get(user.id) ?? null,
      flight_path: await q('SELECT callsign, lat, lon, at FROM track WHERE user_id = ?').all(user.id),
      holidays: await q("SELECT DATE_FORMAT(starts, '%Y-%m-%d') AS starts, days FROM holidays WHERE user_id = ?").all(user.id),
      network_requests: await q('SELECT network, created FROM network_requests WHERE user_id = ?').all(user.id),
    });
  },

  // Bookings, PIREPs, positions and sessions go with it (ON DELETE CASCADE in db.js).
  'POST /account/delete': async (req, res, user) => {
    if (!await isUnlocked(req)) bad('Open account settings and enter your password first.');
    if (user.admin) bad('Full admins: give another pilot full admin first, then ask them to remove your admin rights.');
    await q('DELETE FROM users WHERE id = ?').run(user.id);
    discordPilot(user.discord_id, null).catch(async (e) => await logError(e, 'Discord pilot role'));
    await endSession(req, res);
  },

  'POST /logout': async (req, res) => await endSession(req, res),
};

// The account-settings cards that need the password (and 2FA code) first: see GET /account in members/profile.js.
export const sensitiveSections = async (user) => html`${await twoFactorSection(user)}
${await passkeySection(user)}
${linkedSection(user)}
<section class="card"><h2>ACARS API key</h2><p>${VA_NAME} ACARS logs in by itself with "Log in", so it doesn't need this. It's for other clients. Keep it secret: it files flights as you.</p>
<p class="muted">Your key is stored scrambled, so it can't be shown again after it's made. Lost it, or think someone has seen it?
Generate a new one: the old key stops working straight away.</p>
${postButton('/apikey', {}, 'Generate new key', 'alt', 'Make a new API key? Clients using the old one will stop working.')}</section>
<section class="card"><h2>Your data</h2><p><a class="btn alt" href="/account/export" download>Download my data</a></p></section>
<section class="card"><h2>Delete my account</h2><p>Removes your profile, bookings, flights and claims for good.
Backup copies are overwritten within 14 days. See the <a href="/privacy">privacy policy</a>.</p>
${postButton('/account/delete', {}, 'Delete my account', 'danger', 'Delete your account and all your flights? This cannot be undone.')}</section>
`;
