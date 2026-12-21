// Page pieces shared by the public, member and admin pages. All text goes through html`...`, which escapes it.
import { ART, VA_NAME } from '../core/brand.js';
import { ACARS_URL, BASE_URL, PREFIX, DISCORD, GOOGLE, TURNSTILE, SUPPORT_URL, CONTACT_EMAIL } from '../core/config.js';
import { html, when, PASSWORD_MIN, PASSWORD_MAX } from '../core/lib.js';
import { isStaff } from '../core/auth.js';
import { ruleSettings } from '../core/review.js';
import { displayRank, pilotId } from '../core/data.js';
import { grade } from '../core/score.js';

// What a link to the site shows when it's shared (Discord, social media, messages): the title, this line and /og.png.
const DESCRIPTION = `${VA_NAME} virtual airline crew centre: book a flight, plan it in SimBrief, fly it on VATSIM or IVAO and let ${VA_NAME} ACARS file your report.`;

// The full page: header menu, content, footer. `user` is null for visitors.
// theme-color: the browser's bar on phones matches the header (--brand in web/assets/style.css, light and dark).
// Rank insignia drawn from the rank's place in the list: one gold stripe more for each step up; a star for an honorary rank.
const insignia = (r) => (r.honorary
  ? html`<svg class="insignia" viewBox="0 0 24 24" width="22" height="22" role="img" aria-label="Honorary rank"><path fill="#f2b705" d="M12 2l2.9 6.9 7.1.6-5.4 4.7 1.7 7.1L12 17.5 5.7 21.3l1.7-7.1L2 9.5l7.1-.6z"/></svg>`
  : html`<svg class="insignia" viewBox="0 0 24 24" width="22" height="22" role="img" aria-label="${r.stripes + 1} stripe rank">${Array.from({ length: Math.min(r.stripes + 1, 6) }, (_, i) => html`<rect x="3" y="${20 - i * 3.5}" width="18" height="2" rx="1" fill="#f2b705"/>`)}</svg>`);
// One staff check per request however many times the page asks (the header and the Admin link).
const staffChecks = new WeakMap();
const staffOf = (user) => { if (!staffChecks.has(user)) staffChecks.set(user, isStaff(user)); return staffChecks.get(user); };
const whoAmI = async (user) => {
  const rank = await displayRank(user, await staffOf(user)).catch(() => null);
  return html`<span class="who"><span>${user.name}</span> <span class="muted-bar">${pilotId(user)}${rank ? html` · ${rank.name}` : ''}</span>${rank ? insignia(rank) : ''}</span>`;
};

export const layout = async (title, user, body, head = '') => html`<!doctype html>
<html lang="en" data-va="${VA_NAME}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${VA_NAME}</title><meta name="description" content="${DESCRIPTION}">
<meta property="og:site_name" content="${VA_NAME} Crew Centre"><meta property="og:type" content="website"><meta property="og:title" content="${title} · ${VA_NAME}">
<meta property="og:description" content="${DESCRIPTION}">${ART.share ? html`<meta property="og:image" content="${BASE_URL}/og.png">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${VA_NAME} Crew Centre">
<meta name="twitter:card" content="summary_large_image">` : ''}
<meta name="theme-color" content="#161a20" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#07090b" media="(prefers-color-scheme: dark)">
${ART.square ? html`<link rel="icon" href="/acars-logo.png">` : ''}<link rel="stylesheet" href="/style.css"><script src="/site.js" defer></script>${head}</head>
<body><a class="skip" href="#main">Skip to content</a><header><a class="brand" href="/" aria-label="${VA_NAME} home">${ART.square ? html`<img src="/acars-logo.png" alt="${VA_NAME}" width="34" height="34">` : VA_NAME}</a><nav aria-label="Main">
<a href="/book">Book</a><a href="/routes">Routes</a><a href="/tours">Tours</a><a href="/events">Events</a><a href="/notams">NOTAMs</a><a href="/resources">Resources</a><a href="/partners">Partners</a><a href="/map">Live map</a>
<a href="${ACARS_URL}">ACARS</a>
${DISCORD.invite ? html`<a href="${DISCORD.invite}" rel="noopener">Discord</a>` : ''}
${user ? '' : html`<a href="/login">Log in</a><a href="/register">Join</a>`}
</nav>${user ? html`<details class="account"><summary>${await whoAmI(user)}</summary><div class="menu">
<a href="/dashboard">Dashboard</a><a href="/profile">Profile</a><a href="/leaderboard">Leaderboard</a><a href="/staff">Staff</a>${await staffOf(user) ? html`<a href="/admin">Admin</a>` : ''}
<form method="post" action="/logout"><button class="link">Log out</button></form></div></details>` : ''}</header><main id="main" tabindex="-1">${body}</main>
<footer><p>${VA_NAME} is a virtual airline for flight simulation only. Not affiliated with any real airline.</p>
<nav class="legal" aria-label="Legal"><a href="/partners">Partners</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a>${CONTACT_EMAIL ? html`<a href="mailto:${CONTACT_EMAIL}">Contact</a>` : ''}</nav></footer></body></html>`;

// A one-button form that POSTs hidden fields, optionally asking "are you sure?" first (web/assets/site.js shows the question).
// The question is a plain data attribute, never script: escaped like any other text, it can't run code whatever it contains.
export const postButton = (action, fields, label, cls = '', confirmMsg = '') => html`<form method="post" action="${action}"
 class="inline"${confirmMsg ? html` data-confirm="${confirmMsg}"` : ''}>
${Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}<button class="${cls}">${label}</button></form>`;

// A status as a dot and a word: "Active" or "Hidden". The word carries the meaning, so colour is never the only signal.
export const statusBadge = (active, on = 'Active', off = 'Hidden') => html`<span class="badge ${active ? 'ok' : 'off'}">${active ? on : off}</span>`;

// Search box for /routes (dashboard and routes page).
export const routeSearch = (value) => html`<form method="get" action="/routes" class="row" role="search">
<label>Find a route <input name="q" value="${value}" placeholder="YSSY, Melbourne, ${PREFIX}1, B738"></label><button>Search</button></form>`;

export const metarList =(metars) => (metars.length
  ? html`<ul class="metar">${metars.map((m) => html`<li><b>${m.icaoId}</b> <code>${m.rawOb}</code></li>`)}</ul>`
  : html`<p class="muted">No METARs available right now.</p>`);

// "Log in with Discord" / "Join with Google" etc. Logged-in pilots use the same links to link the account.
export const oauthButton = (provider, label) => ({ discord: DISCORD, google: GOOGLE }[provider].clientId
  ? html`<a class="btn ${provider}" href="/auth/${provider}">${label}</a>` : '');
const oauthButtons = (verb) => html`<p class="row">${oauthButton('discord', `${verb} with Discord`)} ${oauthButton('google', `${verb} with Google`)}</p>`;

// The sentence is one <span>: the label is a flex row, and every loose piece of text or link in it would become its own column.
export const agreeBox = html`<label class="check agree"><input type="checkbox" name="agree" required>
 <span>I'm 13 or older (16 in the EU/UK), I agree to the <a href="/terms" target="_blank">terms</a> and I've read the <a href="/privacy" target="_blank">privacy policy</a></span></label>`;

// Log in / Join form. `register` adds the name field. `typed` is what the visitor entered (name and email): after an error it is
// shown again, so nothing has to be retyped. The password is never shown again, and neither is the agreement tick box.
export const authForm = (title, action, error, register, typed = {}) => html`<section class="card narrow"><h1>${title}</h1>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}
<form method="post" action="${action}" class="stack">
${register ? html`<label>Name <input name="name" required maxlength="60" autocomplete="name" value="${typed.name ?? ''}"></label>` : ''}
<label>Email <input name="email" type="email" required maxlength="254" autocomplete="email" value="${typed.email ?? ''}"></label>
<label>Password <input name="password" type="password" required minlength="${PASSWORD_MIN}" maxlength="${PASSWORD_MAX}"
 autocomplete="${register ? 'new-password' : 'current-password'}"></label>
${register && TURNSTILE ? html`<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<div class="cf-turnstile" data-sitekey="${TURNSTILE.siteKey}"></div>` : ''}
${register ? agreeBox : ''}
<button>${title}</button></form>${register ? '' : html`<p><a href="/forgot">Forgot password?</a></p>
<p><button type="button" class="alt" id="passkey-login">Log in with a passkey</button></p>
<p class="error" id="passkey-error" role="alert"></p><script src="/passkey.js"></script>`}
${oauthButtons(register ? 'Join' : 'Log in')}</section>`;

// One form field for the admin table editors (see web/pages/admin/tables.js).
export function fieldInput(field, value) {
  if (field.input === 'textarea') {
    return html`<label class="wide">${field.label}
<textarea name="${field.name}" rows="3" placeholder="${field.ph}">${value}</textarea>${field.hint ? html`<small class="hint">${field.hint}</small>` : ''}</label>`;
  }
  if (field.input === 'select') {
    return html`<label>${field.label} <select name="${field.name}">${field.options.map(([v, text]) => html`<option value="${v}"${String(value ?? '') === v ? html` selected` : ''}>${text}</option>`)}</select>${field.hint ? html`<small class="hint">${field.hint}</small>` : ''}</label>`;
  }
  if (field.input === 'checkbox') {
    return html`<label class="check"><input type="checkbox" name="${field.name}" value="1"${value ? html` checked` : ''}>
 <span>${field.label}${field.hint ? html`<small class="hint">${field.hint}</small>` : ''}</span></label>`;
  }
  return html`<label>${field.label}${field.req ? html`<span class="req" aria-hidden="true">*</span>` : ''} <input name="${field.name}" type="${field.input || 'text'}" value="${value}"
 placeholder="${field.ph}"${field.list ? html` list="${field.list}"` : ''}${field.req ? html` required` : ''}>${field.hint ? html`<small class="hint">${field.hint}</small>` : ''}</label>`;
}

// ACARS touchdown and flight checks in one short line, e.g. "1.45 G · 2 touchdowns · paused 6 min · sim rate 4×".
export const telemetryLine = (p) => [p.landing_g != null && `${p.landing_g} G`, p.touchdowns > 1 && `${p.touchdowns} touchdowns`,
  p.paused_s >= 60 && `paused ${Math.round(p.paused_s / 60)} min`, p.sim_rate_max > 1 && `sim rate ${p.sim_rate_max}×`,
  p.slew && 'slew', p.refuelled && 'refuelled in the air', p.crashed && 'crashed', p.gear_up && 'gear up'].filter(Boolean).join(' · ');

// A PIREP's flight score (core/score.js) and what lost points. '' for flights without one (claims, jumpseats, older flights).
export const flightScore = (p) => {
  if (p.score == null) return '';
  let notes;
  try { notes = JSON.parse(p.score_notes ?? '[]'); } catch { notes = []; }
  return html`<b>${p.score}/100</b> (${grade(p.score)})${Array.isArray(notes) && notes.length
    ? html`<ul class="score-notes">${notes.map((n) => html`<li>${n.text} <span class="muted">−${n.points}</span></li>`)}</ul>` : ' · nothing lost points'}`;
};

// The ACARS flight log of a PIREP (core/pireps.js flightEvents): time (UTC), what happened, altitude and speed. '' if there's none.
export const flightLog = (p) => {
  let list;
  try { list = JSON.parse(p.events ?? 'null'); } catch { list = null; }
  if (!Array.isArray(list) || !list.length) return '';
  const time = (t) => new Date(t).toISOString().slice(11, 19);
  return html`<details><summary>Flight log (${list.length})</summary><div class="scroll" role="region" tabindex="0" aria-label="Flight log"><table>
<thead><tr><th>Time (UTC)</th><th>Event</th><th>Altitude</th><th>Speed</th></tr></thead><tbody>
${list.map((e) => html`<tr><td>${time(e.t)}</td><td>${e.text}</td><td>${e.alt == null ? '–' : `${e.alt} ft`}</td><td>${e.gs == null ? '–' : `${e.gs} kt`}</td></tr>`)}</tbody></table></div></details>`;
};

// A PIREP's comments (core/pireps.js pirepComments) and a box to add one. staffView: names everyone and marks staff (Admin);
// otherwise staff show as "vQFA staff" (the pilot's page). action: where the form posts.
export const commentThread = (comments, { pirepId, action, staffView = false }) => html`<section class="card"><h2>Comments</h2>
${comments.length ? html`<ul class="list">${comments.map((c) => html`<li><div><b>${c.staff ? (staffView ? `${c.name ?? 'Former staff'} (staff)` : `${VA_NAME} staff`) : (c.name ?? 'Pilot')}</b>
<span class="muted"> · ${when(c.created)}</span>${c.action ? html` · <span class="st-${c.action}">${c.action === 'accepted' ? 'Accepted' : 'Rejected'}</span>` : ''}
<p style="white-space:pre-wrap;margin:4px 0 0">${c.body}</p></div></li>`)}</ul>` : html`<p class="muted">No comments yet.</p>`}
<form method="post" action="${action}"><input type="hidden" name="id" value="${pirepId}">
<label>${staffView ? `Comment (the pilot sees it, as "${VA_NAME} staff")` : 'Add a comment for staff'} <textarea name="body" required maxlength="1000" rows="3"></textarea></label>
<button>Post comment</button></form></section>`;

// PIREP table. With `admin`, shows the pilot's name and Accept / Reject buttons instead of the status.
// divert: the review rule's distance, so the queue highlights exactly the flights the rule flags.
// href: where each flight links to: its page in the admin centre (admin) or the pilot's own page.
export const reportTable = async (rows, admin, divert, imperial = false, href = admin ? '/admin/pirep' : '/pirep') => {
  divert ??= (await ruleSettings()).get('diverted')?.threshold ?? 10;
  return html`<div class="scroll" role="region" tabindex="0" aria-label="Reports"><table><thead><tr>
${admin ? html`<th>Pilot</th>` : ''}<th>Date</th><th>Flight</th><th>Route</th><th>Time</th>
<th>Fuel</th><th>Landing</th><th>Points</th><th>Network</th><th>Type</th><th>${admin ? '' : 'Status'}</th></tr></thead><tbody>
${rows.map((p) => html`<tr>${admin ? html`<td>${p.name}</td>` : ''}
<td>${when(p.created)}</td><td><a href="${href}?id=${p.id}">${p.flight}</a></td><td>${p.dep}–${p.arr}${p.landed_nm == null ? ''
    : html`<br><small class="${p.landed_nm > divert ? 'st-rejected' : 'muted'}">landed ${p.landed_nm} nm from ${p.arr}${p.landed_nm > divert ? `, over the ${divert} nm limit` : ''}</small>`}</td><td>${p.flight_time_min} min</td>
<td>${p.fuel_kg == null ? '–' : imperial ? `${Math.round(p.fuel_kg * 2.20462)} lb` : `${p.fuel_kg} kg`}</td><td>${p.landing_rate ?? '–'} fpm${telemetryLine(p) ? html`<br><small class="muted">${telemetryLine(p)}</small>` : ''}</td><td>${p.points ?? '–'}${p.score == null ? '' : html`<br><small class="muted">score ${p.score}/100</small>`}</td><td>${p.network}</td>
<td>${p.source === 'claim'
    ? html`claim${p.proof ? html` (<a href="${p.proof}" rel="noopener nofollow" target="_blank">proof</a>)` : ''}`
    : p.source === 'jumpseat' ? 'jumpseat' : 'ACARS'}${admin && p.review_reasons ? html`<br><small class="muted">Why: ${p.review_reasons}</small>` : ''}${admin && p.autoland
    ? html`<br><small>${p.autoland_answer ? html`<b>Pilot's autoland reason:</b> ${p.autoland_answer}` : html`<i>Waiting for the pilot to explain the autoland</i>`}</small>` : ''}${admin ? flightLog(p) : ''}</td>
<td>${admin
    ? html`${postButton('/admin/pirep', { id: p.id, status: 'accepted' }, 'Accept', 'small')}
<form method="post" action="/admin/pirep" class="inline"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="status" value="rejected">
<input name="reason" required maxlength="300" placeholder="Reason (sent to the pilot)" aria-label="Reason for rejecting ${p.flight}"><button class="small alt">Reject</button></form>`
    : html`<span class="st-${p.status}">${p.status}</span>${p.status === 'rejected' && p.reject_reason ? html`<br><small>${p.reject_reason}</small>` : ''}
${p.status === 'rejected' ? html`<br><a href="${SUPPORT_URL}" target="_blank" rel="noopener">Appeal (ticket, PIREP #${p.id})</a>` : ''}`}</td></tr>`)}</tbody></table></div>`;
};
