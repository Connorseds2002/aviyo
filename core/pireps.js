// PIREPs: ACARS reports and manual claims share one table and one staff review queue.
import { q, transaction } from './db.js';
import { DISCORD } from './config.js';
import { bad, icao, num, toId, nmBetween, HttpError } from './lib.js';
import { locationOf, pilotId } from './data.js';
import { pirepInReview, pirepDecided } from './notify.js';
import { airportCoords, simbriefOfp, sendDiscordDm, postWebhook, syncRank } from './external.js';
import { logError } from './errors.js';
import { flightRejected, staffAlert, flightLanded } from './messages.js';
import { pointsFor, reviewReasons, ruleSettings } from './review.js';
import { flightScore } from './score.js';

const blank = (v) => v == null || v === '';

// Optional ACARS telemetry, stored in the pireps column of the same name: [min, max, whole number], or 'flag' (true/false).
export const TELEMETRY = {
  landing_g: [0, 10], landing_pitch: [-90, 90], landing_roll: [-180, 180], touchdowns: [1, 100, true],
  sim_rate_max: [0, 1000], paused_s: [0, 1e7, true], fuel_out_kg: [0, 600000], fuel_in_kg: [0, 600000],
  slew: 'flag', refuelled: 'flag', crashed: 'flag', gear_up: 'flag', autoland: 'flag',
};
// null = not sent, undefined = invalid
function telemetry(key, v) {
  if (blank(v)) return null;
  if (TELEMETRY[key] === 'flag') return [true, 1, '1', 'true'].includes(v) ? 1 : [false, 0, '0', 'false'].includes(v) ? 0 : undefined;
  const [min, max, whole] = TELEMETRY[key], n = num(v, min, max);
  return n === null || (whole && !Number.isInteger(n)) ? undefined : n;
}

// The ACARS flight log (lights, flaps, gear, engines... see acars/app/Flight.cs): [{ t (ms), alt (ft), gs (kt), text }].
// Stored as JSON; anything that isn't a list of entries is dropped rather than refusing the flight. Up to 300 entries (Flight.MaxLog).
function flightEvents(v) {
  if (!Array.isArray(v)) return null;
  const n = (x, min, max) => (Number.isFinite(x) && x >= min && x <= max ? Math.round(x) : null);
  const list = v.slice(0, 300).filter((e) => e && typeof e.text === 'string' && n(e.t, 0, 1e14) !== null)
    // Control and bidi-override characters dropped: they could make an entry read differently to staff than what was sent.
    .map((e) => ({ t: Math.round(e.t), alt: n(e.alt, -2000, 100000), gs: n(e.gs, 0, 2000),
      text: e.text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim().slice(0, 80) }))
    .filter((e) => e.text);
  return list.length ? JSON.stringify(list) : null;
}

// ---------- comments on a PIREP: its pilot and staff, on /pirep and /admin/pirep ----------
export const MAX_COMMENT = 1000;

// A comment's text, checked: 1 to MAX_COMMENT characters, without control or bidi-override characters (newlines are kept).
export function commentText(v, what = 'a comment') {
  const text = String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim();
  if (!text) bad(`Write ${what}.`);
  if (text.length > MAX_COMMENT) bad(`Keep it to ${MAX_COMMENT} characters.`);
  return text;
}

// staff: written by staff (the pilot sees "vQFA staff"). action: 'accepted' | 'rejected' when it's the note of a decision.
export const addComment = async (pirepId, userId, staff, body, action = null) => await q(
  'INSERT INTO pirep_comments (pirep_id, user_id, staff, action, body, created) VALUES (?, ?, ?, ?, ?, ?)').run(pirepId, userId, staff ? 1 : 0, action, body, Date.now());

// A PIREP's comments, oldest first, with each writer's name (null once their account is deleted).
export const pirepComments = async (pirepId) => await q(`SELECT c.*, u.name FROM pirep_comments c LEFT JOIN users u ON u.id = c.user_id
  WHERE c.pirep_id = ? ORDER BY c.id`).all(pirepId);

// DM the pilot of a PIREP (if they linked Discord and the bot is set up). In the background: nobody should wait for Discord.
export async function tellPilot(pirepId, message, what) {
  const p = await q('SELECT p.*, u.discord_id FROM pireps p JOIN users u ON u.id = p.user_id WHERE p.id = ?').get(pirepId);
  if (p?.discord_id && DISCORD.botToken) sendDiscordDm(p.discord_id, message(p)).catch(async (e) => await logError(e, what, p.user_id));
}

// The booking can't be used. 409 if this pilot already filed it, so the ACARS app knows a retry after a lost reply worked.
async function bookingGone(bookingId, user) {
  // 'flown' is set by the first of two copies of the same report, before its own report is saved: a second copy must still see it as filed.
  const b = await q('SELECT status FROM bookings WHERE id = ? AND user_id = ?').get(bookingId, user.id);
  if (b?.status === 'flown' || await q('SELECT 1 FROM pireps WHERE booking_id = ? AND user_id = ?').get(bookingId, user.id)) throw new HttpError(409, 'This flight was already filed.');
  bad('Booking not found or already flown');
}

// Check a submitted flight report. Throws a 400 with a helpful message if anything is wrong.
export async function parseReport(fields, user) {
  const report = {
    flight: String(fields.flight || '').trim().toUpperCase(),
    dep: icao(fields.dep),
    arr: icao(fields.arr),
    aircraft: String(fields.aircraft || '').trim().slice(0, 4).toUpperCase() || null,
    title: String(fields.aircraft_title || '').trim().slice(0, 120) || null, // simulator aircraft name, for the new-livery rule
    mins: num(fields.flight_time_min, 1, 2000),
    fuel: blank(fields.fuel_kg) ? null : num(fields.fuel_kg, 0, 600000),
    rate: blank(fields.landing_rate) ? null : num(fields.landing_rate, -5000, 2000),
    lat: blank(fields.landing_lat) ? null : num(fields.landing_lat, -90, 90),
    lon: blank(fields.landing_lon) ? null : num(fields.landing_lon, -180, 180),
    booking: null,
    events: flightEvents(fields.events),
    // What the sim reported (acars/app/Flight.cs Watch): score.js judges a light only if this sim reports it. null from older apps.
    reported: Array.isArray(fields.reported) ? fields.reported.filter((k) => typeof k === 'string' && /^[a-z]{1,20}$/.test(k)).slice(0, 30) : null,
  };
  const invalid = !report.dep || !report.arr || report.mins === null || !/^[A-Z0-9]{2,10}$/.test(report.flight)
    || (!blank(fields.fuel_kg) && report.fuel === null)
    || (!blank(fields.landing_rate) && report.rate === null)
    || (report.lat === null) !== (report.lon === null) || (!blank(fields.landing_lat) && report.lat === null);
  if (invalid) bad('Need flight, dep, arr (ICAO), flight_time_min; optional fuel_kg, landing_rate, aircraft, booking_id, landing_lat + landing_lon');
  for (const key in TELEMETRY) {
    report[key] = telemetry(key, fields[key]);
    if (report[key] === undefined) report[key] = null; // a wild sim reading (e.g. 12 G in a crash) mustn't make the flight unfileable
  }

  if (!blank(fields.booking_id)) {
    const booked = await q(`SELECT b.id, r.flight, r.dep, r.arr FROM bookings b JOIN routes r ON r.id = b.route_id
                      WHERE b.id = ? AND b.user_id = ? AND b.status = 'booked'`)
      .get(toId(fields.booking_id), user.id); // not where they are now: a jumpseat or claim during the flight mustn't block filing it
    if (!booked) await bookingGone(toId(fields.booking_id), user);
    // Staff may have changed the route during the flight: saveReport sends it to review. The booking stays on it, so a retry can't file it twice.
    if (booked.flight !== report.flight || booked.dep !== report.dep || booked.arr !== report.arr) {
      report.mismatch = `Doesn't match booking ${booked.flight} ${booked.dep}–${booked.arr}`;
    }
    report.booking = booked.id;
  }
  return report;
}

// What the review rules and the pilot's new location need from the network, added to an ACARS report before saveReport:
// landed_nm (from the arrival), nearest (our airport within 30 nm of the touchdown) and plan (SimBrief fuel, kg).
// Lookups that fail leave them unset, so filing never fails on them.
export async function acarsFacts(user, r) {
  const ours = r.lat != null ? (await q('SELECT icao FROM airports').all()).map((a) => a.icao) : null;
  // Both at once: the app gives up after 15 s, and each lookup can take up to 8 s.
  const [places, ofp] = await Promise.all([ours && airportCoords([r.arr, ...ours]), user.simbrief ? simbriefOfp(user.simbrief) : null]);
  if (places) {
    const nm = (a) => nmBetween(r.lat, r.lon, a.lat, a.lon);
    if (places.has(r.arr)) r.landed_nm = Math.round(nm(places.get(r.arr)));
    const nearest = ours.map((i) => places.get(i)).filter((a) => a && nm(a) <= 30).sort((a, b) => nm(a) - nm(b))[0];
    r.nearest = nearest?.icao ?? null;
  }
  if (ofp?.destination?.icao_code === r.arr) {
    const kg = (v) => (Number(v) > 0 ? Number(v) * (ofp.params?.units === 'lbs' ? 0.45359237 : 1) : null);
    r.plan = { ramp: kg(ofp.fuel?.plan_ramp), reserve: kg(ofp.fuel?.reserve) };
  }
  return r;
}

// Store a checked report and mark its booking as flown. The review rules decide whether it's accepted now or waits for staff.
// Returns { id, status, score } (score: null for claims, else { score, notes } from score.js).
export const MAX_PIREPS_PER_DAY = 50; // far more than anyone flies: stops a script burying staff's review queue

const overCap = async (tx, userId) => (await tx("SELECT COUNT(*) n FROM pireps WHERE user_id = ? AND source <> 'jumpseat' AND created > ?").get(userId, Date.now() - 86400e3)).n >= MAX_PIREPS_PER_DAY;
const capMessage = `That's ${MAX_PIREPS_PER_DAY} flights in the last 24 hours. Try again later, or ask staff on Discord.`;

export async function saveReport(user, r, source, network, proof = null) {
  if (await overCap(q, user.id)) bad(capMessage); // checked again under the lock below, for reports sent at once
  if (r.mismatch && source === 'claim') bad(`${r.mismatch}. Claim it without the booking, or fix the flight and airports.`);
  const now = Date.now(), points = pointsFor(r), divertLimit = (await ruleSettings()).get('diverted').threshold;
  const score = source === 'acars' ? flightScore(r, JSON.parse(r.events ?? '[]'), divertLimit) : null;
  const reasons = source === 'claim' ? [{ text: 'Manual claim' }] : await reviewReasons(user, r, points, now);
  if (r.mismatch) reasons.push({ text: r.mismatch });
  if (source !== 'acars') r.autoland = null; // a manual claim can't set it: only ACARS sees the autopilot
  // Autopilot still on at touchdown: staff review it, and the pilot must say why before booking again (booking.js openAutolandQuestion).
  if (source === 'acars' && r.autoland) reasons.push({ text: 'Autoland: the autopilot was on at touchdown' });
  // An autoland always waits for staff, even when a rule would reject it: the pilot must answer first (and can't book until then).
  // The reject rule's reason stays in review_reasons, so staff see it and can reject the flight themselves.
  const rejects = source === 'acars' && r.autoland ? [] : reasons.filter((x) => x.reject).map((x) => x.text);
  const status = rejects.length ? 'rejected' : reasons.length ? 'pending' : 'accepted';
  const why = reasons.map((x) => x.text).join('; ');
  const extra = Object.keys(TELEMETRY);
  // The booking is claimed and the PIREP saved in one transaction: a double-submit waits on the claim and gets 409, and a save
  // that fails leaves the booking booked. A claimed booking with no PIREP would tell the app's retry "already filed" and lose the flight.
  const id = await transaction(async (tx) => {
    await tx('SELECT id FROM users WHERE id = ? FOR UPDATE').get(user.id); // reports sent at once take turns for the cap
    if (await overCap(tx, user.id)) bad(capMessage);
    if (r.booking && !(await tx("UPDATE bookings SET status = 'flown' WHERE id = ? AND status = 'booked'").run(r.booking)).changes) await bookingGone(r.booking, user);
    return Number((await tx(`INSERT INTO pireps (user_id, booking_id, flight, dep, arr, aircraft, aircraft_title, flight_time_min, fuel_kg, landing_rate,
                                        landing_lat, landing_lon, points, review_reasons, reject_reason, status, network, source, proof, created,
                                        landed_nm, events, score, score_notes, ${extra.join(', ')})
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${', ?'.repeat(extra.length)})`)
    .run(user.id, r.booking, r.flight, r.dep, r.arr, r.aircraft, r.title ?? null, Math.round(r.mins), r.fuel, r.rate, r.lat ?? null, r.lon ?? null,
      points, why || null, rejects.join('; ') || null, status, network, source, proof, now,
      r.landed_nm ?? null, r.events ?? null, score?.score ?? null, score ? JSON.stringify(score.notes) : null, ...extra.map((k) => r[k] ?? null))).lastInsertRowid);
  });
  if (rejects.length) await tellPilot(id, (p) => flightRejected(p, p.reject_reason), 'auto-rejected flight DM');
  if (status === 'pending') await pirepInReview(id); else if (status === 'rejected') await pirepDecided(id); // emails to the pilot
  if (status === 'accepted') await syncRank(user.id);
  else if (DISCORD.staffWebhook) {
    const p = { id, status, flight: r.flight, dep: r.dep, arr: r.arr, review_reasons: why, reject_reason: rejects.join('; ') };
    postWebhook(DISCORD.staffWebhook, staffAlert(p, `${user.name} (${pilotId(user)})`)).catch(async (e) => await logError(e, 'staff alert on Discord', user.id));
  }
  // Members' channel: landed with ACARS (claims and auto-rejected flights aren't posted).
  if (source === 'acars' && status !== 'rejected' && DISCORD.flightsWebhook) {
    const p = { flight: r.flight, dep: r.dep, arr: r.arr, aircraft: r.aircraft, flight_time_min: Math.round(r.mins), landing_rate: r.rate, network };
    postWebhook(DISCORD.flightsWebhook, flightLanded(p, `${user.name} (${pilotId(user)})`)).catch(async (e) => await logError(e, 'landing post on Discord', user.id));
  }
  // The path was only needed for the airspace rule. Abandoned paths: cleanupOldTracks below, every 15 minutes.
  await q('DELETE FROM track WHERE user_id = ?').run(user.id);
  // The pilot is now at the arrival, or after a diversion at the nearest airport we know (else they stay put).
  // A manual claim moves them only if it leaves from where they are, so claiming an old flight doesn't.
  const diverted = r.landed_nm > divertLimit;
  const to = diverted ? r.nearest : r.arr;
  if (to && (source === 'acars' || r.dep === await locationOf(user))) await q('UPDATE users SET location = ? WHERE id = ?').run(to, user.id);
  return { id, status, score };
}

// Remove abandoned flight paths on the two-day privacy-retention schedule.
export async function cleanupOldTracks(now = Date.now()) {
  return (await q('DELETE FROM track WHERE at < ?').run(now - 2 * 86400e3)).changes;
}

// Tour legs must be flown in order; each counts once an accepted PIREP matches it.
export const acceptedLegs = async (userId) => await q("SELECT dep, arr FROM pireps WHERE user_id = ? AND status = 'accepted' AND source <> 'jumpseat' ORDER BY id").all(userId);

export function tourProgress(tour, pireps) {
  const legs = tour.legs.split(',');
  let done = 0;
  for (const p of pireps) {
    if (done < legs.length && legs[done] === `${p.dep}-${p.arr}`) done++;
  }
  return { done, total: legs.length };
}
