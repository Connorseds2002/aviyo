// A pilot's own profile: where they are, the route map, preferences and holidays, statistics, the full logbook with a page for each
// flight, and (after the password and 2FA code are entered again) account settings. Only ever the logged-in pilot's own data.
import { VA_NAME } from '../../../core/brand.js';
import { q, transaction } from '../../../core/db.js';
import { isStaff, checkPassword, sessionAge, reserveTry, loginSucceeded, unlockSession, isUnlocked, takeCode, NO_PASSWORD } from '../../../core/auth.js';
import { html, toId, found, when, redirect, bad, send } from '../../../core/lib.js';
import { pilotId, totalsOf, rankOf, round1, locationOf, clearRankCache, activeRoutes } from '../../../core/data.js';
import { airportCoords, syncRank, syncPilot, shortTitle, topPosition } from '../../../core/external.js';
import { layout, postButton, flightLog, flightScore, commentThread } from '../../views.js';
import { addComment, commentText, pirepComments } from '../../../core/pireps.js';
import { sensitiveSections } from './dashboard.js';

const NETWORKS = ['VATSIM', 'IVAO', 'Offline'];
const HOLIDAY_DAYS = 75; // days of leave a pilot can book in a calendar year
const KG_TO_LB = 2.20462;

const PAGE = 50;
const top = (rows, n = 3) => rows.slice(0, n);

// Counts as [label, n] pairs from the pilot's accepted flights, most first.
// On a PIREP's page: the autoland question while it's open, else the pilot's answer.
const autolandSection = (p) => html`<section class="card"><h2>Autoland</h2>
${p.autoland_answer ? html`<p>${VA_NAME} ACARS saw the autopilot on at touchdown. Your explanation for staff:</p><blockquote>${p.autoland_answer}</blockquote>`
  : p.status !== 'pending' ? html`<p class="muted">${VA_NAME} ACARS saw the autopilot on at touchdown. Staff have already reviewed this flight.</p>`
  : html`<p>${VA_NAME} ACARS didn't see the autopilot disconnected before touchdown, so this flight was an autoland. Please tell staff why (for example
low visibility, a CAT II/III approach, or a training exercise). <b>You can't book another flight until you answer.</b></p>
<form method="post" action="/pirep/autoland"><input type="hidden" name="id" value="${p.id}">
<label>Why was this an autoland? <textarea name="answer" required minlength="10" maxlength="1000" rows="4"></textarea></label>
<button>Send to staff</button></form>`}</section>`;

const tally = (rows, key) => {
  const counts = new Map();
  for (const r of rows) { const k = key(r); if (k) counts.set(k, (counts.get(k) ?? 0) + 1); }
  return [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
};

async function statistics(user) {
  const flights = await q("SELECT dep, arr, aircraft, flight_time_min, landing_rate, network, source, created FROM pireps WHERE user_id = ? AND status = 'accepted' AND source <> 'jumpseat'").all(user.id);
  const totals = await totalsOf(user.id), { rank, next } = await rankOf(totals);
  const rates = flights.map((f) => f.landing_rate).filter((v) => Number.isFinite(v));
  const avgRate = rates.length ? Math.round(rates.reduce((a, b) => a + Math.abs(b), 0) / rates.length) : null;
  const airports = tally(flights.flatMap((f) => [{ a: f.dep }, { a: f.arr }]), (x) => x.a);
  const months = new Map(); // last 12 months (UTC): hours flown
  const now = new Date();
  for (let i = 11; i >= 0; i--) months.set(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7), 0);
  for (const f of flights) { const m = new Date(f.created).toISOString().slice(0, 7); if (months.has(m)) months.set(m, months.get(m) + f.flight_time_min / 60); }
  const peak = Math.max(1, ...months.values());
  const onNetwork = flights.filter((f) => f.network === 'VATSIM' || f.network === 'IVAO').length;
  const claims = flights.filter((f) => f.source === 'claim').length;
  const list = (pairs, label) => pairs.length ? html`<ul>${top(pairs).map(([k, n]) => html`<li>${k} <span class="muted">· ${n} ${label}${n === 1 ? '' : 's'}</span></li>`)}</ul>` : html`<p class="muted">Nothing yet.</p>`;
  return html`<section class="card"><h2>Statistics</h2>
<p><b>${rank?.name ?? 'No rank yet'}</b>${next ? html` · ${round1(Math.max(0, next.min_hours - totals.hours))} hours to ${next.name}` : ''}</p>
<div class="stats"><div><b>${flights.length}</b>flights</div><div><b>${round1(totals.hours)}</b>hours</div><div><b>${totals.points}</b>points</div>
<div><b>${avgRate ?? '–'}</b>average landing (fpm)</div></div>
<p>Flown on VATSIM or IVAO: <b>${onNetwork}</b> · offline: <b>${flights.length - onNetwork - claims}</b> · manual claims: <b>${claims}</b></p>
<h3>Most flown aircraft</h3>${list(tally(flights, (f) => f.aircraft), 'flight')}
<h3>Favourite routes</h3>${list(tally(flights, (f) => `${f.dep}–${f.arr}`), 'flight')}
<h3>Favourite airports</h3>${list(airports, 'visit')}
<h3>Hours by month</h3>
<table><tbody>${[...months].map(([m, h]) => html`<tr><td>${m}</td><td><div style="background:var(--accent,#0033bd);height:10px;width:${Math.round((h / peak) * 100)}%;min-width:${h ? 2 : 0}px" role="img" aria-label="${round1(h)} hours"></div></td><td>${round1(h)} h</td></tr>`)}</tbody></table>
</section>`;
}

// Days of the range [start, start + days) that fall in `year`.
const daysIn = (start, days, year) => {
  const from = Date.parse(`${start}T00:00:00Z`), to = from + days * 86400e3;
  return Math.max(0, Math.min(to, Date.UTC(year + 1, 0, 1)) - Math.max(from, Date.UTC(year, 0, 1))) / 86400e3;
};
const holidaysOf = async (userId) => await q("SELECT id, DATE_FORMAT(starts, '%Y-%m-%d') AS starts, days FROM holidays WHERE user_id = ? ORDER BY starts DESC").all(userId);
const sel = (v, want) => (v === want ? html` selected` : '');

// Preferences for every pilot; staff also choose whether the honorary rank (Staff Team) shows beside their name.
const nickChanged = new Map(); // user id -> when they last changed their nickname style (shortcut: per process, resets on restart)

// Only the pilot chooses how their Discord nickname looks (the bot sets it: external.js discordNick). Shown once Discord is linked.
async function nicknameChoice(user) {
  if (!user.discord_id) return '';
  const id = pilotId(user), first = user.name.trim().split(/\s+/)[0], pos = await topPosition(user.id);
  const options = [['', 'Default (set by the airline)'], ['full', `Name and pilot ID: ${user.name} - ${id}`], ['first', `First name and pilot ID: ${first} - ${id}`],
    ...(pos ? [['staff', `First name and staff position: ${first} - ${shortTitle(pos.title)}`]] : [])];
  return html`<label>Discord nickname <span class="muted">(in our Discord server, set by our bot)</span> <select name="discord_nick">
${options.map(([v, label]) => html`<option value="${v}"${(user.discord_nick ?? '') === v ? html` selected` : ''}>${label}</option>`)}</select></label>`;
}

async function preferences(user) {
  const year = new Date().getUTCFullYear();
  const holidays = await holidaysOf(user.id);
  const used = holidays.reduce((n, h) => n + daysIn(h.starts, h.days, year), 0);
  return html`<section class="card"><h2>Preferences</h2>
<form method="post" action="/profile/preferences" class="stack">
<label class="check"><input type="checkbox" name="imperial" value="1"${user.imperial ? html` checked` : ''}> Use imperial units (pounds instead of kilograms)</label>
<label>Preferred network <span class="muted">(the live map shows this network first)</span> <select name="pref_network"><option value="">No preference</option>
${NETWORKS.map((n) => html`<option${sel(user.pref_network, n)}>${n}</option>`)}</select></label>
<label>SimBrief plan on the dashboard <select name="ofp_format"><option value="summary"${sel(user.ofp_format ?? 'summary', 'summary')}>Summary</option>
<option value="full"${sel(user.ofp_format, 'full')}>Full (adds alternate and reserve fuel)</option></select></label>
${await nicknameChoice(user)}
<button>Save preferences</button></form>
<h3>Your network isn't listed?</h3>
<form method="post" action="/profile/network-request" class="row"><label>Network <input name="network" required maxlength="40" placeholder="PilotEdge"></label><button class="alt">Ask staff to add it</button></form>
${await isStaff(user) ? html`<h3>Honorary rank</h3><p>Show my honorary rank${user.show_honorary ? ' (on)' : ' (off: my earned rank is shown)'}.</p>
${postButton('/profile/honorary', { show: user.show_honorary ? 0 : 1 }, user.show_honorary ? 'Show my earned rank instead' : 'Show my honorary rank', 'alt')}` : ''}
<h3>Holidays</h3>
<p>You can book up to ${HOLIDAY_DAYS} days of leave a year. ${year}: <b>${used}</b> of ${HOLIDAY_DAYS} days used.</p>
${holidays.length ? html`<ul class="list">${holidays.map((h) => html`<li><span>${h.starts} · ${h.days} day${h.days === 1 ? '' : 's'}</span>
${postButton('/profile/holiday/delete', { id: h.id }, 'Cancel', 'small alt')}</li>`)}</ul>` : ''}
<form method="post" action="/profile/holiday" class="row"><label>From <input type="date" name="starts" required></label>
<label>Days <input type="number" name="days" min="1" max="${HOLIDAY_DAYS}" required></label><button class="alt">Add holiday</button></form></section>`;
}

// A route is drawn as a straight line on the map (x = 0..360 across, y = 0..180 down). A route that crosses the date line
// (e.g. Sydney to Dallas) is drawn the short way round: two pieces, one at each edge of the map, not across the whole map.
export function routeSegments(a, b) {
  const [ax, ay] = a, [bx, by] = b;
  if (Math.abs(bx - ax) <= 180) return [[ax, ay, bx, by]];
  if (ax < bx) { const y = ay + (ax / (ax + 360 - bx)) * (by - ay); return [[ax, ay, 0, y], [360, y, bx, by]]; }
  const y = ay + ((360 - ax) / (360 - ax + bx)) * (by - ay); return [[ax, ay, 360, y], [0, y, bx, by]];
}

// Every active route on a world map (the outline is /world.svg: same-origin, so no consent needed), zoomed to where we fly, with the
// routes from the pilot's airport in blue. Airport positions come from the places table (airportCoords); airports it doesn't know are
// left out, and without any the map is skipped. Equirectangular in a 360 x 180 box, y = 90 - lat; x starts at `cut`, the middle of
// the widest stretch of longitude with no airport, so the network sits in one piece (for Australia, the Pacific isn't split).
async function routeMap(here) {
  const routes = await activeRoutes();
  const places = await airportCoords([...new Set(routes.flatMap((r) => [r.dep, r.arr]))]);
  const lons = [...places.values()].map((p) => p.lon).sort((a, b) => a - b);
  let cut = -180, gap = 0;
  lons.forEach((lon, i) => { const next = i + 1 < lons.length ? lons[i + 1] : lons[0] + 360; if (next - lon > gap) { gap = next - lon; cut = lon + gap / 2; } });
  const x = (lon) => (((lon - cut) % 360) + 360) % 360;
  const at = (c) => { const p = places.get(c); return p ? [x(p.lon), 90 - p.lat] : null; };
  const landX = x(-180); // where world.svg's left edge (180°W) falls; a second copy fills the rest
  const lines = routes.map((r) => ({ r, a: at(r.dep), b: at(r.arr) })).filter((l) => l.a && l.b);
  if (!lines.length) return html`<p class="muted">The route map isn't available right now.</p>`;
  const mine = lines.filter((l) => l.r.dep === here), dests = new Set(mine.map((l) => l.r.arr));
  const codes = [...new Set(lines.flatMap((l) => [l.r.dep, l.r.arr]))];
  // The view: every airport with a margin, at least 40° wide, 2:1, inside the world.
  const xs = codes.map((c) => at(c)[0]), ys = codes.map((c) => at(c)[1]);
  let w = Math.min(360, Math.max(40, Math.max(...xs) - Math.min(...xs) + 34)), h = w / 2; // room for the labels
  if (Math.max(...ys) - Math.min(...ys) + 10 > h) { h = Math.min(180, Math.max(...ys) - Math.min(...ys) + 10); w = Math.min(360, h * 2); }
  const x0 = Math.max(0, Math.min(360 - w, (Math.max(...xs) + Math.min(...xs)) / 2 - w / 2));
  const y0 = Math.max(0, Math.min(180 - h, (Math.max(...ys) + Math.min(...ys)) / 2 - h / 2));
  const k = w / 360, n = (v) => v.toFixed(2);
  // A route as a gentle arc (bowed towards the pole); one that crosses the date line is two straight pieces.
  const arc = (l) => {
    const parts = routeSegments(l.a, l.b);
    if (parts.length > 1) return parts.map(([x1, y1, x2, y2]) => `M${n(x1)},${n(y1)}L${n(x2)},${n(y2)}`).join('');
    const [[x1, y1, x2, y2]] = parts, len = Math.hypot(x2 - x1, y2 - y1);
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2 - len * 0.18;
    return `M${n(x1)},${n(y1)}Q${n(cx)},${n(cy)} ${n(x2)},${n(y2)}`;
  };
  return html`<svg class="route-map" viewBox="${n(x0)} ${n(y0)} ${n(w)} ${n(h)}" role="img" aria-label="Map of all ${VA_NAME} routes, with routes from ${here ?? 'your airport'} highlighted">
<rect class="sea" x="0" y="0" width="360" height="180"/><image href="/world.svg" x="${n(landX)}" y="0" width="360" height="180"/><image href="/world.svg" x="${n(landX - 360)}" y="0" width="360" height="180"/>
<path class="other" d="${lines.filter((l) => l.r.dep !== here).map(arc).join('')}" stroke-width="${n(0.45 * k)}"/>
<path class="mine" d="${mine.map(arc).join('')}" stroke-width="${n(1.1 * k)}"/>
${codes.map((c) => { const [px, y] = at(c), big = c === here || dests.has(c); return html`<g><title>${c}</title>
<circle cx="${n(px)}" cy="${n(y)}" r="${n((c === here ? 2.4 : big ? 1.7 : 1.2) * k)}" class="${c === here ? 'here' : big ? 'dest' : 'apt'}"/>
${big ? html`<text x="${n(px + 2.2 * k)}" y="${n(y - 1.6 * k)}" font-size="${n(5 * k)}">${c}</text>` : ''}</g>`; })}</svg>
<p class="muted">Blue: the routes from ${here ?? 'your airport'} (${dests.size ? [...dests].join(', ') : 'none'}). Grey: every other route we fly. Hover an airport for its code.</p>`;
}

// The password (and 2FA code, if on) is asked again before account settings open, for 10 minutes. An account with no password
// (Discord or Google) must have logged in within the last 10 minutes instead.
const unlockForm = (user, error = '') => html`<section class="card narrow"><h1>Account settings</h1>
<p>Enter your password${user.totp_secret ? ' and a code from your authenticator app' : ''} to open account settings.</p>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}
<form method="post" action="/account" class="stack">
${user.pass === NO_PASSWORD ? html`<p class="muted">Your account has no password. Log out and log in again with Discord or Google, then come back within 10 minutes.</p>`
  : html`<label>Password <input name="password" type="password" required autocomplete="current-password"></label>`}
${user.totp_secret ? html`<label>2FA code <input name="code" class="code" required inputmode="numeric" autocomplete="one-time-code"></label>` : ''}
<button>Open account settings</button></form><p><a href="/profile">Back to my profile</a></p></section>`;

const statusText = (p) => (p.status === 'accepted' ? 'Accepted' : p.status === 'rejected' ? 'Rejected' : 'Waiting for review');

export default {
  'POST /profile/preferences': async (req, res, user, f) => {
    const net = NETWORKS.includes(f.pref_network) ? f.pref_network : null;
    await q('UPDATE users SET imperial = ?, pref_network = ?, ofp_format = ? WHERE id = ?')
      .run(f.imperial === '1' ? 1 : 0, net, f.ofp_format === 'full' ? 'full' : 'summary', user.id);
    if ('discord_nick' in f) { // only on the form once Discord is linked
      const nick = ['full', 'first', 'staff'].includes(f.discord_nick) ? f.discord_nick : null;
      if (nick !== (user.discord_nick ?? null)) {
        // Each change makes several Discord calls: one a minute, so a script can't push the bot into Discord's limits.
        if (Date.now() - (nickChanged.get(user.id) ?? 0) < 60e3) bad('You just changed your Discord nickname. Try again in a minute.');
        nickChanged.set(user.id, Date.now());
        await q('UPDATE users SET discord_nick = ? WHERE id = ?').run(nick, user.id);
        await syncPilot(user.id); // the new nickname in Discord now
      }
    }
    redirect(res, '/profile');
  },

  // Asking staff to add a network we don't list: a row at Admin > Network requests. Capped, so the list can't be flooded.
  'POST /profile/network-request': async (req, res, user, f) => {
    const network = String(f.network || '').trim().slice(0, 40) || bad('Enter the name of the network');
    if ((await q('SELECT COUNT(*) n FROM network_requests').get()).n >= 200) bad('Too many requests waiting. Try again later.');
    if (!await q('SELECT 1 FROM network_requests WHERE network = ? AND user_id = ?').get(network, user.id))
      await q('INSERT INTO network_requests (network, pilot, created, user_id) VALUES (?, ?, ?, ?)').run(network, `${user.name} (${pilotId(user)})`, Date.now(), user.id);
    redirect(res, '/profile');
  },

  'POST /profile/holiday': async (req, res, user, f) => {
    const starts = /^\d{4}-\d{2}-\d{2}$/.test(String(f.starts)) && Number.isFinite(Date.parse(`${f.starts}T00:00:00Z`)) ? String(f.starts) : bad('Enter a valid start date');
    const days = Math.floor(Number(f.days));
    if (!(days >= 1 && days <= HOLIDAY_DAYS)) bad(`Holidays are 1 to ${HOLIDAY_DAYS} days`);
    const first = new Date(`${starts}T00:00:00Z`).getUTCFullYear(), last = new Date(Date.parse(`${starts}T00:00:00Z`) + (days - 1) * 86400e3).getUTCFullYear();
    // One transaction, with the pilot's row locked, so two requests sent at once can't both pass the check and exceed the year.
    await transaction(async (tx) => {
      await tx('SELECT id FROM users WHERE id = ? FOR UPDATE').get(user.id);
      const existing = await tx("SELECT DATE_FORMAT(starts, '%Y-%m-%d') AS starts, days FROM holidays WHERE user_id = ?").all(user.id);
      for (let y = first; y <= last; y++) {
        if (existing.reduce((n, h) => n + daysIn(h.starts, h.days, y), 0) + daysIn(starts, days, y) > HOLIDAY_DAYS) bad(`That is more than ${HOLIDAY_DAYS} days of holiday in ${y}`);
      }
      await tx('INSERT INTO holidays (user_id, starts, days) VALUES (?, ?, ?)').run(user.id, starts, days);
    });
    redirect(res, '/profile');
  },

  'POST /profile/holiday/delete': async (req, res, user, f) => {
    await q('DELETE FROM holidays WHERE id = ? AND user_id = ?').run(toId(f.id) ?? 0, user.id);
    redirect(res, '/profile');
  },

  'GET /account': async (req, res, user) => await layout('Account settings', user, await isUnlocked(req)
    ? html`<h1>Account settings</h1><p class="muted">Open for 10 minutes. <a href="/profile">Back to my profile</a></p>${await sensitiveSections(user)}`
    : unlockForm(user)),

  'POST /account': async (req, res, user, f) => {
    const fail = async (msg) => send(res, 400, (await layout('Account settings', user, unlockForm(user, msg))).text);
    if (!await reserveTry(user.email)) return await fail('Too many wrong tries. Try again in 15 minutes.');
    if (user.pass === NO_PASSWORD) {
      if (await sessionAge(req) > 10 * 60e3) return await fail('Log out and log in again with Discord or Google, then come back within 10 minutes.');
    } else if (!(await checkPassword(String(f.password || '').slice(0, 257), user.pass))) return await fail('That password is wrong.');
    await loginSucceeded(user.email);
    if (user.totp_secret) {
      const codeKey = `code:${user.email}`; // as at login (verify.js): its own count, which a correct password doesn't clear
      if (!await reserveTry(codeKey)) return await fail('Too many wrong codes. Try again in 15 minutes.');
      if (!await takeCode(user, f.code)) return await fail('That 2FA code is wrong or was already used.');
      await loginSucceeded(codeKey);
    }
    await unlockSession(req);
    redirect(res, '/account');
  },

  'POST /profile/honorary': async (req, res, user, f) => {
    const show = f.show === '1' ? 1 : 0;
    // Only staff can show the honorary rank, and only a real change re-syncs Discord (so it can't be used to spam the bot).
    const resync = show !== (user.show_honorary ? 1 : 0) && await isStaff(user);
    await q(`UPDATE users SET show_honorary = ?${resync ? ', rank_id = NULL' : ''} WHERE id = ?`).run(show, user.id);
    clearRankCache();
    if (resync) await syncRank(user.id); // Discord: the honorary rank's role, or the earned rank's role
    redirect(res, '/profile');
  },

  // How flights are scored and reviewed, in general terms. No limits or numbers for the checks, so the page can't be used to dodge them.
  'GET /scores': async (req, res, user) => await layout('How flights are scored', user, html`<h1>How flights are scored</h1>
<section class="card"><h2>What the status of a flight means</h2><dl>
<dt>Processing</dt><dd>You have just filed it. ACARS and the site are scoring it; this takes a moment.</dd>
<dt>Accepted (completed)</dt><dd>The flight counts. Its hours and points go towards your rank and the leaderboard.</dd>
<dt>In review</dt><dd>Staff will look at it before it counts. This is normal and is not a rejection. Most reviews end in acceptance.</dd>
<dt>Needs a reply</dt><dd>If staff need to ask you something, they contact you on Discord or by email. Messages you send from ACARS during a flight are answered on your dashboard.</dd>
<dt>Rejected</dt><dd>The flight does not count. You are told the reason on the flight's page and on Discord. If you think it is wrong, send a support ticket quoting the flight's number.</dd></dl></section>
<section class="card"><h2>How points work</h2>
<p>An accepted flight earns <b>10 points for each hour flown</b>, plus a <b>landing bonus</b> for a soft touchdown (more for a very gentle one). Only accepted flights earn points and hours.</p></section>
<section class="card"><h2>The flight score</h2>
<p>Every flight filed with ${VA_NAME} ACARS gets a <b>score out of 100</b>, shown on its page and in the app with what lost points. It doesn't change your hours, points or rank: it's there to help you fly better.
Each flight is graded Excellent, Good, Fair or Poor. Points come off for:</p>
<ul><li>The landing: a firm, hard or very hard touchdown, high G, bounces, a nose-first or tail-strike pitch, a banked touchdown, or landing far from the arrival airport</li>
<li>Lights, when your simulator reports them: beacon and nav lights off when moving off the stand, landing lights or strobes off for takeoff, landing lights off for landing</li>
<li>Running the simulator faster than normal, long pauses, slew, adding fuel in the air, a gear-up landing or a crash</li></ul></section>
<section class="card"><h2>What can send a flight to review</h2>
<p>A review only means a person takes a look. These are the kinds of things that can trigger one:</p>
<ul><li>A very hard, bounced or heavy landing</li><li>A route that is not on the timetable, or landing a long way from the airport you filed for</li>
<li>Your first flight in an aircraft type or livery</li><li>Flying through a restricted airspace</li><li>An event flight</li>
<li>A flight that is much longer, or earns many more points, than usual for that route</li>
<li>Fuel far from the SimBrief plan</li><li>Pausing for a long time, running the simulator faster than normal, or using slew</li>
<li>Adding fuel in the air, a crash, or landing with the gear up</li><li>A random check, so anyone's flight can be looked at</li></ul></section>
<section class="card"><h2>What can lead to a rejection</h2>
<p>Staff decide each review. Flights are usually rejected for using the simulator in ways that are not realistic, flights that crash or end far from where they were filed, or manual claims with no proof. Fly it like the real thing and you will be fine.</p>
<p><a href="/logbook">Back to my logbook</a></p></section>`),

  'GET /profile': async (req, res, user) => {
    const here = await locationOf(user);
    return await layout('My profile', user, html`<h1>My profile</h1>
<p class="muted">Pilot ID <b>${pilotId(user)}</b> · ${user.name}</p>
<section class="card"><h2>Flight centre</h2>
<p>${here ? html`You're at <b>${here}</b>.` : 'Your location is set by your first flight.'}</p>
<p><a class="btn" href="/book">Flight map: book from where you are</a> <a class="btn alt" href="/routes">All routes</a> <a class="btn alt" href="/map">Live map</a></p></section>
<section class="card"><h2>Destination map</h2>${await routeMap(here)}</section>
${await preferences(user)}
<section class="card"><h2>Account settings</h2><p><a href="/account">Open account settings</a> (asks for your password and 2FA code again)</p></section>
${await statistics(user)}
<section class="card"><h2>My flights</h2><p><a href="/logbook">Open my logbook</a></p>
<p><a href="/scores">How flights are scored</a> · <a href="/dashboard">Back to the dashboard</a></p></section>`);
  },

  // Every flight of the pilot's own, newest first, a page at a time.
  'GET /logbook': async (req, res, user, f) => {
    const page = Math.min(1e6, Math.max(1, Math.floor(Number(f.page)) || 1));
    const total = (await q('SELECT COUNT(*) n FROM pireps WHERE user_id = ?').get(user.id)).n;
    const rows = await q('SELECT * FROM pireps WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(user.id, PAGE, (page - 1) * PAGE);
    const pages = Math.max(1, Math.ceil(total / PAGE));
    return await layout('Logbook', user, html`<h1>My logbook</h1>
<section class="card">${rows.length ? html`<div class="scroll" role="region" tabindex="0" aria-label="Logbook"><table><thead><tr><th>Date</th><th>Flight</th><th>Route</th><th>Aircraft</th><th>Time</th><th>Status</th><th></th></tr></thead><tbody>
${rows.map((p) => html`<tr><td>${when(p.created)}</td><td>${p.flight}</td><td>${p.dep}–${p.arr}</td><td>${p.aircraft ?? '–'}</td><td>${p.flight_time_min} min</td><td>${statusText(p)}</td><td><a href="/pirep?id=${p.id}">Details</a></td></tr>`)}
</tbody></table></div>
<p>Page ${page} of ${pages}${page > 1 ? html` · <a href="/logbook?page=${page - 1}">Newer</a>` : ''}${page < pages ? html` · <a href="/logbook?page=${page + 1}">Older</a>` : ''}</p>`
  : html`<p class="muted">No flights yet.</p>`}</section><p><a href="/profile">Back to my profile</a></p>`);
  },

  // One flight. Another pilot's PIREP is "not found", never "not allowed", so ids can't be probed.
  // The pilot explains a landing made with the autopilot on (see openAutolandQuestion in core/booking.js).
  'POST /pirep/autoland': async (req, res, user, f) => {
    const answer = String(f.answer || '').trim();
    if (answer.length < 10 || answer.length > 1000) bad('Write a short explanation (10 to 1000 characters).');
    const { changes } = await q("UPDATE pireps SET autoland_answer = ? WHERE id = ? AND user_id = ? AND autoland = 1 AND autoland_answer IS NULL AND status = 'pending'")
      .run(answer, toId(f.id) ?? 0, user.id);
    if (!changes) bad('This flight has no open autoland question.');
    redirect(res, `/pirep?id=${toId(f.id)}`);
  },

  // The pilot comments on their own flight, for staff (shown on the flight's page in the admin centre).
  'POST /pirep/comment': async (req, res, user, f) => {
    const p = found(await q('SELECT id FROM pireps WHERE id = ? AND user_id = ?').get(toId(f.id) ?? 0, user.id), 'No such flight in your logbook.');
    // Capped, so a script can't flood staff's overview and the database.
    const body = commentText(f.body);
    await transaction(async (tx) => { // comments sent at once take turns for the cap
      await tx('SELECT id FROM users WHERE id = ? FOR UPDATE').get(user.id);
      if ((await tx('SELECT COUNT(*) n FROM pirep_comments WHERE user_id = ? AND created > ?').get(user.id, Date.now() - 3600e3)).n >= 20) bad('That\'s a lot of comments in an hour. Try again later.');
      await tx('INSERT INTO pirep_comments (pirep_id, user_id, staff, action, body, created) VALUES (?, ?, 0, NULL, ?, ?)').run(p.id, user.id, body, Date.now());
    });
    redirect(res, `/pirep?id=${p.id}#comments`);
  },

  'GET /pirep': async (req, res, user, f) => {
    const p = found(await q('SELECT * FROM pireps WHERE id = ? AND user_id = ?').get(toId(f.id) ?? 0, user.id), 'No such flight in your logbook.');
    const row = (label, value) => html`<tr><th scope="row">${label}</th><td>${value}</td></tr>`;
    return await layout(`Flight ${p.flight}`, user, html`<h1>${p.flight}: ${p.dep} → ${p.arr}</h1>
<section class="card"><table><tbody>
${row('Status', statusText(p))}
${p.status === 'rejected' && p.reject_reason ? row('Why it was rejected', p.reject_reason) : ''}
${row('Review', p.review_reasons ? html`Sent to staff review: ${p.review_reasons}` : p.status === 'pending' ? 'Waiting for staff review' : 'No review was needed')}
${row('Departure', p.dep)}${row('Arrival', p.arr)}
${row('Aircraft type', p.aircraft ?? '–')}${p.aircraft_title ? row('Aircraft in the sim', p.aircraft_title) : ''}
${row('Flight type', { claim: 'Manual claim', jumpseat: 'Jumpseat' }[p.source] ?? 'ACARS')}${row('Network', p.network)}
${row('Flight time', `${p.flight_time_min} min`)}
${row('Points (bonuses included)', p.points ?? '–')}${p.score == null ? '' : row('Flight score', flightScore(p))}
${row('Landing', p.landing_rate == null ? '–' : `${p.landing_rate} fpm`)}${p.fuel_kg == null ? '' : row('Fuel used', user.imperial ? `${Math.round(p.fuel_kg * KG_TO_LB)} lb` : `${p.fuel_kg} kg`)}
${row('Filed at', when(p.created))}
${row('Route tags', 'None yet')}
</tbody></table></section>${p.autoland ? autolandSection(p) : ''}${flightLog(p) ? html`<section class="card">${flightLog(p)}</section>` : ''}
<div id="comments">${commentThread(await pirepComments(p.id), { pirepId: p.id, action: '/pirep/comment' })}</div>
<p><a href="/scores">What do these statuses mean?</a> · <a href="/logbook">Back to my logbook</a></p>`);
  },
};
