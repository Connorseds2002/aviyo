// API for the vQFA ACARS app. It logs in with the pilot's API key: "Authorization: Bearer <key>".
import { VA_NAME } from '../core/brand.js';
import { q, transaction } from '../core/db.js';
import { DISCORD, ACARS_MIN_VERSION, ACARS_URL, BASE_URL } from '../core/config.js';
import { json, bad, icao, num, nmBetween, compareVersions, HttpError } from '../core/lib.js';
import { onlineNetwork, ivaoAirportAtc, airportCoords, metar, taf, simbriefOfp, sendDiscordDm } from '../core/external.js';
import { logError } from '../core/errors.js';
import { arrivalBriefing as briefingMessage } from '../core/messages.js';
import { parseReport, saveReport, acarsFacts, TELEMETRY } from '../core/pireps.js';
import { flightChecks, recordChecks } from '../core/checks.js';
import { bookingsFor, locationOf, acarsVersion } from '../core/data.js';
import { withPlan } from '../core/booking.js';
import { endAppLogin } from '../core/auth.js';
import { sendFlightMessage, attachFlightMessages, closeFlightMessages, pilotMessages } from '../core/flight-messages.js';

const BRIEFING_MINUTES = 30;
const TRACK_GAP = 5000; // ms between two kept points of a flight's path

// What an app older than ACARS_MIN_VERSION may still do: finish a flight already under way (positions, filing it, aborting)
// and sign out. Everything else (bookings, starting a flight, booking) asks the pilot to update first.
const OLD_APP_ALLOWED = new Set(['/api/acars/position', '/api/acars/pirep', '/api/acars/abort', '/api/acars/signout']);
export function checkAppVersion(req, path) {
  if (!ACARS_MIN_VERSION || OLD_APP_ALLOWED.has(path)) return;
  const version = String(req.headers['x-acars-version'] || '0'); // apps before 1.1.0 don't send it
  if (compareVersions(version, ACARS_MIN_VERSION) >= 0) return;
  const download = ACARS_URL.startsWith('/') ? BASE_URL + ACARS_URL : ACARS_URL;
  throw new HttpError(426, `This version of ${VA_NAME} ACARS is too old. Download version ${ACARS_MIN_VERSION} or newer from ${download}, run it, and log in again. It keeps itself up to date after that.`);
}

// Within 30 minutes of landing, send the pilot (if they linked Discord) an arrival weather briefing.
// ETA = straight-line distance / ground speed: approximate, intended as a simulator heads-up.
export async function arrivalBriefing(user, p) {
  if (!DISCORD.botToken || !user.discord_id || !p.arr || p.gs < 100) return; // < 100 kt: still on the ground
  const arr = (await airportCoords([p.arr])).get(p.arr);
  if (!arr || nmBetween(p.lat, p.lon, arr.lat, arr.lon) / p.gs * 60 > BRIEFING_MINUTES) return;
  // Claim it before any network wait, so the next position update (20 s later) can't send a second one.
  if (!(await q('UPDATE positions SET briefed = ? WHERE user_id = ? AND briefed IS NULL').run(Date.now(), user.id)).changes) return;

  const ofp = user.simbrief ? await simbriefOfp(user.simbrief) : null;
  const altn = ofp?.destination?.icao_code === p.arr ? icao(ofp.alternate?.icao_code) : null; // only if the plan is for this flight
  const codes = [p.arr, altn].filter(Boolean);
  // On IVAO: who is controlling the landing airport, from the whazzup feed the crew centre already downloads (cached 60 s).
  const ivaoAtc = async () => (user.ivao && await onlineNetwork(user) === 'IVAO' ? ivaoAirportAtc(p.arr) : null);
  const [reports, forecasts, atc] = await Promise.all([metar(codes), taf([p.arr]), ivaoAtc().catch(() => null)]);
  const rawMetar = (code) => reports.find((m) => m.icaoId === code)?.rawOb;
  const rawTaf = (code) => forecasts.find((t) => t.icaoId === code)?.rawTAF;
  const etaMinutes = Math.max(1, Math.round(nmBetween(p.lat, p.lon, arr.lat, arr.lon) / p.gs * 60));
  const eta = new Date(Date.now() + etaMinutes * 60000).toISOString().slice(11, 16) + 'Z';
  await sendDiscordDm(user.discord_id, briefingMessage({ callsign: p.callsign, arr: p.arr, dep: p.dep, etaMinutes, eta,
    arrMetar: rawMetar(p.arr), arrTaf: rawTaf(p.arr), altn, altnMetar: altn && rawMetar(altn), atc }));
}

export default {
  'GET /api/acars/bookings': async (req, res, user) => json(res, {
    pilot: { name: user.name, simbrief: user.simbrief, vatsim: user.vatsim, ivao: user.ivao, location: await locationOf(user) },
    bookings: (await bookingsFor(user.id, await locationOf(user))).map(withPlan), // simbrief: link that opens SimBrief pre-filled
  }),

  // Weather at the pilot's airport for the app's home screen: the raw METAR and TAF (aviationweather.gov, cached by core/external.js).
  'GET /api/acars/airport-weather': async (req, res, user) => {
    const location = await locationOf(user);
    if (!location) return json(res, { icao: null, metar: null, taf: null });
    const [reports, forecasts] = await Promise.all([metar([location]), taf([location])]);
    json(res, {
      icao: location,
      metar: reports.find((m) => m.icaoId === location)?.rawOb ?? null,
      taf: forecasts.find((t) => t.icaoId === location)?.rawTAF ?? null,
    });
  },

  // "Sign out" in the app: this app's login ends here too, so a copy of it left on the computer is useless.
  'POST /api/acars/signout': async (req, res) => { await endAppLogin(req); json(res, { ok: true }); },

  // Start/abort a flight session: discard any previous path so an abandoned attempt cannot affect review.
  'POST /api/acars/flight/start': async (req, res, user) => {
    await q('DELETE FROM track WHERE user_id = ?').run(user.id);
    await q('DELETE FROM positions WHERE user_id = ?').run(user.id);
    await closeFlightMessages(user.id); // messages from an earlier attempt never go with this flight's PIREP
    json(res, { ok: true });
  },

  'POST /api/acars/abort': async (req, res, user) => {
    await q('DELETE FROM track WHERE user_id = ?').run(user.id);
    await q('DELETE FROM positions WHERE user_id = ?').run(user.id);
    await closeFlightMessages(user.id);
    json(res, { ok: true });
  },

  // Latest position for the live map (one row per pilot, replaced each time).
  'POST /api/acars/position': async (req, res, user, f) => {
    const position = [num(f.lat, -90, 90), num(f.lon, -180, 180), num(f.alt, -2000, 70000), num(f.gs, 0, 2000), num(f.hdg, 0, 360)];
    const callsign = String(f.callsign || '').trim().toUpperCase();
    if (position.includes(null) || !/^[A-Z0-9]{2,10}$/.test(callsign)) bad('Need callsign, lat, lon, alt, gs, hdg');
    // 'briefed' stays while it's the same flight (same callsign and arrival, updated within the hour), else starts over.
    await transaction(async (tx) => { // the positions row stays locked until the end, so updates sent at once take turns
      await tx(`INSERT INTO positions (user_id, callsign, lat, lon, alt, gs, hdg, dep, arr, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) AS new
         ON DUPLICATE KEY UPDATE callsign = new.callsign, lat = new.lat, lon = new.lon, alt = new.alt,
           gs = new.gs, hdg = new.hdg, dep = new.dep, arr = new.arr, updated = new.updated,
           briefed = CASE WHEN positions.callsign = new.callsign AND positions.arr <=> new.arr
                           AND positions.updated > new.updated - 3600000 THEN positions.briefed END`)
        .run(user.id, callsign, ...position, icao(f.dep), icao(f.arr), Date.now());
      // The path, for the airspace rule: a point every few seconds at most (the app sends one every 20 s), so it can't fill the database.
      if (await tx('SELECT 1 FROM track WHERE user_id = ? AND at > ? LIMIT 1').get(user.id, Date.now() - TRACK_GAP)) return;
      await tx('INSERT INTO track (user_id, callsign, lat, lon, at) VALUES (?, ?, ?, ?, ?)').run(user.id, callsign, position[0], position[1], Date.now());
    });
    json(res, { ok: true });
    // Not awaited: the app's position update shouldn't wait for Discord, METARs or SimBrief.
    arrivalBriefing(user, { callsign, lat: position[0], lon: position[1], gs: position[3], dep: icao(f.dep), arr: icao(f.arr) })
      .catch(async (e) => await logError(e, 'arrival briefing on Discord', user.id));
  },

  // Messages to staff during a flight (go-around, diversion, maintenance...). Staff reply on Admin > Pilot messages.
  'POST /api/acars/message': async (req, res, user, f) => json(res, { id: await sendFlightMessage(user, f) }, 201),
  'GET /api/acars/messages': async (req, res, user) => json(res, { messages: await pilotMessages(user.id) }),

  'POST /api/acars/pirep': async (req, res, user, f) => {
    const report = await parseReport(f, user);
    const [network] = await Promise.all([onlineNetwork(user), acarsFacts(user, report)]);
    const { id, status, score } = await saveReport(user, report, 'acars', network);
    await attachFlightMessages(user.id, id); // the messages sent during this flight go with its PIREP
    try { // Admin > System checks: readings that look wrong, for fixing the code. Never stops the flight being filed.
      const fleet = (await q('SELECT DISTINCT type FROM aircraft').all()).map((a) => a.type);
      await recordChecks(flightChecks(f, report, { version: String(req.headers['x-acars-version'] || '0'), latest: acarsVersion(), fleet, telemetry: Object.keys(TELEMETRY) }), f, report, id);
    } catch (e) { await logError(e, 'system checks', user.id); }
    await q('DELETE FROM positions WHERE user_id = ?').run(user.id); // landed: off the live map
    json(res, { id, network, status, score: score.score, score_notes: score.notes }, 201); // the app shows the score with the last flight
  },
};
