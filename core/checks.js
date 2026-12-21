// System checks: when ACARS files a flight, look for signs that the app or the site misread something, so the code can be fixed.
// For example a gear-up landing reported while the flight log had the gear down, or a simulator that never reports its lights.
// These flag the issue, never the flight: the PIREP's status, score and review don't change. Each issue is grouped by the simulator
// and aircraft it happened with (aircraft and sims report things differently), counted, and listed at Admin > System checks.
import { VA_NAME } from './brand.js';
import { q } from './db.js';
import { compareVersions } from './lib.js';
import { logError } from './errors.js';

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim().slice(0, max);

// The state of one item at each log entry: replay "Gear down"/"Gear up" etc. `parse` maps an entry's text to a value, or undefined.
// Before the first entry the item is `initial` (the app doesn't log an item that starts off), or null if the log never mentions it.
function replay(events, parse, initial) {
  if (!events.some((e) => parse(e.text) !== undefined)) return () => null;
  return (moment) => {
    let state = initial;
    for (const e of events) {
      const v = parse(e.text);
      if (v !== undefined) state = v;
      if (moment(e)) return state;
    }
    return undefined; // the moment isn't in the log
  };
}
const isTouchdown = (e) => e.text.startsWith('Touchdown at');

// f: the fields ACARS sent. r: the checked report (pireps.js parseReport + acarsFacts). Returns [{ kind, text, perAircraft }]:
// perAircraft issues are grouped by simulator and aircraft, the rest by what they are about (in kind).
export function flightChecks(f, r, { version = '0', latest = null, fleet = [], telemetry = [] } = {}) {
  const found = [];
  const flag = (kind, text, perAircraft = true) => found.push({ kind, text, perAircraft });
  const events = JSON.parse(r.events ?? '[]');
  const sent = Array.isArray(f.events) ? f.events.length : null;

  // Readings that disagree with each other
  const gearAt = replay(events, (t) => (t === 'Gear down' ? 'down' : t === 'Gear up' ? 'up' : undefined), 'up')(isTouchdown);
  if (r.gear_up === 1 && gearAt === 'down') flag('gear-up-but-down', 'Gear-up landing reported, but the flight log had the gear down at touchdown');
  if (r.gear_up === 0 && gearAt === 'up') flag('gear-down-but-up', 'Landing reported with the gear down, but the flight log had the gear up at touchdown');
  const apAt = replay(events, (t) => (t === 'Autopilot on' ? 'on' : t === 'Autopilot off' ? 'off' : undefined), 'off')(isTouchdown);
  if (r.autoland === 1 && apAt !== 'on' && apAt !== undefined) flag('autoland-but-off', 'Autoland reported, but the flight log had the autopilot off (or never on) at touchdown');
  if (r.autoland === 0 && apAt === 'on') flag('manual-but-on', 'Manual landing reported, but the flight log had the autopilot on at touchdown');
  const touchdown = events.find(isTouchdown);
  const loggedRate = touchdown ? Number(/^Touchdown at (-?\d+(?:\.\d+)?) fpm/.exec(touchdown.text)?.[1]) : NaN;
  if (Number.isFinite(loggedRate) && r.rate != null && loggedRate >= -5000 && loggedRate <= 2000 && Math.abs(loggedRate - r.rate) > 1) {
    flag('rate-mismatch', `Landing rate ${r.rate} fpm reported, but the flight log says touchdown at ${loggedRate} fpm`);
  }
  const bounces = events.map((e) => Number(/^Bounce: touchdown (\d+)$/.exec(e.text)?.[1])).filter(Number.isFinite);
  if (touchdown && r.touchdowns != null && events.length < 300 && r.touchdowns !== Math.max(1, ...bounces)) {
    flag('touchdowns-mismatch', `${r.touchdowns} touchdowns reported, but the flight log shows ${Math.max(1, ...bounces)}`);
  }
  if (r.rate > 0) flag('rate-positive', `Landing rate of +${r.rate} fpm: climbing at touchdown`);
  if (r.landing_g != null && r.landing_g < 0.5) flag('g-low', `Touchdown G of ${r.landing_g}: below 0.5 G`);
  const enginesAt = replay(events, (t) => (t === 'Engines off' ? 0 : t === '1 engine running' ? 1 : /^(\d+) engines running$/.test(t) ? Number(t.split(' ')[0]) : undefined), 0)((e) => e.text === 'Takeoff');
  if (enginesAt === 0) flag('engines-off-takeoff', 'The flight log had no engines running at takeoff');
  if (r.fuel_in_kg != null && r.fuel_out_kg != null && r.fuel_in_kg > r.fuel_out_kg + 50 && !r.refuelled) {
    flag('fuel-gained', `More fuel at touchdown (${Math.round(r.fuel_in_kg)} kg) than at blocks off (${Math.round(r.fuel_out_kg)} kg), with no refuel flagged`);
  }
  if (events.some((e, i) => i && e.t < events[i - 1].t)) flag('log-order', 'Flight log entries out of time order');
  const blocksOff = events.find((e) => e.text === 'Blocks off');
  if (blocksOff && touchdown && (touchdown.t - blocksOff.t) / 60000 > r.mins + 2) {
    flag('time-mismatch', `${Math.round((touchdown.t - blocksOff.t) / 60000)} min from blocks off to touchdown in the log, but a flight time of ${r.mins} min`);
  }

  // Readings that went missing or didn't fit
  if (sent !== null && sent > events.length) flag('log-dropped', `${sent - events.length} flight log entr${sent - events.length === 1 ? 'y was' : 'ies were'} dropped as malformed`);
  if (events.length >= 300) flag('log-full', 'The flight log reached its 300-entry limit, so the rest of the flight wasn\'t logged', false);
  if (compareVersions(version, '0.0.1') >= 0) { // every Aviyo app sends a flight log; other clients send no version
    if (!events.length) flag('no-log', 'No flight log was sent');
    else if (r.reported && !['landing', 'strobe', 'beacon', 'nav', 'taxi'].some((k) => r.reported.includes(k))) flag('no-lights', 'The simulator never reported the lights');
    else if (r.reported && !['landing', 'strobe', 'beacon', 'nav'].every((k) => r.reported.includes(k))) {
      flag('some-lights', `The simulator didn't report every light (missing: ${['landing', 'strobe', 'beacon', 'nav'].filter((k) => !r.reported.includes(k)).join(', ')})`);
    }
    if (r.autoland == null) flag('no-autopilot', 'The autopilot was never reported');
  }
  if (r.landing_g == null && r.touchdowns == null) flag('no-telemetry', 'No touchdown data (G, bounces) was reported');
  for (const key of telemetry) if (f[key] != null && f[key] !== '' && r[key] == null) flag(`bad-${key}`, `${key} of ${clean(f[key], 20)} was out of range and dropped`);
  if (r.aircraft && fleet.length && !fleet.includes(r.aircraft)) flag(`unknown-type-${r.aircraft}`, `Aircraft type ${r.aircraft} isn't in Admin › Fleet`, false);
  if (r.lat != null && r.landed_nm == null) flag(`no-coords-${r.arr}`, `No coordinates for ${r.arr}, so the landing distance couldn't be checked`, false);
  if (latest && compareVersions(version, latest) < 0) flag(`old-app-${clean(version, 20)}`, `Filed with ${VA_NAME} ACARS ${clean(version, 20)}; the latest is ${latest}`, false);
  return found;
}

// Counts each issue at Admin > System checks: once per issue, simulator and aircraft, with the latest PIREP as an example.
export async function recordChecks(found, f, r, pirepId) {
  const sim = clean(f.sim, 40) || 'Unknown simulator', aircraft = clean(r.title, 120) || r.aircraft || 'Unknown aircraft';
  const now = Date.now();
  for (const c of found) {
    const where = c.perAircraft ? [sim, aircraft] : [null, null];
    const key = [c.kind, ...where].filter(Boolean).join('|').slice(0, 190);
    try {
      await q(`INSERT INTO system_checks (check_key, kind, message, sim, aircraft, count, first_at, last_at, pirep_id) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
               AS new ON DUPLICATE KEY UPDATE count = system_checks.count + 1, message = new.message, last_at = new.last_at, pirep_id = new.pirep_id`)
        .run(key, c.kind.slice(0, 64), c.text, ...where, now, now, pirepId);
    } catch (e) { await logError(e, 'recording a system check'); } // never stops a flight being filed
  }
}
