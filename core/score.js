// The flight score (0-100) of an ACARS PIREP: 100 minus a deduction for each thing that went wrong, from the landing data, the
// cheat checks and the flight log (lights at blocks off, takeoff and touchdown). Worked out once when the flight is filed (pireps.js).
// Claims and jumpseats have no score. Each deduction says why, so the pilot can see what to do better.

// Lights the ACARS flight log reports by name (acars/app/Flight.cs), and their keys in the report's `reported` list. The log has only
// changes, and nothing for a light that starts off, so a light the sim reported but the log never mentions was off.
const LIGHT = /^(Landing lights|Strobes|Beacon|Nav lights) (on|off)$/;
const KEY = { 'Landing lights': 'landing', Strobes: 'strobe', Beacon: 'beacon', 'Nav lights': 'nav' };

// The lights' state at blocks off, takeoff and touchdown, or null if we don't know what the sim reports (older apps).
function lightsAt(events, reported) {
  if (!reported) return null;
  const on = new Set(), at = {};
  for (const e of events) {
    const m = LIGHT.exec(e.text);
    if (m) { if (m[2] === 'on') on.add(m[1]); else on.delete(m[1]); }
    const moment = e.text === 'Blocks off' ? 'blocksOff' : e.text === 'Takeoff' ? 'takeoff' : e.text.startsWith('Touchdown at') ? 'touchdown' : null;
    if (moment && !at[moment]) at[moment] = new Set(on);
  }
  return at;
}

export const grade = (score) => (score >= 90 ? 'Excellent' : score >= 75 ? 'Good' : score >= 50 ? 'Fair' : 'Poor');

// r: a checked report (pireps.js parseReport + acarsFacts). divertLimit: the diversion rule's distance in nm.
// Returns { score, notes: [{ text, points }] }, points being what each item cost.
export function flightScore(r, events, divertLimit) {
  const notes = [];
  const lose = (points, text) => notes.push({ text, points });
  const fpm = r.rate == null ? null : Math.abs(r.rate);
  if (fpm > 600) lose(30, `Very hard landing (${fpm} fpm)`);
  else if (fpm > 400) lose(20, `Hard landing (${fpm} fpm)`);
  else if (fpm > 250) lose(10, `Firm landing (${fpm} fpm)`);
  if (r.landing_g > 2) lose(15, `High G at touchdown (${r.landing_g} G)`);
  else if (r.landing_g > 1.6) lose(5, `Firm G at touchdown (${r.landing_g} G)`);
  if (r.touchdowns > 1) lose(Math.min(20, 10 * (r.touchdowns - 1)), `Bounced (${r.touchdowns} touchdowns)`);
  if (r.landing_pitch != null && r.landing_pitch < 0) lose(10, `Nose-first touchdown (pitch ${r.landing_pitch}°)`);
  else if (r.landing_pitch > 9) lose(10, `Tail strike risk (pitch ${r.landing_pitch}°)`);
  if (Math.abs(r.landing_roll ?? 0) > 5) lose(5, `Touched down banked ${Math.abs(r.landing_roll)}°`);
  if (r.landed_nm > divertLimit) lose(10, `Landed ${r.landed_nm} nm from ${r.arr}`);

  const at = lightsAt(events, r.reported);
  // Only a light this sim reports: a missing reading isn't "off" (X-Plane's light datarefs, for one, are optional).
  const off = (moment, light) => at?.[moment] && r.reported.includes(KEY[light]) && !at[moment].has(light);
  if (off('blocksOff', 'Beacon')) lose(5, 'Beacon off when moving off the stand');
  if (off('blocksOff', 'Nav lights')) lose(3, 'Nav lights off when moving off the stand');
  if (off('takeoff', 'Landing lights')) lose(5, 'Landing lights off for takeoff');
  if (off('takeoff', 'Strobes')) lose(3, 'Strobes off for takeoff');
  if (off('touchdown', 'Landing lights')) lose(5, 'Landing lights off for landing');

  if (r.sim_rate_max > 1) lose(20, `Sim rate up to ${r.sim_rate_max}×`);
  if (r.paused_s > 300) lose(5, `Paused ${Math.round(r.paused_s / 60)} min`);
  if (r.slew) lose(30, 'Slew used');
  if (r.refuelled) lose(20, 'Fuel added in the air');
  if (r.gear_up) lose(50, 'Gear-up landing');
  if (r.crashed) lose(100, 'Crashed');
  return { score: Math.max(0, 100 - notes.reduce((sum, n) => sum + n.points, 0)), notes };
}
