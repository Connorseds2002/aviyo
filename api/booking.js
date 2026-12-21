// The booking JSON behind the globe on /book (web/assets/book.js) and vQFA ACARS's Book tab: book, cancel, jumpseat, weather.
// Served twice: /api/... for the website (session cookie) and /api/acars/... for the app (API key).
import { q, transaction } from '../core/db.js';
import { json, bad, icao, toId, HttpError } from '../core/lib.js';
import { activeRoutes, airports, bookingsFor, locationOf, hubIcaos } from '../core/data.js';
import { setting } from '../core/notify.js';
import { airportCoords, weatherGrid, metar, simbriefOfp } from '../core/external.js';
import { bookRoute, knownIcaos, withPlan } from '../core/booking.js';

// Where pilots may jumpseat to: our bases (hubs) only, unless the CEO or DCEO allow everywhere (Admin > Settings). null = anywhere.
// Only the destination is checked, so a pilot who landed at an outstation can always jumpseat back to a base.
const MAX_JUMPSEATS_PER_DAY = 20;
const jumpseatBases = async () => (await setting('jumpseat_anywhere', '0') === '1' ? null : new Set(await hubIcaos()));

// The pilot's latest SimBrief plan in a few fields the booking globe shows; null with no SimBrief username or SimBrief down.
async function latestPlan(user) {
  const o = user.simbrief ? await simbriefOfp(user.simbrief) : null;
  if (!o) return null;
  return { flight: `${o.general?.icao_airline ?? ''}${o.general?.flight_number ?? ''}`, dep: o.origin?.icao_code ?? null,
    arr: o.destination?.icao_code ?? null, alternate: o.alternate?.icao_code ?? null, aircraft: o.aircraft?.name ?? o.aircraft?.icao_code ?? null,
    distance: o.distance, enroute: o.times?.est_time_enroute ?? null, fuel: o.fuel?.plan_ramp ?? null, reserve: o.fuel?.reserve ?? null, units: o.params?.units ?? 'kg', path: o.path ?? [] };
}

const api = {
  'GET book/map': async (req, res, user) => {
    const location = await locationOf(user);
    const listed = new Map((await airports()).map((a) => [a.icao, a]));
    const coords = await airportCoords([...await knownIcaos(), location]);
    const bases = await jumpseatBases();
    return json(res, {
      location,
      airports: [...coords.values()].map((p) => ({ icao: p.icao, name: listed.get(p.icao)?.name || p.name, lat: p.lat, lon: p.lon,
        hub: !!listed.get(p.icao)?.hub, jumpseat: !bases || bases.has(p.icao) })),
      routes: (await activeRoutes()).map((r) => ({ id: r.id, flight: r.flight, dep: r.dep, arr: r.arr, aircraft: r.aircraft })),
      bookings: (await bookingsFor(user.id, location)).map(withPlan),
      plan: await latestPlan(user),
    });
  },
  'POST book': async (req, res, user, f) => json(res, await bookRoute(user, f.route_id)),
  'POST book/cancel': async (req, res, user, f) => {
    const { changes } = await q("UPDATE bookings SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'booked'").run(toId(f.id), user.id);
    if (!changes) throw new HttpError(404, 'Booking not found');
    json(res, { ok: true });
  },
  'POST jumpseat': async (req, res, user, f) => {
    const to = icao(f.icao);
    if (!to || !(await knownIcaos()).includes(to)) bad('Pick an airport on the timetable.');
    const bases = await jumpseatBases();
    if (bases && !bases.has(to)) bad(`Jumpseats go to our bases only: ${[...bases].join(', ')}.`);
    // The pilot's row is locked until this ends, so requests sent at once take turns: each sees the ones before it,
    // for the daily cap and for where the pilot is now.
    await transaction(async (tx) => {
      const me = await tx('SELECT location FROM users WHERE id = ? FOR UPDATE').get(user.id);
      const from = await locationOf({ ...user, location: me.location });
      // Each jumpseat writes a PIREP: a cap stops a script (or a stuck button) filling the logbook and the database.
      const today = (await tx("SELECT COUNT(*) n FROM pireps WHERE user_id = ? AND source = 'jumpseat' AND created > ?").get(user.id, Date.now() - 86400000)).n;
      if (today >= MAX_JUMPSEATS_PER_DAY) bad(`That's ${MAX_JUMPSEATS_PER_DAY} jumpseats in the last 24 hours. Try again later.`);
      await tx('UPDATE users SET location = ? WHERE id = ?').run(to, user.id);
      // In the logbook as an accepted PIREP worth nothing: 0 min, 0 points (left out of flight counts, tours and review averages).
      if (from !== to) {
        await tx(`INSERT INTO pireps (user_id, flight, dep, arr, flight_time_min, points, status, network, source, created)
                  VALUES (?, 'Jumpseat', ?, ?, 0, 0, 'accepted', 'Jumpseat', 'jumpseat', ?)`).run(user.id, from, to, Date.now());
      }
    });
    json(res, { location: to });
  },
  'GET weather': async (req, res) => json(res, await weatherGrid()),
  // Only our airports: any code would let a script make the server fetch (and cache) weather for thousands of airports.
  'GET metar': async (req, res, user, f) => json(res, { raw: (await knownIcaos()).includes(icao(f.icao)) ? (await metar([f.icao]))[0]?.rawOb ?? null : null }),
};

const routes = {};
for (const [key, handler] of Object.entries(api)) {
  const [method, path] = key.split(' ');
  routes[`${method} /api/${path}`] = handler;
  routes[`${method} /api/acars/${path}`] = handler;
}
export default routes;
