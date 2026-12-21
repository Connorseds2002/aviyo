// A pilot's ID, in the same format as vAMSYS: account 7 -> "QFA0007".
export const pilotId = (user) => `${PREFIX}${String(user.id).padStart(4, '0')}`;

// The ACARS version pilots download now: version.txt, which the build writes next to the installer. null = none published.
export function acarsVersion() {
  try { return readFileSync(new URL('version.txt', ACARS_SETUP), 'utf8').trim() || null; } catch { return null; }
}

// The installer's SHA-256 (hex) and size: the app checks its download against them before running it. null = no installer.
// Hashed again only when the file changes (new size or time), not on every app start.
let setupHash = { key: '', value: null };
export function acarsSetup() {
  try {
    const st = statSync(ACARS_SETUP), key = `${st.size}:${st.mtimeMs}`;
    if (setupHash.key !== key) setupHash = { key, value: { sha256: createHash('sha256').update(readFileSync(ACARS_SETUP)).digest('hex'), size: st.size } };
    return setupHash.value;
  } catch { return null; }
}

// Lists used in more than one place (pages and the public API). No caching: staff edits show up immediately.
import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { q } from './db.js';
import { byFlight } from './natural.js';
import { DEFAULT_HUBS, PREFIX, ACARS_SETUP } from './config.js';

const SIX_HOURS = 6 * 3600e3; // events stay listed for a while after they start

// Bookable routes with airport names (blank if the airport isn't in Admin > Airports).
export const activeRoutes = async () => (await q(`SELECT r.*, a.name dep_name, b.name arr_name FROM routes r
                                     LEFT JOIN airports a ON a.icao = r.dep
                                     LEFT JOIN airports b ON b.icao = r.arr
                                     WHERE r.active = 1`).all()).sort(byFlight);

export const activeTours = async () => await q('SELECT * FROM tours WHERE active = 1 ORDER BY name').all();

// Events that haven't started, or started less than six hours ago. Soonest first.
export const upcomingEvents = async (limit = 1000) => await q('SELECT * FROM events WHERE starts > ? ORDER BY starts LIMIT ?')
  .all(Date.now() - SIX_HOURS, limit);

export const fleet = async () => await q('SELECT id, type, reg, name FROM aircraft WHERE active = 1 ORDER BY type, reg').all();

export const airports = async () => await q('SELECT * FROM airports ORDER BY hub DESC, icao').all();

// Hub airports from Admin > Airports, or HUBS from .env if none are marked.
export async function hubIcaos() {
  const hubs = (await q('SELECT icao FROM airports WHERE hub = 1').all()).map((r) => r.icao);
  return hubs.length ? hubs : DEFAULT_HUBS;
}

// The airport a pilot is at: their last filed flight's arrival or jumpseat. Before either, their last PIREP, else the first hub.
export const locationOf = async (user) => user.location
  ?? (await q('SELECT arr FROM pireps WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(user.id))?.arr ?? (await hubIcaos())[0];

// A pilot's open bookings, oldest first.
export const bookingsFor = async (userId, location) => await q(`SELECT b.id, r.flight, r.dep, r.arr, r.aircraft, r.alternate, r.flight_level, r.cost_index, r.remarks FROM bookings b
                                          JOIN routes r ON r.id = b.route_id
                                          WHERE b.user_id = ? AND b.status = 'booked' AND r.dep = ? ORDER BY b.id`).all(userId, location);

// A pilot's hours and points from accepted flights, plus any approved transfer from vAMSYS (web/pages/members/transfer.js).
export const totalsOf = async (userId) => await q(`SELECT
  (SELECT COALESCE(SUM(flight_time_min), 0) / 60.0 FROM pireps WHERE user_id = ? AND status = 'accepted')
    + (SELECT COALESCE(SUM(approved_hours), 0) FROM transfers WHERE user_id = ? AND status = 'approved') hours,
  (SELECT COALESCE(SUM(points), 0) FROM pireps WHERE user_id = ? AND status = 'accepted')
    + (SELECT COALESCE(SUM(approved_points), 0) FROM transfers WHERE user_id = ? AND status = 'approved') points`).get(userId, userId, userId, userId);

export const allRanks = async () => await q('SELECT * FROM ranks ORDER BY min_hours, min_points').all();

// { rank: the highest rank (Admin > Ranks) the totals meet, or null; next: the next one up, or null }.
export async function rankOf({ hours, points }, knownRanks) {
  const ranks = (knownRanks ?? (await allRanks())).filter((r) => !r.honorary); // honorary ranks are never earned by hours
  const met = ranks.filter((r) => hours >= r.min_hours && points >= r.min_points);
  const rank = met.at(-1) ?? null;
  return { rank, next: ranks.slice(ranks.indexOf(rank) + 1).find((r) => !met.includes(r)) ?? null }; // only ranks above the current one
}

// 3.4166 hours -> 3.4
export const round1 = (n) => Math.round(n * 10) / 10;

// What to show beside a pilot's name: { name, stripes, honorary }. Staff see the honorary rank (the first one in Admin > Ranks)
// when their preference is on; everyone else, and staff who turned it off, see the rank their hours earned.
// `totals` is only read when the earned rank is needed.
export function pickRank(user, staff, ranks, totals) {
  if (staff && user.show_honorary) {
    const honorary = ranks.find((r) => r.honorary);
    if (honorary) return { name: honorary.name, stripes: 0, honorary: true };
  }
  const earned = ranks.filter((r) => !r.honorary);
  const met = earned.filter((r) => totals.hours >= r.min_hours && totals.points >= r.min_points);
  const rank = met.at(-1);
  return rank ? { name: rank.name, stripes: earned.indexOf(rank), honorary: false } : null;
}

// The header runs this on every page, so a result is kept for a short while (RANK_CACHE_MS, 30 s). It is cleared at once when a
// pilot changes their own preference or staff edit the ranks; a newly accepted flight shows in the header within the window.
const RANK_TTL = Number(process.env.RANK_CACHE_MS ?? 30e3);
const rankCache = new Map();
export const clearRankCache = () => rankCache.clear();
export async function displayRank(user, staff) {
  const key = `${user.id}:${user.show_honorary ? 1 : 0}:${staff ? 1 : 0}`;
  const hit = rankCache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const ranks = await allRanks();
  const needsTotals = !(staff && user.show_honorary && ranks.some((r) => r.honorary));
  const value = pickRank(user, staff, ranks, needsTotals ? await totalsOf(user.id) : null);
  if (RANK_TTL > 0) {
    if (rankCache.size > 5000) rankCache.clear();
    rankCache.set(key, { value, until: Date.now() + RANK_TTL });
  }
  return value;
}

// Hours and points for many pilots in one query: Map of user id -> { hours, points } (same sums as totalsOf).
export async function totalsOfMany(ids) {
  if (!ids.length) return new Map();
  const rows = await q(`SELECT u.id,
    (SELECT COALESCE(SUM(flight_time_min), 0) / 60.0 FROM pireps WHERE user_id = u.id AND status = 'accepted')
      + (SELECT COALESCE(SUM(approved_hours), 0) FROM transfers WHERE user_id = u.id AND status = 'approved') hours,
    (SELECT COALESCE(SUM(points), 0) FROM pireps WHERE user_id = u.id AND status = 'accepted')
      + (SELECT COALESCE(SUM(approved_points), 0) FROM transfers WHERE user_id = u.id AND status = 'approved') points
    FROM users u WHERE u.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  return new Map(rows.map((r) => [r.id, { hours: Number(r.hours), points: Number(r.points) }]));
}
