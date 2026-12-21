// Booking a route, shared by the website (/book, the dashboard) and the API (the globe's and the ACARS app's JSON, api/booking.js).
// Pilots depart from where they are: their last arrival or jumpseat (locationOf).
import { q, transaction } from './db.js';
import { bad, toId, HttpError } from './lib.js';
import { activeRoutes, airports, locationOf } from './data.js';
import { simbriefDispatchUrl } from './external.js';

export const withPlan = (b) => ({ ...b, simbrief: simbriefDispatchUrl(b) });

// Every airport the timetable or Admin > Airports names.
export const knownIcaos = async () => [...new Set([...(await airports()).map((a) => a.icao), ...(await activeRoutes()).flatMap((r) => [r.dep, r.arr])])];

// A flight that landed with the autopilot on, still waiting for staff, that the pilot hasn't explained yet. They can't book until they do.
// Once staff accept or reject the flight it no longer blocks them.
export const openAutolandQuestion = async (userId) =>
  await q("SELECT id, flight FROM pireps WHERE user_id = ? AND autoland = 1 AND autoland_answer IS NULL AND status = 'pending' ORDER BY id LIMIT 1").get(userId);

export async function bookRoute(user, routeId) {
  const asked = await openAutolandQuestion(user.id);
  if (asked) bad(`${asked.flight} landed with the autopilot on. Before booking another flight, tell staff why on the crew centre website (your dashboard, or My logbook › ${asked.flight}).`);
  const route = await q('SELECT * FROM routes WHERE id = ? AND active = 1').get(toId(routeId));
  if (!route) throw new HttpError(404, 'Route not found');
  const here = await locationOf(user);
  if (route.dep !== here) bad(`You're at ${here} and ${route.flight} leaves from ${route.dep}. Jumpseat to ${route.dep} first.`);
  // The pilot's row stays locked until this transaction ends, so a second request for the same route waits here and then
  // finds the booking the first one made. Without the lock both could look, find nothing, and insert two.
  const id = await transaction(async (tx) => {
    await tx('SELECT id FROM users WHERE id = ? FOR UPDATE').get(user.id);
    const booked = await tx("SELECT id FROM bookings WHERE user_id = ? AND route_id = ? AND status = 'booked'").get(user.id, route.id);
    return booked?.id ?? Number((await tx('INSERT INTO bookings (user_id, route_id, created) VALUES (?, ?, ?)').run(user.id, route.id, Date.now())).lastInsertRowid);
  });
  return withPlan({ id, flight: route.flight, dep: route.dep, arr: route.arr, aircraft: route.aircraft, alternate: route.alternate, flight_level: route.flight_level, cost_index: route.cost_index });
}
