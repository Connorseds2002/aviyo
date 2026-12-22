// Which flights go to staff review, and how many points a flight earns. Staff set the rules at Admin > Review rules.
// A flight that matches no rule is accepted straight away. Each rule has a percentage: the chance a matching flight
// is acted on (100 = always, 0 = never). The action is review (wait for staff) or reject (straight away, the pilot can appeal).
// Manual claims always go to review. A rule whose ACARS data is missing (claims, older apps) never matches.
// Training flights (a route staff add with the same departure and arrival, e.g. circuits at YSSY) skip every rule: accepted straight away.
import { q } from './db.js';
import { nmBetween } from './lib.js';

// unit: the rule has a threshold staff can set, in this unit. threshold: its starting value.
export const RULES = [
  { key: 'random', label: 'Random check', help: 'Every flight. At 100% staff review everything, like before review rules existed. Lower it to spot-check.' },
  { key: 'landing', label: 'Hard landing', unit: 'fpm', threshold: 600, help: 'Landing rate steeper than this.' },
  { key: 'aircraft', label: 'New aircraft type', help: "The pilot's first accepted flight in this type (e.g. B789)." },
  { key: 'livery', label: 'New livery', help: "The pilot's first accepted flight with this exact simulator aircraft, e.g. \"PMDG 737-800 Qantas VH-VXA\". MSFS, P3D and FSX only." },
  { key: 'route', label: 'Off the timetable', help: 'No active route from this departure to this arrival.' },
  { key: 'airspace', label: 'Entered an airspace', help: 'The path flown came inside one of the airspaces (Admin > Airspaces).' },
  { key: 'event', label: 'Event flight', help: "Matches an event's airports, filed between 3 hours before the event starts and 12 hours after." },
  { key: 'points', label: 'High points', unit: 'points', threshold: 50, help: 'The flight earns more than this many points.' },
  { key: 'landing_g', label: 'High landing G', unit: 'G', threshold: 2, help: 'G force at touchdown above this.' },
  { key: 'bounces', label: 'Bounced landing', unit: 'touchdowns', threshold: 1, help: 'More touchdowns than this.' },
  { key: 'sim_rate', label: 'Sim rate', help: 'The simulator ran faster than normal (above 1×) at some point.' },
  { key: 'paused', label: 'Paused', unit: 'seconds', threshold: 300, help: 'Paused for longer than this in total between blocks-off and landing.' },
  { key: 'slew', label: 'Slew', help: 'Slew mode was used.' },
  { key: 'refuel', label: 'Refuelled in the air', help: 'Fuel went up by 50 kg or more while airborne.' },
  { key: 'crash', label: 'Crash', help: 'The simulator reported a crash.' },
  { key: 'gear_up', label: 'Gear-up landing', help: 'Touched down with the gear up.' },
  { key: 'diverted', label: 'Diverted', unit: 'nm', threshold: 10, help: "Touched down further than this from the arrival airport. Also used to tell a diversion apart: the pilot is then placed at the nearest airport within 30 nm instead of the arrival." },
  { key: 'long_flight', label: 'Long flight time', unit: '%', threshold: 30, help: 'Flight time this much longer than the average of accepted flights on the same route (needs 3 or more).' },
  { key: 'fuel_plan', label: 'Fuel off plan', unit: '%', threshold: 15, help: "Block fuel differs from the SimBrief plan by more than this, or landed below the planned final reserve. Only when the pilot's latest SimBrief plan is to this arrival." },
];
// New rules start on at 100%, so nothing is auto-accepted until staff choose to.
for (const r of RULES) await q('INSERT IGNORE INTO review_rules (`key`, enabled, percent, threshold) VALUES (?, 1, 100, ?)').run(r.key, r.threshold ?? null);

export const ruleSettings = async () => new Map((await q('SELECT * FROM review_rules').all()).map((r) => [r.key, r]));

// Custom rules (Admin > Review rules): one flight field, compared with a value. The fields are fixed: these are the flight's numbers and codes.
// kind 'num' takes > < = (e.g. "Landing rate more than 300 fpm"); kind 'text' matches the code exactly.
export const CUSTOM_FIELDS = [
  { key: 'landing_fpm', label: 'Landing rate (fpm)', kind: 'num', unit: 'fpm', get: (r) => (r.rate == null ? null : Math.abs(r.rate)) },
  { key: 'landing_g', label: 'Landing G', kind: 'num', unit: 'G', get: (r) => r.landing_g },
  { key: 'touchdowns', label: 'Touchdowns', kind: 'num', get: (r) => r.touchdowns },
  { key: 'points', label: 'Points earned', kind: 'num', get: (r, points) => points },
  { key: 'flight_min', label: 'Flight time (min)', kind: 'num', unit: 'min', get: (r) => r.mins },
  { key: 'sim_rate', label: 'Highest sim rate', kind: 'num', unit: '×', get: (r) => r.sim_rate_max },
  { key: 'paused_min', label: 'Time paused (min)', kind: 'num', unit: 'min', get: (r) => (r.paused_s == null ? null : r.paused_s / 60) },
  { key: 'landed_nm', label: 'Landed this far from the arrival (nm)', kind: 'num', unit: 'nm', get: (r) => r.landed_nm },
  { key: 'aircraft', label: 'Aircraft type (is)', kind: 'text', get: (r) => r.aircraft },
  { key: 'dep', label: 'From airport (is)', kind: 'text', get: (r) => r.dep },
  { key: 'arr', label: 'To airport (is)', kind: 'text', get: (r) => r.arr },
];

// Does a custom rule match this flight? A missing value never matches.
export function customMatches(rule, r, points) {
  const f = CUSTOM_FIELDS.find((x) => x.key === rule.field);
  const v = f?.get(r, points);
  if (!f || v == null) return false;
  if (f.kind === 'text') return String(v).trim().toUpperCase() === String(rule.value).trim().toUpperCase();
  const x = Number(rule.value);
  return rule.op === '>' ? v > x : rule.op === '<' ? v < x : Math.abs(v - x) < 1e-9;
}

// 10 points per flight hour, plus a landing bonus: 5 for 100 fpm or softer, 2 for 250 fpm or softer.
export function pointsFor(r) {
  const fpm = r.rate == null ? null : Math.abs(r.rate);
  return Math.round(r.mins / 6) + (fpm == null ? 0 : fpm <= 100 ? 5 : fpm <= 250 ? 2 : 0);
}

// The airspace the current flight session's recorded path entered, or null. ACARS clears it on abort and before each start.
// shortcut: checks the points ACARS sends every 20 s (~3 nm apart at cruise), so a circle under ~3 nm across can be missed; check segments if staff need tiny airspaces.
async function airspaceEntered(user, r, now) {
  const path = await q('SELECT lat, lon FROM track WHERE user_id = ? AND callsign = ? AND at > ?').all(user.id, r.flight, now - (r.mins + 60) * 60e3);
  if (!path.length) return null;
  const hit = (await q('SELECT * FROM airspaces WHERE active = 1').all()).find((a) => path.some((p) => nmBetween(p.lat, p.lon, a.lat, a.lon) <= a.radius_nm));
  return hit?.name ?? null;
}

// Why this flight goes to review: a list of { text, reject }, empty = accept it. Call before the PIREP is saved ("first flight" checks).
// r.landed_nm and r.plan (SimBrief fuel in kg) come from acarsFacts in pireps.js, worked out before this.
export async function reviewReasons(user, r, points, now = Date.now(), roll = Math.random) {
  const scheduled = await q('SELECT 1 FROM routes WHERE dep = ? AND arr = ? AND active = 1').get(r.dep, r.arr);
  if (scheduled && r.dep === r.arr) return []; // training flight: only on a route staff added, or anyone could file free hours
  const rules = await ruleSettings();
  const reasons = [];
  const check = (key, hit, reason) => {
    const rule = rules.get(key);
    if (hit && rule?.enabled && roll() * 100 < rule.percent) reasons.push({ text: reason, reject: rule.action === 'reject' });
  };
  const limit = (key) => rules.get(key).threshold;
  const flownBefore = async (column, value) => await q(`SELECT 1 FROM pireps WHERE user_id = ? AND ${column} = ? AND status = 'accepted'`).get(user.id, value);

  check('random', true, 'Random check');
  check('landing', r.rate != null && Math.abs(r.rate) > rules.get('landing').threshold, `Landing ${r.rate} fpm`);
  check('aircraft', r.aircraft && !(await flownBefore('aircraft', r.aircraft)), `First flight in ${r.aircraft}`);
  check('livery', r.title && !(await flownBefore('aircraft_title', r.title)), `New livery: ${r.title}`);
  check('route', !scheduled, `${r.dep}–${r.arr} is not on the timetable`);
  const airspace = rules.get('airspace')?.enabled ? await airspaceEntered(user, r, now) : null;
  check('airspace', airspace, `Entered ${airspace}`);
  const event = await q('SELECT name FROM events WHERE dep = ? AND (arr IS NULL OR arr = ?) AND starts BETWEEN ? AND ?')
    .get(r.dep, r.arr, now - 12 * 3600e3, now + 3 * 3600e3);
  check('event', event, `Event: ${event?.name}`);
  check('points', points > rules.get('points').threshold, `${points} points`);
  check('landing_g', r.landing_g != null && r.landing_g > limit('landing_g'), `Landing ${r.landing_g} G`);
  check('bounces', r.touchdowns != null && r.touchdowns > limit('bounces'), `${r.touchdowns} touchdowns`);
  check('sim_rate', r.sim_rate_max > 1, `Sim rate up to ${r.sim_rate_max}×`);
  check('paused', r.paused_s != null && r.paused_s > limit('paused'), `Paused ${Math.round(r.paused_s / 60)} min`);
  check('slew', r.slew, 'Slew used');
  check('refuel', r.refuelled, 'Fuel added in the air');
  check('crash', r.crashed, 'Crashed');
  check('gear_up', r.gear_up, 'Gear-up landing');
  check('diverted', r.landed_nm != null && r.landed_nm > limit('diverted'), `Landed ${r.landed_nm} nm from ${r.arr}`);
  const usual = await q("SELECT AVG(flight_time_min) mins, COUNT(*) n FROM pireps WHERE dep = ? AND arr = ? AND status = 'accepted' AND source <> 'jumpseat'").get(r.dep, r.arr);
  check('long_flight', usual.n >= 3 && r.mins > usual.mins * (1 + limit('long_flight') / 100),
    `${Math.round(r.mins)} min, usually ${Math.round(usual.mins)} min`);
  const fuel = [];
  if (r.plan?.ramp && r.fuel_out_kg != null && Math.abs(r.fuel_out_kg - r.plan.ramp) / r.plan.ramp * 100 > limit('fuel_plan')) {
    fuel.push(`Block fuel ${Math.round(r.fuel_out_kg)} kg, planned ${Math.round(r.plan.ramp)} kg`);
  }
  if (r.plan?.reserve && r.fuel_in_kg != null && r.fuel_in_kg < r.plan.reserve) {
    fuel.push(`Landed with ${Math.round(r.fuel_in_kg)} kg, below the ${Math.round(r.plan.reserve)} kg reserve`);
  }
  check('fuel_plan', fuel.length, fuel.join(', '));
  for (const rule of await q('SELECT * FROM review_custom_rules ORDER BY id').all()) {
    if (customMatches(rule, r, points) && roll() * 100 < rule.percent) reasons.push({ text: rule.label, reject: rule.action === 'reject' });
  }
  return reasons;
}
