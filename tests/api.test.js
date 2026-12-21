// API tests: the public JSON API (/api/routes etc.) and the ACARS app API (/api/acars/*).
// Boots the real server on its own port and temp database. Website pages are in web.test.js.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dbFor, useServer } from './helpers.js';

const { ready, form, get, page, api, jpost, register, setup2fa, apiKey, dir, dbName } = useServer(3998);
let admin, pilot, key;

// An airline with one visible route (QFA1) and one hidden one (QFA3), and a pilot with a booking.
before(async () => {
  await ready;
  admin = await register('Admin', 'a@x.io');
  await setup2fa(admin); // the first account is admin, and staff must use 2FA
  await form('/admin/airports', { icao: 'YSSY', name: 'Sydney', hub: 1 }, admin);
  await form('/admin/airports', { icao: 'YMML', name: 'Melbourne', hub: 1 }, admin);
  await form('/admin/airports', { icao: 'YBAS', name: 'Alice Springs' }, admin); // not a base
  await form('/admin/fleet', { type: 'B738', reg: 'VH-VXA' }, admin);
  await form('/admin/routes', { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738' }, admin);
  await form('/admin/routes', { flight: 'QFA3', dep: 'YSSY', arr: 'YBBN', aircraft: 'B738' }, admin);
  await form('/admin/routes/toggle', { id: 2 }, admin); // hide QFA3
  await form('/admin/tours', { name: 'East Coast', legs: 'YSSY-YMML' }, admin);
  await form('/admin/events', { name: 'Fly-in', starts: '2099-01-01T10:00', dep: 'YSSY' }, admin);
  pilot = await register('Pilot', 'p@x.io');
  await form('/book', { route_id: 1 }, pilot);
  key = await apiKey(pilot);
});

// The app downloads the installer by itself and runs it only if its SHA-256 matches. Only with no real build in acars/dist.
test('ACARS version check gives the installer hash and size, and a new installer gets a new hash', async (t) => {
  const dist = new URL('../acars/dist/', import.meta.url), exe = new URL('aviyo-acars-setup.exe', dist), txt = new URL('version.txt', dist);
  if (existsSync(exe) || existsSync(txt)) return t.skip('a real build is in acars/dist');
  mkdirSync(dist, { recursive: true });
  try {
    writeFileSync(exe, 'MZ first'); writeFileSync(txt, '9.9.9\n');
    const sha = (s) => createHash('sha256').update(s).digest('hex');
    assert.deepEqual(await (await get('/api/acars-version')).json(), { version: '9.9.9', sha256: sha('MZ first'), size: 8, discordAppId: null });
    writeFileSync(exe, 'MZ second build');
    assert.equal((await (await get('/api/acars-version')).json()).sha256, sha('MZ second build'), 'not a stale cached hash');
    assert.equal(await (await get('/download/aviyo-acars-setup.exe')).text(), 'MZ second build', 'the download is the hashed file');
  } finally { rmSync(exe, { force: true }); rmSync(txt, { force: true }); }
});

test('public API: no login, only active rows, no pilot data', async () => {
  const routes = await (await get('/api/routes')).json();
  assert.deepEqual(routes.map((r) => r.flight), ['QFA1'], 'hidden routes are left out');
  assert.equal(routes[0].dep_name, 'Sydney');
  assert.deepEqual((await (await get('/api/airports')).json()).map((a) => a.icao), ['YMML', 'YSSY', 'YBAS']);
  assert.deepEqual((await (await get('/api/fleet')).json()).map((a) => a.reg), ['VH-VXA']);
  assert.deepEqual((await (await get('/api/events')).json()).map((e) => e.name), ['Fly-in']);
  assert.deepEqual((await (await get('/api/tours')).json()).map((t) => t.legs), ['YSSY-YMML']);
  assert.ok(Array.isArray(await (await get('/api/live')).json()));
  assert.ok('version' in await (await get('/api/acars-version')).json(), 'the ACARS app can check for updates without logging in');
  const none = await (await get('/api/acars-version')).json();
  if (none.version === null) assert.equal(none.sha256, null, 'no installer published: nothing to download');
  const oldLink = await get('/download/aviyo-acars.zip'); // the update banner in apps before 1.1.0
  assert.equal(oldLink.headers.get('location'), '/download/aviyo-acars-setup.exe', 'old zip link goes to the installer, no login');
  assert.notEqual((await get('/download/aviyo-acars-setup.exe')).headers.get('location'), '/login', 'the installer downloads without logging in');
  const missing = await get('/api/nope');
  assert.equal(missing.status, 404);
  assert.ok((await missing.json()).error, 'API errors are JSON, not a web page');
});

test('ACARS API: key login, bookings, positions, filing a flight once', async () => {
  const bad = await api('/api/acars/bookings', 'f'.repeat(64));
  assert.equal(bad.status, 401);
  assert.match((await bad.json()).error, /API key/);

  const { pilot: me, bookings } = await (await api('/api/acars/bookings', key)).json();
  assert.equal(me.name, 'Pilot');
  assert.deepEqual(bookings.map((b) => b.flight), ['QFA1']);

  assert.equal((await api('/api/acars/position', key, { callsign: 'QFA1', lat: 'x', lon: 151, alt: 0, gs: 0, hdg: 0 })).status, 400);
  assert.equal((await api('/api/acars/position', key, { callsign: 'QFA1', lat: -33.9, lon: 151.2, alt: 35000, gs: 450, hdg: 200, dep: 'YSSY', arr: 'YMML' })).status, 200);
  const live = (await (await get('/api/live')).json()).find((f) => f.callsign === 'QFA1' && f.src === 'ACARS');
  assert.ok(live, 'shows on the live map');
  assert.equal(live.acars, true, 'marked as flying with ACARS, for the map\'s ACARS layer');

  const report = { booking_id: bookings[0].id, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738', flight_time_min: 85, fuel_kg: 4200, landing_rate: -140 };
  assert.equal((await api('/api/acars/pirep', key, { ...report, dep: 'SYD' })).status, 400, 'bad airport code');
  assert.equal((await api('/api/acars/pirep', key, { ...report, landing_lat: -37.7 })).status, 400, 'touchdown needs both lat and lon');
  assert.equal((await api('/api/acars/pirep', key, { ...report, landing_lat: 'x', landing_lon: 144.8 })).status, 400);
  report.landing_lat = -37.67; report.landing_lon = 144.84;
  const filed = await api('/api/acars/pirep', key, report);
  assert.equal(filed.status, 201);
  assert.equal((await filed.json()).status, 'pending');
  assert.equal((await api('/api/acars/pirep', key, report)).status, 409, 'a booking cannot be flown twice');
  const mine = (await (await get('/account/export', pilot)).json()).pireps;
  assert.deepEqual([mine[0].landing_lat, mine[0].landing_lon], [-37.67, 144.84], 'touchdown position stored for staff review');
  assert.match(await page('/admin', admin), /QFA1/, 'the review queue still loads with a touchdown position'); // the distance needs aviationweather.gov, so it isn't asserted
  assert.ok(!(await (await get('/api/live')).json()).some((f) => f.src === 'ACARS'), 'off the map after filing'); // VATSIM may have a real QFA1 online
});

test('ACARS API: a double-clicked File PIREP counts once', async () => {
  await jpost('/api/jumpseat', { icao: 'YSSY' }, pilot); // filing QFA1 left the pilot at YMML
  await form('/book', { route_id: 1 }, pilot);
  const { bookings } = await (await api('/api/acars/bookings', key)).json();
  const body = { booking_id: bookings[0].id, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 85 };
  const both = await Promise.all([api('/api/acars/pirep', key, body), api('/api/acars/pirep', key, body)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await api('/api/acars/pirep', key, body)).status, 409, 'a retry after a lost reply is told it already went through');
});

test('ACARS API: a jumpseat during the flight does not stop it being filed', async () => {
  await jpost('/api/jumpseat', { icao: 'YSSY' }, pilot);
  await form('/book', { route_id: 1 }, pilot);
  const { bookings } = await (await api('/api/acars/bookings', key)).json();
  assert.equal((await jpost('/api/jumpseat', { icao: 'YMML' }, pilot)).status, 200); // e.g. on the website's globe, while ACARS is flying
  const events = [{ t: Date.UTC(2026, 0, 1, 10, 5), alt: 2400, gs: 160, text: 'Gear up' }, { t: 'soon', text: 'dropped: no time' }, { t: 1, text: '<b>x</b>' }, { t: 2, text: 'Autopilot \u202eno\u202c off' }, { t: 3, text: '\u200b\u0007' }];
  const filed = await api('/api/acars/pirep', key, { booking_id: bookings[0].id, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 85, events, landing_rate: -320 });
  assert.equal(filed.status, 201);
  const reply = await filed.clone().json();
  assert.deepEqual([reply.score, reply.score_notes], [90, [{ text: 'Firm landing (320 fpm)', points: 10 }]], 'the app gets the flight score to show');
  // The ACARS flight log is kept with the PIREP and shown on its page (escaped); bad entries are dropped, not the flight.
  const shown = await page(`/pirep?id=${(await filed.json()).id}`, pilot);
  assert.match(shown, /Flight log \(3\)/, 'an entry that is only control characters is dropped');
  assert.match(shown, /<td>Autopilot no off<\/td>/, 'bidi overrides are stripped, so staff read what was sent');
  assert.match(shown, /<b>90\/100<\/b> \(Excellent\)<ul class="score-notes"><li>Firm landing \(320 fpm\)/);
  assert.match(shown, /10:05:00<\/td><td>Gear up<\/td><td>2400 ft<\/td><td>160 kt/);
  assert.match(shown, /&#60;b&#62;x&#60;\/b&#62;/);
  assert.equal((await api('/api/acars/pirep', key, { flight: 'QFA9', dep: 'YSSY', arr: 'YMML', flight_time_min: 60, events: 'nope' })).status, 201, 'a broken log never stops filing');
});

test('ACARS API: a route staff change during the flight still files, once, and goes to review', async () => {
  await jpost('/api/jumpseat', { icao: 'YSSY' }, pilot);
  await form('/book', { route_id: 1 }, pilot);
  const { bookings } = await (await api('/api/acars/bookings', key)).json();
  const rename = (flight) => dbFor(dbName).prepare('UPDATE routes SET flight = ? WHERE id = 1').run(flight);
  await rename('QFA11');
  const report = { booking_id: bookings[0].id, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 85 };
  const claim = await form('/claim', { ...report, proof: 'https://imgur.com/a' }, pilot);
  assert.equal(claim.status, 400, 'a mistyped claim is still refused, so the pilot can fix it');
  const filed = await api('/api/acars/pirep', key, report);
  assert.equal(filed.status, 201);
  const { id, status } = await filed.json();
  assert.equal(status, 'pending');
  assert.match((await dbFor(dbName).prepare('SELECT review_reasons FROM pireps WHERE id = ?').get(id)).review_reasons, /Doesn't match booking QFA11 YSSY–YMML/);
  assert.equal((await api('/api/acars/pirep', key, report)).status, 409, 'a retry is not filed twice');
  await rename('QFA1');
});

test('system checks: a gear-up landing while the log had the gear down is flagged for the code, not held against the flight', async () => {
  const events = [{ t: 1, text: 'Nav lights on' }, { t: 2, text: 'Gear down' }, { t: 3, text: 'Touchdown at -120 fpm' }];
  const report = { flight: 'QFA9', dep: 'YMML', arr: 'YSSY', flight_time_min: 60, landing_rate: -120, gear_up: true, events, sim: 'MSFS 2020', aircraft_title: 'PMDG 737-800 Qantas' };
  const filed = await (await api('/api/acars/pirep', key, report)).json();
  await api('/api/acars/pirep', key, report);
  const checks = await page('/admin/checks', admin);
  assert.match(checks, /Gear-up landing reported, but the flight log had the gear down at touchdown<\/td><td>MSFS 2020<\/td><td>PMDG 737-800 Qantas<\/td><td>2<\/td>/, 'one row per issue, simulator and aircraft, counted');
  assert.match(checks, new RegExp(`PIREP #${filed.id + 1}`), 'the latest flight as an example');
  assert.match(await page('/admin', admin), /issues? found in filed flights/);
  assert.equal((await get('/admin/checks', pilot)).status, 403, 'full admins only');
  const id = (await dbFor(dbName).prepare("SELECT id FROM system_checks WHERE kind = 'gear-up-but-down'").get()).id;
  assert.equal((await form('/admin/checks/dismiss', { id }, admin)).status, 303);
  assert.doesNotMatch(await page('/admin/checks', admin), /Gear-up landing reported/, 'dismissed once the code is fixed');
  await jpost('/api/jumpseat', { icao: 'YMML' }, pilot); // back where the next test expects the pilot
});

test('jumpseats: to our bases only, unless the CEO or DCEO allow any airport', async () => {
  const refused = await jpost('/api/jumpseat', { icao: 'YBAS' }, pilot);
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /bases only: YSSY, YMML/);
  const flags = async () => Object.fromEntries((await (await api('/api/acars/book/map', key)).json()).airports.map((a) => [a.icao, a.jumpseat]));
  assert.deepEqual([(await flags()).YBAS, (await flags()).YMML], [false, true], 'the globe and the app only offer the bases');
  assert.match(await page('/admin/settings', admin), /Our bases only/);
  await form('/admin/settings', { inactivity_days: 30, jumpseat: 'anywhere' }, admin); // no CEO yet: the full admin stands in
  assert.equal((await flags()).YBAS, true);
  assert.equal((await jpost('/api/jumpseat', { icao: 'YBAS' }, pilot)).status, 200);
  assert.equal((await form('/admin/settings', { inactivity_days: 30, jumpseat: 'anywhere' }, pilot)).status, 403, 'only the CEO and DCEO');
  await form('/admin/settings', { inactivity_days: 30, jumpseat: 'bases' }, admin);
  assert.equal((await jpost('/api/jumpseat', { icao: 'YMML' }, pilot)).status, 200, 'back to a base from an outstation');
  // Each jumpseat writes a PIREP, so there's a daily cap.
  const done = (await dbFor(dbName).prepare("SELECT COUNT(*) n FROM pireps p JOIN users u ON u.id = p.user_id WHERE u.email = 'p@x.io' AND p.source = 'jumpseat'").get()).n;
  let at = 'YMML'; // where the line above left the pilot
  for (let i = done; i < 20; i++) {
    at = at === 'YMML' ? 'YSSY' : 'YMML';
    assert.equal((await jpost('/api/jumpseat', { icao: at }, pilot)).status, 200, `jumpseat ${i + 1}`);
  }
  const capped = await jpost('/api/jumpseat', { icao: 'YSSY' }, pilot);
  assert.equal(capped.status, 400);
  assert.match((await capped.json()).error, /20 jumpseats in the last 24 hours/);
  await dbFor(dbName).prepare("UPDATE pireps SET created = created - 86400000 WHERE source = 'jumpseat'").run(); // a day later
  if (at === 'YMML') assert.equal((await jpost('/api/jumpseat', { icao: 'YSSY' }, pilot)).status, 200);
  assert.equal((await jpost('/api/jumpseat', { icao: 'YMML' }, pilot)).status, 200, 'allowed again');
  // Sent all at once, the cap still holds: each request waits for the one before it.
  await dbFor(dbName).prepare("UPDATE pireps SET created = created - 86400000 WHERE source = 'jumpseat'").run();
  await Promise.all(Array.from({ length: 30 }, (_, i) => jpost('/api/jumpseat', { icao: i % 2 ? 'YMML' : 'YSSY' }, pilot)));
  const recent = (await dbFor(dbName).prepare("SELECT COUNT(*) n FROM pireps WHERE source = 'jumpseat' AND created > ?").get(Date.now() - 3600000)).n;
  assert.ok(recent <= 20, `${recent} jumpseats got through at once`);
  await dbFor(dbName).prepare("UPDATE pireps SET created = created - 86400000 WHERE source = 'jumpseat'").run();
  await jpost('/api/jumpseat', { icao: 'YMML' }, pilot);
  assert.match(await page('/routes', pilot), /You're at <b>YMML/, 'later tests start at YMML');
});

test('ACARS app login: code shown in the app, typed on the website, key handed over once', async () => {
  const { token, code } = await (await jpost('/api/connect/start', {})).json();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const poll = async () => (await jpost('/api/connect/poll', { token })).json();
  assert.equal((await poll()).status, 'waiting');

  // not logged in: log in first, and the dashboard (where every login ends) sends them back to the connect page
  const out = await get('/acars/connect');
  assert.equal(out.headers.get('location'), '/login');
  assert.match(out.headers.get('set-cookie'), /next=acars/);
  assert.equal((await get('/dashboard', `${pilot}; next=acars`)).headers.get('location'), '/acars/connect');

  assert.match(await (await form('/acars/connect', { code: 'AAAA-AAAA' }, pilot)).text(), /That code didn/);
  assert.match(await (await form('/acars/connect', { code: code.toLowerCase().replace('-', ' ') }, pilot)).text(), /Connected/, 'typing is forgiving');
  const done = await poll();
  assert.deepEqual([done.status, done.name], ['connected', 'Pilot']);
  assert.match(done.key, /^[a-f0-9]{64}$/);
  assert.notEqual(done.key, key, 'the app gets a login of its own, never the API key');
  assert.equal((await poll()).status, 'expired', 'the login is handed over only once');
  assert.match(await (await form('/acars/connect', { code }, pilot)).text(), /That code didn/, 'a used code cannot connect another account');

  // the app's login works, shows on the dashboard, and ends when the app signs out
  assert.equal((await api('/api/acars/bookings', done.key)).status, 200);
  assert.match(await page('/dashboard', pilot), /ACARS apps[\s\S]*Logged in /);
  // the data export lists each app login (when made, last used, when it ends), never its login token
  const { acars_logins } = await (await get('/account/export', pilot)).json();
  assert.ok(acars_logins.length >= 1);
  assert.deepEqual(Object.keys(acars_logins[0]).sort(), ['created', 'expires', 'last_used']);
  assert.equal((await api('/api/acars/signout', done.key, {})).status, 200);
  assert.equal((await api('/api/acars/bookings', done.key)).status, 401, 'signed out: the login no longer works');
  assert.equal((await api('/api/acars/bookings', key)).status, 200, 'the API key is untouched');
});

test('ACARS app logins: each signs out alone on the dashboard, and ends after 30 days unused', async () => {
  const connect = async () => {
    const { token, code } = await (await jpost('/api/connect/start', {})).json();
    await form('/acars/connect', { code }, pilot);
    return (await (await jpost('/api/connect/poll', { token })).json()).key;
  };
  const a = await connect(), b = await connect();
  await api('/api/acars/bookings', b); // b is now the most recently used, so listed first
  const ids = [...(await page('/dashboard', pilot)).matchAll(/action="\/acars\/signout"[\s\S]*?name="id" value="([a-f0-9]{64})"/g)].map((m) => m[1]);
  assert.equal(ids.length, 2, 'one row per app');
  await form('/acars/signout', { id: ids[0] }, pilot);
  assert.equal((await api('/api/acars/bookings', b)).status, 401, 'signed out on the dashboard');
  assert.equal((await api('/api/acars/bookings', a)).status, 200, 'the other app stays logged in');

  await dbFor(dbName).prepare('UPDATE app_logins SET expires = ?').run(Date.now() - 1); // the server's own database: as if 30 days passed without use
  assert.equal((await api('/api/acars/bookings', a)).status, 401, 'expired');
});

test('ACARS app login: one IP cannot fill up the waiting codes', async () => {
  const start = () => fetch(`http://127.0.0.1:3998/api/connect/start`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' }, body: '{}' });
  for (let i = 0; i < 10; i++) assert.equal((await start()).status, 200);
  assert.equal((await start()).status, 429);
});

test('booking: route search and "fly next" from where the pilot last landed', async () => {
  await form('/admin/routes', { flight: 'QFA2', dep: 'YMML', arr: 'YSSY', aircraft: 'A332' }, admin);
  assert.match(await page('/dashboard', pilot), /Fly next from YMML[\s\S]*QFA2/, 'the pilot last landed at YMML');
  const flights = async (q) => [...(await page(`/routes?q=${encodeURIComponent(q)}`)).matchAll(/<tr><td>(QFA\d)/g)].map((m) => m[1]);
  assert.deepEqual(await flights('ymml a332'), ['QFA2'], 'every word must match');
  assert.deepEqual(await flights('qfa3'), [], 'hidden routes stay hidden');
  assert.match(await page('/routes?q=zzzz'), /No routes match "zzzz"/);
});

test('autoland: staff review it, and the pilot answers why before booking again', async () => {
  const filed = await (await api('/api/acars/pirep', key, { flight: 'QFA9', dep: 'YSSY', arr: 'YMML', flight_time_min: 60, autoland: true })).json();
  assert.equal(filed.status, 'pending', 'an autoland always goes to staff');
  const blocked = await api('/api/acars/book', key, { route_id: 1 });
  assert.equal(blocked.status, 400);
  assert.match((await blocked.json()).error, /QFA9 landed with the autopilot on/, 'no booking, in the app or on the website, until the pilot answers');
  assert.match(await page('/dashboard', pilot), /A question about QFA9/);
  assert.match(await page('/admin', admin), /Waiting for the pilot to explain the autoland/);
  assert.equal((await form('/pirep/autoland', { id: filed.id, answer: 'low' }, pilot)).status, 400, 'a real explanation');
  assert.equal((await form('/pirep/autoland', { id: filed.id, answer: 'CAT III approach in fog at YMML' }, admin)).status, 400, 'only the pilot answers');
  assert.equal((await form('/pirep/autoland', { id: filed.id, answer: 'CAT III approach in fog at YMML' }, pilot)).status, 303);
  assert.match(await page('/admin', admin), /Pilot's autoland reason:<\/b> CAT III approach in fog at YMML/);
  assert.doesNotMatch((await (await api('/api/acars/book', key, { route_id: 1 })).json()).error ?? '', /autopilot/, 'booking works again');
  assert.doesNotMatch(await page('/dashboard', pilot), /A question about QFA9/);
  assert.equal((await form('/pirep/autoland', { id: filed.id, answer: 'changed my mind, again' }, pilot)).status, 400, 'answered once');
  // Only ACARS sees the autopilot: a manual claim with an "autoland" field doesn't ask anything or block booking.
  await form('/claim', { flight: 'QFA7', dep: 'EGLL', arr: 'LFPG', flight_time_min: 70, proof: 'https://imgur.com/a', autoland: 1 }, pilot);
  assert.equal((await dbFor(dbName).prepare("SELECT autoland FROM pireps WHERE flight = 'QFA7'").get()).autoland, null);
  assert.doesNotMatch(await page('/dashboard', pilot), /A question about/);
});

test('booking globe: book only from where you are, jumpseat to move, same API on the website and in the app', async () => {
  const blocked = await api('/api/acars/book', key, { route_id: 1 }); // the pilot is at YMML, QFA1 leaves YSSY
  assert.equal(blocked.status, 400);
  assert.match((await blocked.json()).error, /Jumpseat to YSSY first/);
  assert.equal((await jpost('/api/jumpseat', { icao: 'EGLL' }, pilot)).status, 400, 'only airports on the timetable');
  const before = (await page('/profile', pilot)).match(/<b>(\d+)<\/b>flights/)[1];
  assert.equal((await api('/api/acars/jumpseat', key, { icao: 'YSSY' })).status, 200);
  const js = await dbFor(dbName).prepare("SELECT * FROM pireps WHERE source = 'jumpseat' ORDER BY id DESC").get();
  assert.deepEqual([js.dep, js.arr, js.flight_time_min, js.points, js.status], ['YMML', 'YSSY', 0, 0, 'accepted'], 'a jumpseat is an accepted PIREP worth nothing');
  assert.equal((await page('/profile', pilot)).match(/<b>(\d+)<\/b>flights/)[1], before, 'and not counted as a flight');
  const booked = await (await api('/api/acars/book', key, { route_id: 1 })).json();
  assert.match(booked.simbrief, /orig=YSSY&dest=YMML/, 'dispatch: SimBrief link pre-filled');
  const map = await (await api('/api/acars/book/map', key)).json();
  assert.equal(map.location, 'YSSY');
  assert.ok(map.bookings.some((b) => b.flight === 'QFA1' && b.simbrief));
  assert.equal((await api('/api/acars/book/cancel', key, { id: booked.id })).status, 200, 'the app can cancel a booking');
  assert.equal((await api('/api/acars/book/cancel', key, { id: booked.id })).status, 404, 'only an open booking');
  assert.ok(!(await (await api('/api/acars/bookings', key)).json()).bookings.some((b) => b.id === booked.id));
  await api('/api/acars/book', key, { route_id: 1 }); // later tests expect QFA1 booked
  assert.match(await page('/routes', pilot), /You're at <b>YSSY/);
  // a claimed flight from somewhere else (e.g. an old one ACARS missed) doesn't move the pilot
  await form('/claim', { flight: 'QFA8', dep: 'EGLL', arr: 'LFPG', flight_time_min: 70, proof: 'https://imgur.com/z' }, pilot);
  assert.match(await page('/routes', pilot), /You're at <b>YSSY/);
});

test('ACARS API: weather for the pilot\'s airport (METAR and TAF keys always present)', async () => {
  const w = await (await api('/api/acars/airport-weather', key)).json();
  assert.equal(w.icao, 'YSSY', 'the airport the pilot jumpseated to');
  assert.ok('metar' in w && 'taf' in w, 'both keys are always sent, null when there is no report');
  assert.equal((await api('/api/acars/airport-weather', 'f'.repeat(64))).status, 401);
});

test('review rules: accept what matches no rule; review hard landings, airspaces and new liveries', async () => {
  const keys = ['random', 'landing', 'aircraft', 'livery', 'route', 'airspace', 'event', 'points',
    'landing_g', 'bounces', 'sim_rate', 'paused', 'slew', 'refuel', 'crash', 'gear_up', 'diverted', 'long_flight', 'fuel_plan'];
  const limits = { landing: 600, points: 50, landing_g: 2, bounces: 1, paused: 300, diverted: 10, long_flight: 30, fuel_plan: 15 };
  const rules = (on, extra = {}) => form('/admin/review', { ...Object.fromEntries(keys.map((k) => [`${k}_percent`, 100])),
    ...Object.fromEntries(Object.entries(limits).map(([k, v]) => [`${k}_threshold`, v])), ...Object.fromEntries(on.map((k) => [`${k}_enabled`, 1])), ...extra }, admin);
  assert.equal((await form('/admin/review', { random_percent: 150 }, admin)).status, 400, 'percent is 0 to 100');
  assert.equal((await rules(['landing', 'airspace', 'livery'])).status, 303);
  assert.match(await page('/admin/review', admin), /Hard landing[\s\S]*name="landing_threshold" value="600"/);
  const file = async (extra) => (await api('/api/acars/pirep', key,
    { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738', flight_time_min: 85, landing_rate: -140, ...extra })).json();

  assert.equal((await file()).status, 'accepted', 'matches no rule: accepted straight away');
  assert.equal((await file({ landing_rate: -720 })).status, 'pending');

  await form('/admin/airspaces', { name: 'R405', lat: -35, lon: 148, radius_nm: 30 }, admin);
  await api('/api/acars/position', key, { callsign: 'QFA1', lat: -35.1, lon: 148.1, alt: 30000, gs: 450, hdg: 220, dep: 'YSSY', arr: 'YMML' });
  assert.equal((await file()).status, 'pending', 'flew through R405');
  assert.equal((await file()).status, 'accepted', 'the path is cleared once filed');

  // A new attempt on the same booked flight must not inherit the abandoned attempt's airspace path.
  await api('/api/acars/position', key, { callsign: 'QFA1', lat: -35.1, lon: 148.1, alt: 30000, gs: 450, hdg: 220, dep: 'YSSY', arr: 'YMML' });
  assert.equal((await api('/api/acars/flight/start', key, {})).status, 200, 'starting a new attempt clears the previous path');
  await api('/api/acars/position', key, { callsign: 'QFA1', lat: -33.9, lon: 151.2, alt: 30000, gs: 450, hdg: 220, dep: 'YSSY', arr: 'YMML' });
  assert.equal((await file()).status, 'accepted', 'the abandoned attempt through R405 does not contaminate this flight');

  const first = await file({ aircraft_title: 'PMDG 737-800 Qantas VH-VXA' });
  assert.equal(first.status, 'pending', 'first flight with this livery');
  await form('/admin/pirep', { id: first.id, status: 'accepted' }, admin);
  assert.equal((await file({ aircraft_title: 'PMDG 737-800 Qantas VH-VXA' })).status, 'accepted', 'flown and accepted before');

  const queue = await page('/admin', admin);
  assert.match(queue, /Why: Landing -720 fpm/);
  assert.match(queue, /Why: Entered R405/);
  assert.match(await page('/dashboard', pilot), /\d+ points from accepted flights/);

  // ACARS telemetry: stored, shown, checked; a rule set to Reject rejects straight away and can be appealed
  await rules(['crash'], { crash_action: 'reject' });
  assert.match(await page('/admin/review', admin), /name="crash_action"[^]*?value="reject" selected/);
  const telemetry = { landing_g: 1.45, landing_pitch: 3.2, landing_roll: -1.1, touchdowns: 2, sim_rate_max: 4, paused_s: 360,
    slew: false, refuelled: false, gear_up: null, fuel_out_kg: 5000, fuel_in_kg: 1800 };
  assert.equal((await file(telemetry)).status, 'accepted', 'only the crash rule is on');
  const crashed = await file({ ...telemetry, crashed: true });
  assert.equal(crashed.status, 'rejected');
  const row = (await (await get('/account/export', pilot)).json()).pireps.find((p) => p.id === crashed.id);
  assert.deepEqual([row.reject_reason, row.reviewed_by, row.landing_g, row.touchdowns, row.crashed, row.slew, row.gear_up, row.fuel_in_kg],
    ['Crashed', null, 1.45, 2, 1, 0, null, 1800]);
  assert.match(await page('/dashboard', pilot), /1\.45 G · 2 touchdowns · paused 6 min · sim rate 4× · crashed/);
  assert.equal((await form('/admin/overturn', { id: crashed.id, note: 'Sim glitch.' }, admin)).status, 303, 'auto-rejected flights can be appealed');
  await rules(keys); // back to everything reviewed, as before
});

test('rejecting a flight needs a reason, which the pilot sees; pilot IDs', async () => {
  const { id, status } = await (await api('/api/acars/pirep', key, { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 60 })).json();
  assert.equal(status, 'pending');
  assert.equal((await form('/admin/pirep', { id, status: 'rejected' }, admin)).status, 400, 'no reason');
  assert.equal((await form('/admin/pirep', { id, status: 'rejected', reason: 'Wrong aircraft <b>' }, admin)).status, 303);
  assert.equal((await form('/admin/pirep', { id, status: 'accepted' }, admin)).status, 400);
  const dash = await page('/dashboard', pilot);
  assert.match(dash, /rejected<\/span><br><small>Wrong aircraft &#60;b&#62;/, 'shown to the pilot, escaped');
  assert.match(dash, /Pilot ID <b>QFA0002<\/b>/);
  assert.match(await page('/admin/users?q=qfa0002', admin), /<td>QFA0002<\/td><td>Pilot<\/td>/, 'staff find a pilot by ID');
  assert.ok(dash.includes(`href="https://vqfa.co.uk/tickets" target="_blank" rel="noopener">Appeal (ticket, PIREP #${id})`), 'appeal by support ticket');

  // the appeal: whoever rejected it can't overturn it, another staff member can
  const note = { id, note: 'Checked your VATSIM log: fine.' };
  const reviewer = await register('Reviewer', 'r@x.io');
  await form('/admin/user', { id: 3, name: 'Reviewer' }, admin);
  await form('/admin/staff/position', { title: 'Flight Ops Officer', department_id: 2, level: 4, holder: 'QFA0003' }, admin); // reviewing = Flight Operations
  await setup2fa(reviewer); // staff need 2FA
  // a flight the (non-owner) reviewer rejected: they can't accept its appeal, someone else can (here the owner)
  const second = (await (await api('/api/acars/pirep', key, { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 60 })).json()).id;
  assert.equal((await form('/admin/pirep', { id: second, status: 'rejected', reason: 'Wrong aircraft' }, reviewer)).status, 303);
  assert.equal((await form('/admin/overturn', { id: second, note: 'My own call' }, reviewer)).status, 400);
  assert.equal((await form('/admin/overturn', { id: second, note: 'Fine after all' }, admin)).status, 303, 'the owner may');
  assert.equal((await form('/admin/overturn', note, reviewer)).status, 303);
  assert.match(await page('/dashboard', pilot), /st-accepted/);
  assert.equal((await form('/admin/overturn', note, reviewer)).status, 400, 'only rejected flights');
  assert.equal((await form('/admin/announce-acars', {}, reviewer)).status, 403, 'only full admins announce releases');
  assert.match(await page('/admin', admin), /ACARS release[\s\S]*Set DISCORD_MEMBERS_WEBHOOK/);
  assert.equal((await form('/admin/announce-acars', {}, admin)).status, 400, 'no webhook set');
});

test('ACARS API: the key stops working for unconfirmed emails and suspended pilots', async () => {
  const other = await register('Other', 'o@x.io');
  const otherKey = await apiKey(other);
  assert.equal((await api('/api/acars/bookings', otherKey)).status, 200);
  await form('/profile', { name: 'Other', email: 'o2@x.io', current_password: 'password1' }, other); // new email, not confirmed yet
  assert.equal((await api('/api/acars/bookings', otherKey)).status, 401);

  await form('/admin/user', { id: 2, name: 'Pilot', suspended: 1 }, admin);
  assert.equal((await api('/api/acars/bookings', key)).status, 401);
});
