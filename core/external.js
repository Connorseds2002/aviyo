// Data from other websites: VATSIM, IVAO, METARs, SimBrief and Discord.
// Fetched by the server (not the browser) and cached, so pages stay fast and there are no CORS problems.
import { VA_NAME } from './brand.js';
import { q } from './db.js';
import { PREFIX, DISCORD, TURNSTILE } from './config.js';
import { icao } from './lib.js';
import { pilotId, allRanks, rankOf, totalsOf } from './data.js';
import { logError } from './errors.js';
import { setting } from './notify.js';

const cache = new Map(); // key -> { time, value }
const inflight = new Map(); // key -> promise, so concurrent callers share one fetch
const MAX_AGE = 60 * 60e3; // entries older than this are dropped, so per-pilot keys can't grow memory forever

// Return the cached value if it's fresher than `ttlMs`, else fetch again.
// If the other website is down, keep showing the last good value (up to MAX_AGE old).
function cached(key, ttlMs, fetchFn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.time < ttlMs) return Promise.resolve(hit.value);
  if (!inflight.has(key)) {
    inflight.set(key, fetchFn().then((value) => {
      const now = Date.now();
      for (const [k, e] of cache) if (now - e.time > MAX_AGE) cache.delete(k);
      cache.set(key, { time: now, value });
      return value;
    }, (e) => {
      if (hit && Date.now() - hit.time < MAX_AGE) return hit.value;
      throw e;
    }).finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

export async function getJSON(url, headers = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': `${VA_NAME}-crew-centre`, ...headers } });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

// ---------- networks (null if the feed is unavailable) ----------

const vatsim = () => cached('vatsim', 60e3, () => getJSON('https://data.vatsim.net/v3/vatsim-data.json')).catch(() => null);
const ivao = () => cached('ivao', 60e3, () => getJSON('https://api.ivao.aero/v2/tracker/whazzup')).catch(() => null);

// Every vQFA flight online now: our ACARS (last 5 min) + VATSIM + IVAO, one entry per callsign.
export async function liveFlights() {
  const [v, i] = await Promise.all([vatsim(), ivao()]);
  const ours = (callsign) => String(callsign || '').toUpperCase().startsWith(PREFIX);

  const acars = (await q('SELECT callsign, lat, lon, alt, gs, hdg, dep, arr FROM positions WHERE updated > ?')
    .all(Date.now() - 5 * 60e3))
    .map((p) => ({ ...p, src: 'ACARS' }));

  const onVatsim = (v?.pilots || []).filter((p) => ours(p.callsign)).map((p) => ({
    callsign: p.callsign, lat: p.latitude, lon: p.longitude, alt: p.altitude, gs: p.groundspeed, hdg: p.heading,
    dep: p.flight_plan?.departure, arr: p.flight_plan?.arrival, src: 'VATSIM',
  }));

  const onIvao = (i?.clients?.pilots || []).filter((p) => ours(p.callsign)).map((p) => ({
    callsign: p.callsign, lat: p.lastTrack?.latitude, lon: p.lastTrack?.longitude, alt: p.lastTrack?.altitude,
    gs: p.lastTrack?.groundSpeed, hdg: p.lastTrack?.heading, dep: p.flightPlan?.departureId, arr: p.flightPlan?.arrivalId, src: 'IVAO',
  }));

  // One entry per callsign. `net` is the network it is on (VATSIM or IVAO, else null) and `acars` is whether our ACARS is
  // sending it, so the map can show the two kinds separately. `src` stays as before: ACARS wins when a flight is on both.
  const valid = (f) => Number.isFinite(f.lat) && Number.isFinite(f.lon);
  const flights = new Map();
  for (const f of [...onIvao, ...onVatsim].filter(valid)) flights.set(f.callsign, { ...f, net: f.src, acars: false }); // VATSIM beats IVAO
  for (const f of acars.filter(valid)) flights.set(f.callsign, { ...f, net: flights.get(f.callsign)?.net ?? null, acars: true });
  return [...flights.values()];
}

// Which network the pilot is connected to right now, matched by their CID / VID.
export async function onlineNetwork(user) {
  const [v, i] = await Promise.all([vatsim(), ivao()]);
  if (user.vatsim && v?.pilots?.some((p) => String(p.cid) === user.vatsim)) return 'VATSIM';
  if (user.ivao && i?.clients?.pilots?.some((p) => String(p.userId) === user.ivao)) return 'IVAO';
  return 'Offline';
}

// Who is controlling an airport on IVAO now, and its ATIS, from the same whazzup download as above (no extra calls).
// null if the feed is unavailable or nobody is online there. See airportAtc for the shape.
export const ivaoAirportAtc = async (code) => airportAtc(await ivao(), code);
// Same, but tells "the feed is down" (null) apart from "nobody is here" ({ atc: null }).
// The page's shape: { atc: [...] | null, atis } (airportAtc already gives that object, or null when nobody is online).
export const atcFeed = (whazzup, code) => { const r = airportAtc(whazzup, code); return { atc: r?.atc ?? null, atis: r?.atis ?? null }; };
export const ivaoAirportAtcChecked = async (code) => { const w = await ivao(); return w ? atcFeed(w, code) : null; };

const ATC_ORDER = ['DEL', 'GND', 'TWR', 'DEP', 'APP']; // how a pilot meets them on the ground; anything else after these
const freq = (f) => (Number.isFinite(f) && f > 0 ? f.toFixed(3) : null);

// whazzup v2 -> { atc: [{ callsign, position, frequency: '118.700' }], atis: { callsign, revision, lines } | null } for the airport
// (controllers whose callsign starts with "YSSY_"), or null if none. Observers (_OBS) don't control, so they're left out.
export function airportAtc(whazzup, code) {
  code = icao(code);
  if (!code) return null;
  const here = (whazzup?.clients?.atcs || [])
    .filter((a) => typeof a?.callsign === 'string' && a.callsign.toUpperCase().startsWith(`${code}_`) && !/_OBS$/i.test(a.callsign));
  if (!here.length) return null;
  const rank = (a) => { const i = ATC_ORDER.indexOf(String(a.atcSession?.position || '').toUpperCase()); return i < 0 ? ATC_ORDER.length : i; };
  here.sort((a, b) => rank(a) - rank(b) || a.callsign.localeCompare(b.callsign));
  // ATIS: the first controller (in that order) that has one. Its first lines name the station and voice room, not weather: skipped.
  let atis = null;
  for (const a of here) {
    const lines = (Array.isArray(a.atis?.lines) ? a.atis.lines : [])
      .map((l) => String(l ?? '').trim())
      .filter((l) => l && l.toUpperCase() !== a.callsign.toUpperCase() && !/^\S+\/\S+$/.test(l));
    if (lines.length) { atis = { callsign: a.callsign, revision: /^[A-Z]$/i.test(a.atis.revision ?? '') ? a.atis.revision.toUpperCase() : null, lines }; break; }
  }
  return {
    atc: here.map((a) => ({ callsign: a.callsign.toUpperCase(), position: String(a.atcSession?.position || '').toUpperCase() || null, frequency: freq(a.atcSession?.frequency) })),
    atis,
  };
}

// ---------- weather ----------

// METARs for a list of airports (bad codes ignored). Empty list if unavailable.
export function metar(codes) {
  const ids = [...new Set(codes.map(icao).filter(Boolean))].sort().slice(0, 20).join(',');
  if (!ids) return Promise.resolve([]);
  return cached(`metar:${ids}`, 5 * 60e3, () => getJSON(`https://aviationweather.gov/api/data/metar?ids=${ids}&format=json`))
    .catch(() => []);
}

// TAFs for a list of airports (bad codes ignored). Empty list if unavailable.
export function taf(codes) {
  const ids = [...new Set(codes.map(icao).filter(Boolean))].sort().slice(0, 20).join(',');
  if (!ids) return Promise.resolve([]);
  return cached(`taf:${ids}`, 10 * 60e3, () => getJSON(`https://aviationweather.gov/api/data/taf?ids=${ids}&format=json`))
    .catch(() => []);
}

// Current surface weather on a coarse 15° world grid, for the booking globe's overlays. Open-Meteo: free, no key, non-commercial use.
const GRID = [];
for (let lat = -60; lat <= 75; lat += 15) for (let lon = -172.5; lon < 180; lon += 15) GRID.push([lat, lon]); // squares stop at ±180°, never across it
export const weatherGrid = () => cached('wxgrid', 3600e3, async () => {
  const rows = await getJSON('https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
    latitude: GRID.map((g) => g[0]).join(','), longitude: GRID.map((g) => g[1]).join(','), wind_speed_unit: 'kn',
    current: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility',
  }));
  const n = (v) => (Number.isFinite(v) ? v : null); // numbers only: the globe draws these into its page (wind barbs)
  return rows.map(({ current: c }, i) => ({ lat: GRID[i][0], lon: GRID[i][1], wind: n(c.wind_speed_10m), dir: n(c.wind_direction_10m),
    gust: n(c.wind_gusts_10m), low: n(c.cloud_cover_low), mid: n(c.cloud_cover_mid), high: n(c.cloud_cover_high), total: n(c.cloud_cover), vis: n(c.visibility) }));
}).catch(() => []);

// ---------- airports ----------

// icao -> { icao, name, lat, lon }. Looked up on aviationweather.gov once, then kept in the places table.
// Airports it doesn't know are left out (asked again at most hourly).
export async function airportCoords(icaos) {
  const known = new Map((await q('SELECT * FROM places').all()).map((p) => [p.icao, p]));
  const missing = [...new Set(icaos)].filter((i) => !known.has(i)).sort();
  for (let i = 0; i < missing.length; i += 100) {
    const ids = missing.slice(i, i + 100).join(',');
    const found = await cached(`airports:${ids}`, 3600e3, () => getJSON(`https://aviationweather.gov/api/data/airport?ids=${ids}&format=json`)).catch(() => []);
    for (const a of found) {
      if (!missing.includes(a.icaoId) || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
      const name = String(a.name || '').trim().toLowerCase().replace(/(^|[\s/(-])\p{L}/gu, (c) => c.toUpperCase());
      const p = { icao: a.icaoId, name, lat: a.lat, lon: a.lon };
      await q('REPLACE INTO places (icao, name, lat, lon) VALUES (?, ?, ?, ?)').run(p.icao, p.name, p.lat, p.lon);
      known.set(p.icao, p);
    }
  }
  return known;
}

// ---------- SimBrief ----------

// A plan's route as [[lat, lon], ...]: origin, each navlog waypoint, destination. Capped so a huge plan stays small.
export function routePath(o) {
  const fixes = [o.origin, ...[o.navlog?.fix ?? []].flat().slice(0, 500), o.destination].filter(Boolean);
  return fixes.map((f) => [Number(f.pos_lat), Number(f.pos_long)]).filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180);
}

// The pilot's latest flight plan, or null.
export async function simbriefOfp(username) {
  const url = `https://www.simbrief.com/api/xml.fetcher.php?username=${encodeURIComponent(username)}&json=1`;
  return cached(`ofp:${username}`, 60e3, async () => {
    const o = await getJSON(url);
    if (o?.fetch?.status !== 'Success') return null;
    // keep only what the dashboard and fuel_plan review rule use: a full OFP is ~1 MB
    return {
      general: { icao_airline: o.general?.icao_airline, flight_number: o.general?.flight_number, route: o.general?.route },
      origin: { icao_code: o.origin?.icao_code }, destination: { icao_code: o.destination?.icao_code }, alternate: { icao_code: o.alternate?.icao_code },
      aircraft: { icao_code: o.aircraft?.icao_code, name: o.aircraft?.name }, fuel: { plan_ramp: o.fuel?.plan_ramp, reserve: o.fuel?.reserve, enroute_burn: o.fuel?.enroute_burn },
      times: { est_block: o.times?.est_block, est_time_enroute: o.times?.est_time_enroute }, distance: o.general?.route_distance ?? null, params: { units: o.params?.units },
      path: routePath(o), // [[lat, lon], ...] origin, waypoints, destination: drawn on the booking globe
    };
  }).catch(() => null);
}

// Link that opens SimBrief with the booking pre-filled.
export const simbriefDispatchUrl = (route) => 'https://dispatch.simbrief.com/options/custom?' + new URLSearchParams({
  airline: PREFIX, fltnum: route.flight.replace(/^\D+/, ''), orig: route.dep, dest: route.arr, type: route.aircraft.split(',')[0], // SimBrief takes one type: the first listed
  // Optional planning set in Admin > Routes: alternate, cruise level (feet) and cost index.
  ...(route.alternate ? { altn: route.alternate } : {}),
  ...(route.flight_level ? { fl: String(route.flight_level * 100) } : {}),
  ...(route.cost_index != null ? { civalue: String(route.cost_index) } : {}),
});

// ---------- Cloudflare Turnstile captcha ----------

// true if Cloudflare accepts the token. Empty token: false, no network call. Network error: throws (caller fails closed).
export async function verifyTurnstile(token) {
  if (!token) return false;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ secret: TURNSTILE.secretKey, response: token }),
  });
  return (await res.json()).success === true;
}

// ---------- Discord roles -> staff permissions ----------


// A direct message from the bot: `message` is a Discord message such as { embeds } (see messages.js).
// Needs DISCORD_BOT_TOKEN, and the pilot must share a server with the bot.
// false if Discord refused it because the pilot has DMs from server members turned off; other failures throw.
export async function sendDiscordDm(discordId, message) {
  const post = async (path, body) => {
    const r = await fetch(`https://discord.com/api/v10${path}`, { method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bot ${DISCORD.botToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status === 403) return null;
    if (!r.ok) throw new Error(`Discord ${path} -> ${r.status}`);
    return r.json();
  };
  const channel = await post('/users/@me/channels', { recipient_id: discordId });
  return !!(channel && await post(`/channels/${channel.id}/messages`, message));
}

// Posts a message (see messages.js) to a channel through its webhook. Nobody is pinged, whatever the text says.
export async function postWebhook(url, message) {
  const r = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ allowed_mentions: { parse: [] }, ...message }) });
  if (!r.ok) throw new Error(`Discord webhook -> ${r.status}`);
}

// One call to our Discord server's member endpoint. Not in the server (404): nothing to do. Returns the status.
async function memberCall(discordId, method, path = '', body = null, ignore = []) {
  const r = await fetch(`https://discord.com/api/v10/guilds/${DISCORD.guildId}/members/${discordId}${path}`, {
    method, signal: AbortSignal.timeout(8000), body: body && JSON.stringify(body),
    headers: { authorization: `Bot ${DISCORD.botToken}`, 'content-type': 'application/json' } });
  if (!r.ok && ![404, ...ignore].includes(r.status)) throw new Error(`Discord ${method} member ${discordId} -> ${r.status}`);
  return r.status;
}

// Gives a pilot the Pilot role, their rank's role and the nickname "Name - QFA0007" in our Discord server, or (pilot = null) takes the Pilot role away.
// Does nothing without DISCORD_BOT_TOKEN, DISCORD_GUILD_ID and DISCORD_PILOT_ROLE_ID.
export async function discordPilot(discordId, pilot) {
  if (!DISCORD.botToken || !DISCORD.guildId || !DISCORD.pilotRoleId || !discordId) return;
  if (!pilot) { // suspended, unconfirmed or unlinked: no Pilot role and no rank role
    await q('UPDATE users SET rank_id = NULL WHERE discord_id = ?').run(discordId);
    for (const id of [DISCORD.pilotRoleId, ...(await allRanks()).map((r) => r.discord_role_id).filter(Boolean)]) await memberCall(discordId, 'DELETE', `/roles/${id}`);
    return;
  }
  if (await memberCall(discordId, 'PUT', `/roles/${DISCORD.pilotRoleId}`) === 404) return; // not in the server: rank synced once they join
  await memberCall(discordId, 'PATCH', '', { nick: await discordNick(pilot) }, [403]); // 403: the server owner's nickname can't be set
  await discordRank(discordId, pilot);
}

// A staff position's title, short for a nickname: the abbreviation in brackets if it has one ("Chief Executive Officer (CEO)" -> "CEO").
export const shortTitle = (title) => (/\(([^()]+)\)\s*$/.exec(title)?.[1] ?? title).trim();

// A staff member's highest position (lowest level), or undefined.
export const topPosition = async (userId) => await q('SELECT title FROM staff_positions WHERE user_id = ? ORDER BY level, sort, id LIMIT 1').get(userId);

// The pilot's nickname in our Discord (at most 32 characters). Their own choice on their Profile (users.discord_nick):
// full "Alex Taylor - QFA0001", first "Alex - QFA0001", or staff "Alex - CEO" (their highest position; without one, full).
// No choice: the site default, which is full, or staff for position holders when Admin > Settings says so.
export async function discordNick(pilot) {
  const choice = pilot.discord_nick ?? (await setting('staff_nicknames', '0') === '1' ? 'staff' : 'full');
  const id = pilotId(pilot), first = pilot.name.trim().split(/\s+/)[0];
  const fit = (left, right) => `${left.slice(0, 32 - right.length - 3)} - ${right}`;
  const pos = choice === 'staff' && await topPosition(pilot.id);
  return pos ? fit(first, shortTitle(pos.title).slice(0, 24)) : fit(choice === 'first' ? first : pilot.name, id);
}

// Gives the pilot their rank's Discord role and takes the other ranks' roles away (only roles in Admin > Ranks).
// Only when the rank changed since the last sync (users.rank_id), to stay clear of Discord's rate limits.
// Staff also get the honorary rank's role, if it has one, whatever their Profile shows: Discord gets both, the switch is for the site only.
async function discordRank(discordId, pilot) {
  const ranks = await allRanks();
  const { isStaff } = await import('./auth.js'); // loaded here: auth.js is a larger module, kept out of this one's start-up
  const honorary = ranks.find((r) => r.honorary);
  const staff = !!honorary && await isStaff(pilot);
  const rank = (await rankOf(await totalsOf(pilot.id), ranks)).rank?.id ?? null;
  const synced = staff ? -(rank ?? 0) - 1 : rank; // stored in users.rank_id; negative = staff, so gaining or losing staff also re-syncs
  if (synced === (pilot.rank_id ?? null)) return;
  if (await memberCall(discordId, 'GET') === 404) return; // not in the server: try again next sync
  for (const r of ranks) {
    if (!r.discord_role_id) continue;
    // 404 here = that role no longer exists in Discord: log it, but still sync the other ranks.
    if (await memberCall(discordId, r.id === rank || (staff && r.id === honorary.id) ? 'PUT' : 'DELETE', `/roles/${r.discord_role_id}`) === 404) await logError(new Error(`Discord role ${r.discord_role_id} (rank ${r.name}) not found`), 'Discord rank role', pilot.id);
  }
  await q('UPDATE users SET rank_id = ? WHERE id = ?').run(synced, pilot.id);
}

// A rank's Discord role is taken from every linked pilot: used when a rank's role is removed or changed in Admin > Ranks.
// Runs in the background; a pilot who has left the server is skipped.
export async function removeRankRole(roleId) {
  if (!DISCORD.botToken || !DISCORD.guildId || !roleId) return;
  const pilots = await q('SELECT discord_id FROM users WHERE discord_id IS NOT NULL').all();
  for (const p of pilots) {
    await memberCall(p.discord_id, 'DELETE', `/roles/${roleId}`).catch(async (e) => await logError(e, 'Discord rank role removal'));
  }
  // A pilot who logged in during the loop may have been given the role and then lost it here: everyone re-syncs at their next login.
  await q('UPDATE users SET rank_id = NULL').run();
}

// Brings a pilot's Discord roles in line with their account: Pilot role if confirmed and not suspended, and the Discord role of each
// department they hold a position in (Admin > Staff structure). Runs in the background.
export async function syncPilot(userId) {
  const u = await q('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u?.discord_id) return;
  discordPilot(u.discord_id, u.email_verified && !u.suspended ? u : null).catch(async (e) => await logError(e, 'Discord pilot role', userId));
  discordStaff(u).catch(async (e) => await logError(e, 'Discord department role', userId));
}

// The website decides who is staff; Discord follows. Gives a member the Discord role of each position they hold and of each department
// they hold a position in (Admin > Staff structure), and takes away every other staff role (all of them while suspended or unconfirmed).
export async function discordStaff(u) {
  if (!DISCORD.botToken || !DISCORD.guildId || !u.discord_id) return;
  const all = (await q(`SELECT discord_role_id r FROM departments WHERE discord_role_id IS NOT NULL
                        UNION SELECT discord_role_id FROM staff_positions WHERE discord_role_id IS NOT NULL`).all()).map((x) => x.r);
  if (!all.length) return;
  const mine = u.email_verified && !u.suspended ? new Set((await q(`SELECT p.discord_role_id r FROM staff_positions p WHERE p.user_id = ? AND p.discord_role_id IS NOT NULL
      UNION SELECT d.discord_role_id FROM staff_positions p JOIN departments d ON d.id = p.department_id WHERE p.user_id = ? AND d.discord_role_id IS NOT NULL`).all(u.id, u.id)).map((x) => x.r)) : new Set();
  if (await memberCall(u.discord_id, 'GET') === 404) return; // not in the server
  for (const r of all) await memberCall(u.discord_id, mine.has(r) ? 'PUT' : 'DELETE', `/roles/${r}`);
}

// A department's or position's role changed, or it was deleted: take the old role away from every linked member
// (unless another department or position still uses it: then the normal sync looks after it).
export async function removeStaffRole(roleId) {
  if (!DISCORD.botToken || !DISCORD.guildId || !roleId) return;
  if (await q('SELECT 1 FROM departments WHERE discord_role_id = ? UNION SELECT 1 FROM staff_positions WHERE discord_role_id = ?').get(roleId, roleId)) return;
  for (const p of await q('SELECT discord_id FROM users WHERE discord_id IS NOT NULL').all()) {
    await memberCall(p.discord_id, 'DELETE', `/roles/${roleId}`).catch(async (e) => await logError(e, 'Discord department role removal'));
  }
}

// After a review decision: a promotion gives the new rank's role. Runs in the background.
export async function syncRank(userId) {
  const u = await q('SELECT * FROM users WHERE id = ?').get(userId);
  if (u?.discord_id && u.email_verified && !u.suspended && DISCORD.botToken && DISCORD.guildId) {
    discordRank(u.discord_id, u).catch(async (e) => await logError(e, 'Discord rank role', userId));
  }
}

