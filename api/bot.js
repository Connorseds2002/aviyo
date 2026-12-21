// Read-only pilot lookup for the vQFA Discord bot (its /check_user command). Not for browsers or pilots.
// The bot sends "Authorization: Bearer <BOT_API_KEY>". Without BOT_API_KEY set, this answers 404 as if it didn't exist.
// It returns only what HR needs to match a Discord member to a pilot: never email, passwords, API keys, 2FA or IP data.
import { createHash, timingSafeEqual } from 'node:crypto';
import { BOT_API_KEY } from '../core/config.js';
import { q } from '../core/db.js';
import { json, HttpError, bad } from '../core/lib.js';
import { pilotId, totalsOf, rankOf, round1, allRanks } from '../core/data.js';
import { liveFlights } from '../core/external.js';

const digest = (text) => createHash('sha256').update(String(text)).digest();

// Called by server.js for every /api/bot/ request, before the page runs.
export function checkBotKey(req) {
  if (!BOT_API_KEY) throw new HttpError(404);
  const sent = /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
  // Compare hashes, so the comparison takes the same time whatever the length of the key that was sent.
  if (!sent || !timingSafeEqual(digest(sent), digest(BOT_API_KEY))) throw new HttpError(401, 'Missing or invalid bot key');
}

const MAX_RESULTS = 10;

// One pilot, as the bot shows it.
async function card(user, ranks) {
  const totals = await totalsOf(user.id);
  const flights = (await q("SELECT COUNT(*) n FROM pireps WHERE user_id = ? AND status = 'accepted' AND source <> 'jumpseat'").get(user.id)).n;
  return {
    pilot_id: pilotId(user),
    name: user.name,
    rank: (await rankOf(totals, ranks)).rank?.name ?? null,
    hours: round1(totals.hours),
    points: totals.points,
    flights,
    location: user.location ?? null,
    discord_id: user.discord_id ?? null,
    status: user.suspended ? 'suspended' : user.email_verified ? 'active' : 'unverified',
    staff: !!(user.admin || user.perms),
    joined: new Date(user.created).toISOString(),
  };
}

export default {
  // Who is flying now (the bot's /flights): the same list as the live map (vQFA ACARS, VATSIM and IVAO), plus, for flights
  // on our ACARS, the pilot's ID and name. alt in feet, gs in knots, src "ACARS" | "VATSIM" | "IVAO".
  'GET /api/bot/live': async (req, res) => {
    const pilots = new Map((await q('SELECT p.callsign, u.id, u.name FROM positions p JOIN users u ON u.id = p.user_id WHERE p.updated > ?')
      .all(Date.now() - 5 * 60e3)).map((r) => [r.callsign, r]));
    const flights = (await liveFlights()).map((f) => {
      const u = f.src === 'ACARS' ? pilots.get(f.callsign) : null;
      return { callsign: f.callsign, dep: f.dep ?? null, arr: f.arr ?? null, alt: f.alt ?? null, gs: f.gs ?? null, hdg: f.hdg ?? null,
        lat: f.lat, lon: f.lon, src: f.src, ...(u && { pilot_id: pilotId(u), name: u.name }) };
    });
    json(res, { flights });
  },

  // ?q= a pilot ID ("QFA0007", "qfa7", "7"), a Discord user ID (17 to 20 digits), or part of a name.
  'GET /api/bot/pilots': async (req, res, user, f) => {
    const text = String(f.q || '').trim();
    if (!text || text.length > 60) bad('Search for a pilot ID, a Discord user ID or a name (up to 60 characters).');
    let rows;
    if (/^\d{17,20}$/.test(text)) {
      rows = await q('SELECT * FROM users WHERE discord_id = ?').all(text);
    } else {
      const byId = /^(?:[A-Z]{2,4})?0*(\d{1,9})$/i.exec(text)?.[1];
      // A name: % and _ typed by staff are matched as themselves, not as wildcards.
      rows = byId
        ? await q('SELECT * FROM users WHERE id = ?').all(Number(byId))
        : await q("SELECT * FROM users WHERE name LIKE ? ESCAPE '!' ORDER BY id LIMIT ?").all(`%${text.replace(/[!%_]/g, '!$&')}%`, MAX_RESULTS + 1);
    }
    const ranks = await allRanks();
    json(res, { pilots: await Promise.all(rows.slice(0, MAX_RESULTS).map((u) => card(u, ranks))), more: rows.length > MAX_RESULTS });
  },

  // Every pilot who linked Discord, for the bot's weekly "Pilot role but not linked" report to HR.
  'GET /api/bot/linked': async (req, res) => {
    const rows = await q('SELECT id, discord_id, suspended FROM users WHERE discord_id IS NOT NULL ORDER BY id').all();
    json(res, { pilots: rows.map((u) => ({ pilot_id: pilotId(u), discord_id: u.discord_id, suspended: !!u.suspended })) });
  },

  // Top pilots by accepted flight hours over the last ?days= (1 to 31, default 7), for the bot's weekly post.
  'GET /api/bot/top': async (req, res, user, f) => {
    const days = f.days === undefined ? 7 : Number(f.days);
    if (!Number.isInteger(days) || days < 1 || days > 31) bad('days must be a whole number from 1 to 31.');
    const since = Date.now() - days * 86400e3;
    const top = await q(`SELECT u.id, u.name, u.discord_id, SUM(p.flight_time_min) mins, COUNT(*) flights
                   FROM pireps p JOIN users u ON u.id = p.user_id
                   WHERE p.status = 'accepted' AND p.source <> 'jumpseat' AND p.created >= ? AND u.suspended = 0
                   GROUP BY u.id ORDER BY mins DESC, flights DESC, u.id LIMIT 5`).all(since);
    const totals = await q(`SELECT COUNT(*) flights, COALESCE(SUM(flight_time_min), 0) mins, COUNT(DISTINCT user_id) pilots
                      FROM pireps WHERE status = 'accepted' AND source <> 'jumpseat' AND created >= ?`).get(since);
    json(res, {
      days,
      top: top.map((t) => ({ pilot_id: pilotId(t), name: t.name, discord_id: t.discord_id ?? null, hours: round1(t.mins / 60), flights: t.flights })),
      totals: { flights: totals.flights, hours: round1(totals.mins / 60), pilots: totals.pilots },
    });
  },
};
