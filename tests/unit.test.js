// Logic tests: server code tested directly, without starting the server. Uses its own temp database.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createTestDb, dropTestDb } from './helpers.js';
import { codeAt } from '../core/totp.js';

const dir = mkdtempSync(join(tmpdir(), 'vqfa-unit-'));
const dbName = `vqfa_unit_${randomBytes(4).toString('hex')}`;
process.env.DB_NAME = dbName; // must be set before any core/ file that opens the database is imported
await createTestDb(dbName); // top-level await: the database exists before core/db.js connects
process.env.BASE_URL = '';
process.env.DISCORD_BOT_TOKEN = 'test-bot';
process.env.DISCORD_GUILD_ID = 'guild'; process.env.DISCORD_PILOT_ROLE_ID = 'pilot-role'; // the arrival briefing only runs with a bot token; nothing here reaches Discord (fetch is stubbed)
after(async () => {
  await (await import('../core/db.js')).pool.end();
  await dropTestDb(dbName);
  rmSync(dir, { recursive: true, force: true });
});

test('2FA codes match the RFC 6238 test vector', () => {
  assert.equal(codeAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082');
});

test('captcha: empty token is rejected without a network call', async () => {
  const { verifyTurnstile } = await import('../core/external.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail('fetch called');
  try { assert.equal(await verifyTurnstile(''), false); } finally { globalThis.fetch = realFetch; }
});

test('Discord/Google: an unconfirmed account with the same email is wiped before Google links it', async () => {
  const { accountForProfile } = await import('../web/pages/public/auth.js');
  const { q } = await import('../core/db.js');
  // someone registered the victim's email first, with their own password, Discord link, 2FA and ACARS key
  await q(`INSERT INTO users (id, email, name, pass, apikey, created, discord_id, totp_secret)
     VALUES (500, 'victim@gmail.com', 'Squatter', 'salt:hash', 'oldkey', 1, 'attacker-discord', 'SECRET')`).run();
  await q(`INSERT INTO passkeys (id, user_id, public_key, alg, name, created) SELECT 'old-passkey', id, 'x', -7, 'Old', 1 FROM users WHERE email = 'victim@gmail.com'`).run();
  const account = await accountForProfile('google_id', { id: 'g-1', email: 'victim@gmail.com' });
  assert.equal(account.google_id, 'g-1');
  assert.ok(account.email_verified, 'Google confirmed the email');
  assert.deepEqual([account.pass, account.discord_id], ['none', null], 'every way the squatter had in is gone');
  assert.equal(account.totp_secret, 'SECRET', 'an email alone never turns 2FA off');
  assert.notEqual(account.apikey, 'oldkey');
  assert.equal((await q("SELECT COUNT(*) n FROM passkeys WHERE user_id = ?").get(account.id)).n, 0, 'their passkey too');
  assert.equal((await accountForProfile('google_id', { id: 'g-1', email: null })).id, account.id, 'next time: found by Google id');
  assert.equal(await accountForProfile('discord_id', { id: 'd-unknown', email: null }), null, 'unknown Discord account: new pilot');
  assert.equal(await accountForProfile('google_id', { id: 'g-2', email: 'victim@gmáil.com' }), null, 'not a plain email address');
  // staff waiting to confirm a new address keep their passkey, their second factor
  await q("INSERT INTO users (email, name, pass, apikey, created, perms) VALUES ('moving@x.io', 'Staff', 'salt:hash', 'key-m', 1, 'users')").run();
  await q("INSERT INTO passkeys (id, user_id, public_key, alg, name, created) SELECT 'staff-passkey', id, 'x', -7, 'Phone', 1 FROM users WHERE email = 'moving@x.io'").run();
  const moving = await accountForProfile('google_id', { id: 'g-3', email: 'moving@x.io' });
  assert.equal((await q('SELECT COUNT(*) n FROM passkeys WHERE user_id = ?').get(moving.id)).n, 1);
});

test('external: one shared fetch, last good value when down, small OFP', async () => {
  const { simbriefOfp } = await import('../core/external.js');
  const realFetch = globalThis.fetch, realNow = Date.now;
  let calls = 0, down = false;
  globalThis.fetch = async () => {
    calls++;
    if (down) throw new Error('down');
    return Response.json({ fetch: { status: 'Success' }, general: { icao_airline: 'QFA', flight_number: '1', route: 'DCT', notes: 'x'.repeat(1e5) }, origin: { icao_code: 'YSSY' }, navlog: [1, 2] });
  };
  try {
    const [a, b] = await Promise.all([simbriefOfp('unit-ofp'), simbriefOfp('unit-ofp')]);
    assert.equal(calls, 1, 'concurrent callers share one fetch');
    assert.equal(a, b);
    assert.deepEqual(a.general, { icao_airline: 'QFA', flight_number: '1', route: 'DCT' });
    assert.ok(!('navlog' in a), 'only the fields the dashboard shows');
    Date.now = () => realNow() + 2 * 60e3; // past the 1 min TTL
    down = true;
    assert.deepEqual(await simbriefOfp('unit-ofp'), a, 'SimBrief down: last good value');
    assert.equal(calls, 2);
    Date.now = () => realNow() + 2 * 60 * 60e3; // past the 1 h max age
    assert.equal(await simbriefOfp('unit-ofp'), null, 'too old to fall back on');
  } finally { globalThis.fetch = realFetch; Date.now = realNow; }
});

test('login throttle rows are deleted once their 15 minutes end, even with no later try', async () => {
  const { reserveTry, expireLoginFailures } = await import('../core/auth.js');
  const { q } = await import('../core/db.js');
  await reserveTry('ip:203.0.113.9');
  assert.equal(await expireLoginFailures(), 0, 'still inside its window');
  assert.equal(await expireLoginFailures(Date.now() + 16 * 60e3), 1, 'gone after it');
  assert.equal((await q("SELECT COUNT(*) n FROM login_failures WHERE email = 'ip:203.0.113.9'").get()).n, 0);
  assert.equal(await reserveTry('ip:203.0.113.9', 1), true, 'a new window starts again from 1');
});

test('login throttle: tries sent at the same moment are counted one at a time', async () => {
  const { reserveTry } = await import('../core/auth.js');
  const allowed = await Promise.all(Array.from({ length: 40 }, () => reserveTry('burst@example.test', 10)));
  assert.equal(allowed.filter(Boolean).length, 10, 'only the first 10 tries may go on');
});

test('error log: users get a code, the details are saved', async () => {
  const { logError, errorMessage } = await import('../core/errors.js');
  const { q } = await import('../core/db.js');
  const code = await logError(new Error('boom'), 'POST /test', 7);
  assert.match(code, /^[0-9A-F]{6}$/);
  assert.match(errorMessage(code), new RegExp(`error code ${code}.*send this code to staff`));
  assert.deepEqual({ ...await q('SELECT where_, user_id, message FROM errors WHERE code = ?').get(code) }, { where_: 'POST /test', user_id: 7, message: 'boom' });
});

test('distance between airports in nautical miles (staff see how far from the arrival a flight landed)', async () => {
  const { nmBetween } = await import('../core/lib.js');
  assert.equal(nmBetween(-33.946, 151.177, -33.946, 151.177), 0);
  const sydneyMelbourne = nmBetween(-33.946, 151.177, -37.673, 144.843);
  assert.ok(sydneyMelbourne > 370 && sydneyMelbourne < 395, String(sydneyMelbourne));
});

test('airport positions: looked up once, names out of all capitals', async () => {
  const { airportCoords } = await import('../core/external.js');
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify([{ icaoId: 'KPHX', name: 'PHOENIX/PHOENIX SKY HARBOR INTL ', lat: 33.43, lon: -112.01 }])); };
  try {
    assert.deepEqual((await airportCoords(['KPHX'])).get('KPHX'), { icao: 'KPHX', name: 'Phoenix/Phoenix Sky Harbor Intl', lat: 33.43, lon: -112.01 });
    await airportCoords(['KPHX']);
    assert.equal(calls, 1, 'kept in the places table, not asked again');
  } finally { globalThis.fetch = realFetch; }
});

test('arrival briefing: one Discord DM within 30 minutes of landing, with landing METAR and TAF and alternate METAR', async () => {
  const { q } = await import('../core/db.js');
  const { arrivalBriefing } = await import('../api/acars.js');
  await q(`INSERT INTO users (email, name, pass, apikey, created, discord_id, simbrief) VALUES ('brief@x.io', 'B', 'none', 'brief-key', 1, '42', 'bpilot')`).run();
  const user = await q("SELECT * FROM users WHERE email = 'brief@x.io'").get();
  await q("INSERT INTO positions (user_id, callsign, arr, updated) VALUES (?, 'QFA1', 'YMML', ?)").run(user.id, Date.now());
  await q("REPLACE INTO places (icao, name, lat, lon) VALUES ('YMML', 'Melbourne', -37.67, 144.84)").run();

  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const reply = (body) => new Response(JSON.stringify(body));
    if (url.includes('simbrief')) return reply({ fetch: { status: 'Success' }, destination: { icao_code: 'YMML' }, alternate: { icao_code: 'YMAV' } });
    if (url.includes('/metar?')) return reply([{ icaoId: 'YMML', rawOb: 'METAR YMML 181100Z 24007KT 9999' }]);
    if (url.includes('/taf?')) return reply([{ icaoId: 'YMML', rawTAF: 'TAF YMML 181100Z 1812/1918 24010KT 9999 FEW030' }]);
    if (url.endsWith('/users/@me/channels')) return reply({ id: '9' });
    if (url.endsWith('/channels/9/messages')) { sent.push(JSON.parse(opts.body).embeds[0]); return reply({}); }
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    const flight = { callsign: 'QFA1', dep: 'YSSY', arr: 'YMML', gs: 450 };
    await arrivalBriefing(user, { ...flight, lat: -33.9, lon: 151.2 }); // Sydney: ~380 nm, ~50 min out
    assert.equal(sent.length, 0, 'too early');
    await arrivalBriefing(user, { ...flight, lat: -36.0, lon: 146.5 }); // ~120 nm, ~16 min out
    await arrivalBriefing(user, { ...flight, lat: -36.5, lon: 145.5 });
    assert.equal(sent.length, 1, 'sent once per flight');
    assert.equal(sent[0].title, '🛬 ARRIVAL WEATHER BRIEFING');
    assert.ok(sent[0].description.startsWith('**QFA1**  ·  YSSY → **YMML**\n'), 'callsign, departure and arrival');
    assert.deepEqual(sent[0].fields.map((f) => f.name), ['ESTIMATED ARRIVAL', 'LANDING AIRPORT', 'LANDING AIRPORT · METAR · YMML',
      'LANDING AIRPORT · TAF · YMML', 'ALTERNATE AIRPORT · METAR · YMAV']); // alternate from the SimBrief plan for this flight
    const [eta, airport, metar, taf, alternate] = sent[0].fields.map((f) => f.value);
    assert.match(eta, /^\*\*1[5-9] min\*\* remaining\nETA \*\*\d\d:\d\dZ\*\*$/);
    assert.equal(airport, '**YMML**');
    assert.equal(metar, 'METAR YMML 181100Z 24007KT 9999');
    assert.equal(taf, 'TAF YMML 181100Z 1812/1918 24010KT 9999 FEW030');
    assert.equal(alternate, '_Alternate METAR currently unavailable_');
  } finally { globalThis.fetch = realFetch; }
});

// A cut-down IVAO whazzup v2 feed (https://api.ivao.aero/v2/tracker/whazzup), in the shape of IVAO's published OpenAPI types.
const whazzup = {
  clients: {
    pilots: [{ userId: 512345, callsign: 'QFA2', lastTrack: { latitude: -36.5, longitude: 145.5, altitude: 9000, groundSpeed: 300, heading: 200 } }],
    atcs: [
      { callsign: 'YMML_APP', atcSession: { position: 'APP', frequency: 132 }, atis: null },
      { callsign: 'YMML_TWR', atcSession: { position: 'TWR', frequency: 120.5 },
        atis: { lines: ['YMML_TWR', 'ts.ivao.aero/YMML_TWR', 'MELBOURNE TOWER', 'INFORMATION C RECORDED AT 1100Z', 'RWY 34 IN USE ```'], revision: 'C', timestamp: '2026-12-04T11:00:00Z' } },
      { callsign: 'YMML_GND', atcSession: { position: 'GND', frequency: 121.7 } },
      { callsign: 'YMML_OBS', atcSession: { position: 'OBS', frequency: 199.998 } },
      { callsign: 'YMMLX_TWR', atcSession: { position: 'TWR', frequency: 118.1 } }, // another airport whose code starts the same
      { callsign: 'YSSY_TWR', atcSession: { position: 'TWR', frequency: 120.5 }, atis: { lines: ['YSSY ATIS'], revision: 'A' } },
    ],
  },
};

test('IVAO ATC at an airport: controllers in order with frequencies, ATIS without its station lines', async () => {
  const { airportAtc } = await import('../core/external.js');
  assert.deepEqual(airportAtc(whazzup, 'ymml'), {
    atc: [
      { callsign: 'YMML_GND', position: 'GND', frequency: '121.700' },
      { callsign: 'YMML_TWR', position: 'TWR', frequency: '120.500' },
      { callsign: 'YMML_APP', position: 'APP', frequency: '132.000' },
    ],
    atis: { callsign: 'YMML_TWR', revision: 'C', lines: ['MELBOURNE TOWER', 'INFORMATION C RECORDED AT 1100Z', 'RWY 34 IN USE ```'] },
  });
  assert.equal(airportAtc(whazzup, 'YBBN'), null, 'nobody online there');
  assert.equal(airportAtc(null, 'YMML'), null, 'feed unavailable');
  assert.equal(airportAtc({ clients: {} }, 'YMML'), null);
  assert.deepEqual(airportAtc({ clients: { atcs: [{ callsign: 'YBBN_TWR', atcSession: { position: 'TWR' } }] } }, 'YBBN'),
    { atc: [{ callsign: 'YBBN_TWR', position: 'TWR', frequency: null }], atis: null }, 'no frequency or ATIS: still listed');
});

test('IVAO ATC page feed: the list of controllers is an array (or null), not the airportAtc object', async () => {
  const { atcFeed } = await import('../core/external.js');
  const online = atcFeed(whazzup, 'YMML');
  assert.ok(Array.isArray(online.atc), 'controllers are a list the page can map');
  assert.equal(online.atc.length, 3);
  assert.equal(online.atis.revision, 'C');
  assert.deepEqual(atcFeed(whazzup, 'YBBN'), { atc: null, atis: null }, 'nobody online: no list');
});

test('arrival briefing on IVAO: adds the arrival airport\'s online ATC and ATIS; on VATSIM or offline it does not', async () => {
  const { q } = await import('../core/db.js');
  const { arrivalBriefing } = await import('../api/acars.js');
  await q(`INSERT INTO users (email, name, pass, apikey, created, discord_id, ivao) VALUES ('ivao@x.io', 'I', 'none', 'ivao-key', 1, '43', '512345')`).run();
  await q(`INSERT INTO users (email, name, pass, apikey, created, discord_id, ivao) VALUES ('ivao2@x.io', 'J', 'none', 'ivao-key2', 1, '44', '999999')`).run();
  await q("REPLACE INTO places (icao, name, lat, lon) VALUES ('YMML', 'Melbourne', -37.67, 144.84)").run();

  const sent = [], urls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    urls.push(url);
    const reply = (body) => new Response(JSON.stringify(body));
    if (url === 'https://api.ivao.aero/v2/tracker/whazzup') return reply(whazzup);
    if (url.includes('vatsim')) return reply({ pilots: [] });
    if (url.includes('/metar?')) return reply([{ icaoId: 'YMML', rawOb: 'METAR YMML 181100Z 24007KT 9999' }]);
    if (url.includes('/taf?')) return reply([{ icaoId: 'YMML', rawTAF: 'TAF YMML 181100Z 1812/1918 24010KT 9999 FEW030' }]);
    if (url.endsWith('/users/@me/channels')) return reply({ id: '9' });
    if (url.endsWith('/channels/9/messages')) { sent.push(JSON.parse(opts.body).embeds[0]); return reply({}); }
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    for (const email of ['ivao@x.io', 'ivao2@x.io']) {
      const user = await q('SELECT * FROM users WHERE email = ?').get(email);
      await q("INSERT INTO positions (user_id, callsign, arr, updated) VALUES (?, 'QFA2', 'YMML', ?)").run(user.id, Date.now());
      await arrivalBriefing(user, { callsign: 'QFA2', dep: 'YSSY', arr: 'YMML', gs: 450, lat: -36.5, lon: 145.5 });
    }
    assert.equal(sent.length, 2);
    const [onIvao, notOnline] = sent;
    assert.deepEqual(onIvao.fields.map((f) => f.name), ['ESTIMATED ARRIVAL', 'LANDING AIRPORT', 'LANDING AIRPORT · METAR · YMML',
      'LANDING AIRPORT · TAF · YMML', 'IVAO ATC ONLINE · YMML', 'IVAO ATIS · YMML_TWR · INFORMATION C']);
    const field = (name) => onIvao.fields.find((f) => f.name === name).value;
    assert.equal(field('LANDING AIRPORT · METAR · YMML'), 'METAR YMML 181100Z 24007KT 9999', 'METAR unchanged');
    assert.equal(field('IVAO ATC ONLINE · YMML'), 'GND · **YMML_GND** · 121.700\nTWR · **YMML_TWR** · 120.500\nAPP · **YMML_APP** · 132.000');
    assert.equal(field('IVAO ATIS · YMML_TWR · INFORMATION C'), "```MELBOURNE TOWER\nINFORMATION C RECORDED AT 1100Z\nRWY 34 IN USE '''```", 'backticks in the ATIS cannot break the block');
    assert.deepEqual(notOnline.fields.map((f) => f.name), ['ESTIMATED ARRIVAL', 'LANDING AIRPORT', 'LANDING AIRPORT · METAR · YMML',
      'LANDING AIRPORT · TAF · YMML'], 'IVAO VID set but not connected: weather only');
    assert.equal(urls.filter((u) => u.includes('ivao.aero')).length, 1, 'one whazzup download (cached), no other IVAO calls');
  } finally { globalThis.fetch = realFetch; }
});

test('flight score: 100 minus what went wrong, from the landing, the cheat checks and the lights in the flight log', async () => {
  const { flightScore, grade } = await import('../core/score.js');
  const ev = (...texts) => texts.map((text, i) => ({ t: i, alt: 0, gs: 0, text }));
  const clean = ev('Nav lights on', 'Beacon on', 'Blocks off', 'Strobes on', 'Landing lights on', 'Takeoff', 'Touchdown at -120 fpm');
  const lights = ['nav', 'beacon', 'strobe', 'landing'];
  assert.deepEqual(flightScore({ rate: -120, landing_g: 1.1, touchdowns: 1, landing_pitch: 4, landing_roll: 1, arr: 'YMML', reported: lights }, clean, 10), { score: 100, notes: [] });
  const rough = flightScore({ rate: -450, landing_g: 1.7, touchdowns: 3, landing_pitch: -1, landing_roll: -6, landed_nm: 25, arr: 'YMML', sim_rate_max: 2, reported: lights },
    ev('Blocks off', 'Beacon on', 'Takeoff', 'Landing lights on', 'Landing lights off', 'Touchdown at -450 fpm'), 10);
  assert.deepEqual(rough.notes.map((n) => n.points), [20, 5, 20, 10, 5, 10, 5, 3, 5, 3, 5, 20]);
  assert.match(rough.notes.map((n) => n.text).join('|'), /^Hard landing \(450 fpm\)\|Firm G.*\|Bounced \(3 touchdowns\)\|Nose-first.*\|Touched down banked 6°\|Landed 25 nm from YMML\|Beacon off when moving off the stand\|Nav lights off/);
  assert.equal(rough.score, 0, 'never below 0');
  assert.equal(flightScore({ rate: -100, arr: 'YMML', reported: [] }, ev('Blocks off', 'Takeoff', 'Touchdown at -100 fpm'), 10).score, 100, 'the sim doesn\'t report lights, so they cost nothing');
  assert.deepEqual(flightScore({ rate: -100, arr: 'YMML', reported: ['nav', 'beacon', 'strobe'] }, ev('Nav lights on', 'Beacon on', 'Blocks off', 'Strobes on', 'Takeoff', 'Touchdown at -100 fpm'), 10).notes, [],
    'a light this sim doesn\'t report (here the landing lights) is never judged as off');
  assert.equal(flightScore({ rate: -100, arr: 'YMML' }, clean, 10).score, 100, 'an older app that doesn\'t say what the sim reports: lights cost nothing');
  assert.equal(flightScore({ rate: -100, arr: 'YMML', crashed: 1 }, [], 10).score, 0);
  assert.deepEqual([grade(95), grade(80), grade(60), grade(10)], ['Excellent', 'Good', 'Fair', 'Poor']);
});

test('system checks: readings that disagree or go missing are flagged as issues for the code, by simulator and aircraft', async () => {
  const { flightChecks } = await import('../core/checks.js');
  const ev = (...texts) => JSON.stringify(texts.map((text, i) => ({ t: i * 60000, alt: 0, gs: 0, text })));
  const kinds = (r, f = {}, o = {}) => flightChecks(f, { mins: 60, arr: 'YMML', ...r }, { version: '1.5.0', ...o }).map((c) => c.kind);
  const clean = { rate: -150, touchdowns: 1, landing_g: 1.2, autoland: 0, gear_up: 0,
    events: ev('Nav lights on', 'Gear down', '2 engines running', 'Blocks off', 'Takeoff', 'Gear up', 'Gear down', 'Touchdown at -150 fpm') };
  assert.deepEqual(kinds(clean), [], 'a normal flight flags nothing');
  // The gear: the sim says gear-up landing, but the log had it down (and the other way round)
  assert.deepEqual(kinds({ ...clean, gear_up: 1 }), ['gear-up-but-down']);
  assert.deepEqual(kinds({ ...clean, events: ev('Nav lights on', 'Gear down', 'Takeoff', 'Gear up', 'Touchdown at -150 fpm') }), ['gear-down-but-up']);
  assert.deepEqual(kinds({ ...clean, events: ev('Nav lights on', 'Gear down', '2 engines running', 'Engines off', 'Takeoff', 'Touchdown at -150 fpm') }), ['engines-off-takeoff']);
  assert.deepEqual(kinds({ ...clean, autoland: 1 }), ['autoland-but-off']);
  assert.deepEqual(kinds({ ...clean, rate: -400 }), ['rate-mismatch']);
  assert.deepEqual(kinds({ ...clean, touchdowns: 2 }), ['touchdowns-mismatch']);
  assert.deepEqual(kinds({ ...clean, mins: 1 }), ['time-mismatch'], '4 min from blocks off to touchdown in a 1-minute flight');
  assert.deepEqual(kinds({ ...clean, fuel_out_kg: 5000, fuel_in_kg: 5200 }), ['fuel-gained']);
  // Missing or dropped readings
  assert.deepEqual(kinds({ ...clean, autoland: null, landing_g: null, touchdowns: null }), ['no-autopilot', 'no-telemetry']);
  assert.deepEqual(kinds({ ...clean, reported: ['gear', 'engines'] }), ['no-lights']);
  assert.deepEqual(kinds({ ...clean, reported: ['gear', 'nav', 'beacon', 'strobe'] }), ['some-lights']);
  assert.deepEqual(kinds(clean, { events: Array(9), landing_g: 12 }, { telemetry: ['landing_g'] }).sort(), ['log-dropped']);
  assert.deepEqual(kinds({ ...clean, landing_g: null }, { landing_g: 12 }, { telemetry: ['landing_g'] }), ['bad-landing_g']);
  assert.deepEqual(kinds({ ...clean, aircraft: 'A388' }, {}, { fleet: ['B738'], latest: '1.6.0' }), ['unknown-type-A388', 'old-app-1.5.0']);
  assert.equal(flightChecks({}, { ...clean, gear_up: 1, mins: 60 }, {})[0].perAircraft, true, 'grouped by simulator and aircraft');
});

test('staff: the website decides, Discord follows: a Discord role grants nothing; the bot gives and takes department roles', async () => {
  const { q } = await import('../core/db.js');
  const { otherReviewers, departmentIdsOf } = await import('../core/staff.js');
  const { permsOf } = await import('../core/auth.js');
  const { discordStaff } = await import('../core/external.js');
  await q("INSERT INTO departments (name, flight_ops, discord_role_id) VALUES ('Ops by role', 1, 'ops-role'), ('Events team', 0, 'events-role')").run();
  const ops = (await q("SELECT id FROM departments WHERE name = 'Ops by role'").get()).id;
  for (const email of ['me-rev@x.io', 'ex-ops@x.io']) {
    await q("INSERT INTO users (email, name, pass, apikey, created, discord_id, email_verified, discord_perms, discord_roles) VALUES (?, ?, 'none', ?, 1, ?, 1, '*', 'ops-role')")
      .run(email, email, `${email}-k`, `d-${email}`);
  }
  const me = await q("SELECT * FROM users WHERE email = 'me-rev@x.io'").get(), ex = await q("SELECT * FROM users WHERE email = 'ex-ops@x.io'").get();
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => { calls.push(`${opts.method ?? 'GET'} ${String(url).split('/members/')[1]}`); return new Response(null, { status: 204 }); };
  try {
    // Old Discord data on the account (roles and permissions) gives nothing on the website
    assert.equal((await permsOf(ex)).size, 0, 'no admin permissions from Discord');
    assert.deepEqual(await departmentIdsOf(ex), [], 'no department from a Discord role');
    assert.deepEqual((await otherReviewers(me.id)).filter((o) => o.name.endsWith('@x.io')), [], 'not a reviewer');
    // A position set on the website: the bot gives that department's role, and takes the others away
    await q("INSERT INTO staff_positions (title, department_id, level, user_id) VALUES ('Ops officer', ?, 4, ?)").run(ops, ex.id);
    assert.deepEqual((await otherReviewers(me.id)).filter((o) => o.name.endsWith('@x.io')).map((o) => o.why), ['holds a Flight Operations position']);
    await discordStaff(ex);
    assert.deepEqual(calls.splice(0), ['GET d-ex-ops@x.io', 'PUT d-ex-ops@x.io/roles/ops-role', 'DELETE d-ex-ops@x.io/roles/events-role']);
    // Removed on the website: the bot takes the role away
    await q('DELETE FROM staff_positions WHERE user_id = ?').run(ex.id);
    await discordStaff(ex);
    assert.deepEqual(calls.splice(0), ['GET d-ex-ops@x.io', 'DELETE d-ex-ops@x.io/roles/ops-role', 'DELETE d-ex-ops@x.io/roles/events-role']);
  } finally {
    globalThis.fetch = realFetch;
    await q("DELETE FROM users WHERE email IN ('me-rev@x.io', 'ex-ops@x.io')").run();
    await q("DELETE FROM departments WHERE name IN ('Ops by role', 'Events team')").run();
  }
});

test('Discord nicknames: name and pilot ID, the pilot\'s own choice, and staff\'s position when the site says so', async () => {
  const { q } = await import('../core/db.js');
  const { discordNick, shortTitle } = await import('../core/external.js');
  const { setSetting } = await import('../core/notify.js');
  const { pilotId } = await import('../core/data.js');
  await q("INSERT INTO users (email, name, pass, apikey, created) VALUES ('nick@x.io', 'Alex Taylor', 'none', 'nick-key', 1)").run();
  const u = await q("SELECT * FROM users WHERE email = 'nick@x.io'").get(), id = pilotId(u);
  const nick = (choice) => discordNick({ ...u, discord_nick: choice });
  try {
    await setSetting('staff_nicknames', 0);
    assert.equal(await nick(null), `Alex Taylor - ${id}`, 'default: name and pilot ID');
    assert.equal(await nick('first'), `Alex - ${id}`);
    assert.equal(await nick('staff'), `Alex Taylor - ${id}`, 'no position: name and pilot ID');
    await q("INSERT INTO staff_positions (title, level, user_id) VALUES ('Chief Executive Officer (CEO)', 1, ?), ('Events Coordinator', 5, ?)").run(u.id, u.id);
    assert.equal(await nick('staff'), 'Alex - CEO', 'their highest position, in its short form');
    assert.equal(await nick(null), `Alex Taylor - ${id}`, 'staff format only when the site or the pilot chooses it');
    await setSetting('staff_nicknames', 1);
    assert.equal(await nick(null), 'Alex - CEO', 'the site default for staff');
    assert.equal(await nick('full'), `Alex Taylor - ${id}`, 'the pilot\'s own choice wins over the site default');
    assert.equal(shortTitle('Flight Ops Officer'), 'Flight Ops Officer');
    assert.ok((await discordNick({ ...u, name: 'A'.repeat(40), discord_nick: 'full' })).length <= 32, 'Discord allows 32 characters');
  } finally {
    await setSetting('staff_nicknames', 0);
    await q('DELETE FROM staff_positions WHERE user_id = ?').run(u.id);
    await q('DELETE FROM users WHERE id = ?').run(u.id);
  }
});

test('PIREPs: at most 50 in 24 hours per pilot, so a script can\'t bury the review queue', async () => {
  const { q, user, base, saveReport } = await ruleKit('cap@x.io');
  const { MAX_PIREPS_PER_DAY } = await import('../core/pireps.js');
  for (let i = 0; i < MAX_PIREPS_PER_DAY; i++) {
    await q("INSERT INTO pireps (user_id, flight, dep, arr, flight_time_min, network, status, created) VALUES (?, 'QFA1', 'YSSY', 'YMML', 60, 'Offline', 'accepted', ?)").run(user.id, Date.now());
  }
  await assert.rejects(saveReport(user, base, 'acars', 'Offline'), /50 flights in the last 24 hours/);
  await q('UPDATE pireps SET created = created - 86400000 WHERE user_id = ?').run(user.id);
  assert.ok((await saveReport(user, base, 'acars', 'Offline')).id, 'a day later, fine');
});

test('points: 10 per flight hour plus a landing bonus', async () => {
  const { pointsFor } = await import('../core/review.js');
  assert.equal(pointsFor({ mins: 60, rate: -90 }), 15);
  assert.equal(pointsFor({ mins: 90, rate: -240 }), 17);
  assert.equal(pointsFor({ mins: 30, rate: -500 }), 5);
  assert.equal(pointsFor({ mins: 60, rate: null }), 10, 'claims without a landing rate get no bonus');
});

test('Discord Pilot role: given with the "Name - QFA0007" nickname, taken away, missing members ignored', async () => {
  const { discordPilot } = await import('../core/external.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  let status = 204;
  globalThis.fetch = async (url, opts) => { calls.push(`${opts.method} ${url.replace('https://discord.com/api/v10', '')} ${opts.body ?? ''}`.trim()); return new Response(null, { status }); };
  try {
    await discordPilot('55', { id: 7, name: 'Joe Blogs' });
    assert.deepEqual(calls, ['PUT /guilds/guild/members/55/roles/pilot-role', 'PATCH /guilds/guild/members/55 {"nick":"Joe Blogs - QFA0007"}']);
    calls.length = 0;
    await discordPilot('55', null);
    assert.deepEqual(calls, ['DELETE /guilds/guild/members/55/roles/pilot-role']);
    status = 404;
    await discordPilot('55', null); // left the server: nothing to do
    status = 500;
    await assert.rejects(discordPilot('55', null), /500/);
  } finally { globalThis.fetch = realFetch; }
});

test('Discord messages: a rejection says why and how to appeal', async () => {
  const { flightRejected, appealAccepted } = await import('../core/messages.js');
  const p = { id: 12, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 85, landing_rate: -720, aircraft: 'B738' };
  const [rejected] = flightRejected(p, 'Hard landing\nand off track').embeds;
  assert.equal(rejected.title, 'Flight not accepted: QFA1 · YSSY → YMML');
  assert.deepEqual(rejected.fields.map((f) => f.value), ['> Hard landing\n> and off track', '85 min · landing -720 fpm · B738',
    '[Open a support ticket](https://vqfa.co.uk/tickets) and include **PIREP #12**. A different staff member will look at it.']);
  assert.equal(rejected.url, 'http://localhost:3000/dashboard', 'the title links to the dashboard');
  assert.match(appealAccepted(p, 'Fine.').embeds[0].title, /Appeal accepted: QFA1/);
});

test('Discord messages: the members announcement of a new ACARS version is short and links to the website', async () => {
  const { acarsRelease } = await import('../core/messages.js');
  const [e] = acarsRelease('1.2.0').embeds;
  assert.equal(e.title, '✈️ vQFA ACARS 1.2.0 is out');
  assert.match(e.description, /See the website for what's new in 1\.2\.0/);
  assert.equal(e.url, 'http://localhost:3000/acars');
});

// Review rules from ACARS data. Each test turns on only the rule it checks; roll 0 = the percentage always applies.
async function ruleKit(email, extra = {}) {
  const { q } = await import('../core/db.js');
  const { reviewReasons } = await import('../core/review.js');
  const pireps = await import('../core/pireps.js');
  await q(`INSERT INTO users (email, name, pass, apikey, created, discord_id, simbrief) VALUES (?, 'R', 'none', ?, 1, ?, ?)`)
    .run(email, `${email}-key`, extra.discord_id ?? null, extra.simbrief ?? null);
  const user = await q('SELECT * FROM users WHERE email = ?').get(email);
  const only = async (key, action = 'review') => {
    await q("UPDATE review_rules SET enabled = 0, action = 'review'").run();
    if (key) await q('UPDATE review_rules SET enabled = 1, percent = 100, action = ? WHERE `key` = ?').run(action, key);
  };
  const base = { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: null, mins: 85, fuel: null, rate: -140, lat: null, lon: null, booking: null };
  const why = async (key, r) => { await only(key); return (await reviewReasons(user, { ...base, ...r }, 10, Date.now(), () => 0)).map((x) => x.text); };
  return { q, user, only, base, why, ...pireps };
}

test('review rules: ACARS telemetry matches only over the limit, never when the data is missing', async () => {
  const { q, user, why } = await ruleKit('rules@x.io');
  const cases = [
    ['landing_g', { landing_g: 2.3 }, { landing_g: 1.8 }, 'Landing 2.3 G'],
    ['bounces', { touchdowns: 3 }, { touchdowns: 1 }, '3 touchdowns'],
    ['sim_rate', { sim_rate_max: 4 }, { sim_rate_max: 1 }, 'Sim rate up to 4×'],
    ['paused', { paused_s: 400 }, { paused_s: 200 }, 'Paused 7 min'],
    ['slew', { slew: 1 }, { slew: 0 }, 'Slew used'],
    ['refuel', { refuelled: 1 }, { refuelled: 0 }, 'Fuel added in the air'],
    ['crash', { crashed: 1 }, { crashed: 0 }, 'Crashed'],
    ['gear_up', { gear_up: 1 }, { gear_up: 0 }, 'Gear-up landing'],
    ['diverted', { landed_nm: 45 }, { landed_nm: 3 }, 'Landed 45 nm from YMML'],
  ];
  const circuits = { arr: 'YSSY', crashed: 1 };
  assert.deepEqual(await why('crash', circuits), ['Crashed'], 'same departure and arrival, but staff added no such route: the rules apply');
  await q("INSERT INTO routes (flight, dep, arr, aircraft) VALUES ('QFA99', 'YSSY', 'YSSY', 'B738')").run();
  assert.deepEqual(await why('crash', circuits), [], 'training flight on a route staff added: accepted');
  await q("UPDATE routes SET active = 0 WHERE flight = 'QFA99'").run();
  assert.deepEqual(await why('crash', circuits), ['Crashed'], 'a hidden route does not count');
  for (const [key, hit, miss, text] of cases) {
    assert.deepEqual(await why(key, hit), [text], key);
    assert.deepEqual(await why(key, miss), [], `${key}: under the limit`);
    assert.deepEqual(await why(key, {}), [], `${key}: no data`);
  }

  const accepted = async () => await q("INSERT INTO pireps (user_id, flight, dep, arr, flight_time_min, network, status, created) VALUES (?, 'QFA9', 'YBBN', 'YPPH', 300, 'Offline', 'accepted', 1)").run(user.id);
  const route = { dep: 'YBBN', arr: 'YPPH' };
  accepted(); accepted();
  assert.deepEqual(await why('long_flight', { ...route, mins: 420 }), [], 'only 2 flights to compare with');
  accepted();
  assert.deepEqual(await why('long_flight', { ...route, mins: 420 }), ['420 min, usually 300 min']);
  assert.deepEqual(await why('long_flight', { ...route, mins: 360 }), [], '20% longer is under the 30% limit');
});

test('fuel plan rule: SimBrief plan in lbs, only for the planned arrival, SimBrief down never stops filing', async () => {
  const { user, why, acarsFacts } = await ruleKit('fuel@x.io', { simbrief: 'fuelpilot' });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.includes('fuelpilot')) return Response.json({ fetch: { status: 'Success' }, destination: { icao_code: 'YMML' }, params: { units: 'lbs' }, fuel: { plan_ramp: '11023', reserve: '2205' } });
    throw new Error('down');
  };
  try {
    const { plan } = await acarsFacts(user, { arr: 'YMML', lat: null });
    assert.deepEqual([Math.round(plan.ramp), Math.round(plan.reserve)], [5000, 1000], 'lbs to kg');
    assert.deepEqual(await why('fuel_plan', { plan, fuel_out_kg: 6000, fuel_in_kg: 900 }),
      ['Block fuel 6000 kg, planned 5000 kg, Landed with 900 kg, below the 1000 kg reserve']);
    assert.deepEqual(await why('fuel_plan', { plan, fuel_out_kg: 5500, fuel_in_kg: 1500 }), [], 'within 15% and above reserve');
    assert.deepEqual(await why('fuel_plan', { fuel_out_kg: 9000, fuel_in_kg: 100 }), [], 'no plan');
    assert.equal((await acarsFacts(user, { arr: 'YBBN', lat: null })).plan, undefined, 'the plan is for another flight');
    assert.equal((await acarsFacts({ ...user, simbrief: 'nobody' }, { arr: 'YMML', lat: null })).plan, undefined, 'SimBrief down');
  } finally { globalThis.fetch = realFetch; }
});

test('a rule set to Reject rejects the flight when filed and DMs the pilot; claims still wait for staff', async () => {
  const { q, user, only, base, saveReport } = await ruleKit('reject@x.io', { discord_id: '77' });
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (url.endsWith('/users/@me/channels')) return Response.json({ id: '9' });
    if (url.endsWith('/channels/9/messages')) { sent.push(JSON.parse(opts.body).embeds[0]); return Response.json({}); }
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    await only('crash', 'reject');
    const { id, status } = await saveReport(user, { ...base, crashed: 1 }, 'acars', 'Offline');
    assert.equal(status, 'rejected');
    const row = await q('SELECT * FROM pireps WHERE id = ?').get(id);
    assert.deepEqual([row.reject_reason, row.review_reasons, row.reviewed_by], ['Crashed', 'Crashed', null]);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sent.length, 1);
    assert.match(sent[0].description, /rejected automatically/);
    assert.equal((await saveReport(user, { ...base, crashed: 1 }, 'claim', 'Claim')).status, 'pending', 'manual claims are never auto-rejected');
    assert.equal((await saveReport(user, base, 'acars', 'Offline')).status, 'accepted');
    // An autoland waits for staff even when a rule would reject it, so the pilot still has to answer before booking.
    const auto = await saveReport(user, { ...base, crashed: 1, autoland: 1 }, 'acars', 'Offline');
    assert.equal(auto.status, 'pending');
    const autoRow = await q('SELECT * FROM pireps WHERE id = ?').get(auto.id);
    assert.deepEqual([autoRow.reject_reason, autoRow.review_reasons], [null, 'Crashed; Autoland: the autopilot was on at touchdown'], 'staff still see the reject rule\'s reason');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sent.length, 1, 'and the pilot isn\'t told it was rejected');
  } finally { globalThis.fetch = realFetch; }
});

test('a PIREP that fails to save leaves its booking booked, so the retry files it instead of hearing "already filed"', async () => {
  const { q, user, only, base, saveReport } = await ruleKit('unsaved@x.io');
  await only(null);
  const route = Number((await q("INSERT INTO routes (flight, dep, arr, aircraft) VALUES ('QFA1', 'YSSY', 'YMML', 'B738')").run()).lastInsertRowid);
  const booking = Number((await q('INSERT INTO bookings (user_id, route_id, created) VALUES (?, ?, 1)').run(user.id, route)).lastInsertRowid);
  const status = async () => (await q('SELECT status FROM bookings WHERE id = ?').get(booking)).status;
  await assert.rejects(saveReport(user, { ...base, booking, flight: null }, 'acars', 'Offline')); // pireps.flight is NOT NULL: the save fails
  assert.equal(await status(), 'booked', 'the failed save gave the booking back');
  assert.equal((await saveReport(user, { ...base, booking }, 'acars', 'Offline')).status, 'accepted', 'the retry files it');
  assert.equal(await status(), 'flown');
});

test('diversion: the pilot is placed at the nearest of our airports within 30 nm, else stays put', async () => {
  const { q, user, only, base, acarsFacts, saveReport } = await ruleKit('divert@x.io');
  await only(null);
  for (const [icao, lat, lon] of [['YMML', -37.67, 144.84], ['YMAV', -38.04, 144.47], ['YSSY', -33.95, 151.18]]) {
    await q('INSERT IGNORE INTO airports (icao, name) VALUES (?, ?)').run(icao, icao);
    await q('REPLACE INTO places (icao, name, lat, lon) VALUES (?, ?, ?, ?)').run(icao, icao, lat, lon);
  }
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network'); };
  const fly = async (lat, lon) => {
    const r = await acarsFacts(user, { ...base, lat, lon });
    await saveReport(user, r, 'acars', 'Offline');
    return [r.landed_nm, (await q('SELECT location FROM users WHERE id = ?').get(user.id)).location];
  };
  try {
    const [nm, at] = await fly(-38.03, 144.47);
    assert.ok(nm > 20 && nm < 35, String(nm));
    assert.equal(at, 'YMAV', 'diverted to Avalon');
    assert.equal((await fly(-30, 135))[1], 'YMAV', 'nowhere near an airport: stays put');
    assert.deepEqual(await fly(-37.67, 144.84), [0, 'YMML'], 'landed at the arrival');
  } finally { globalThis.fetch = realFetch; }
});

test('ranks: the highest rank whose hours and points are met, and the next one', async () => {
  const { rankOf } = await import('../core/data.js');
  const ranks = [{ id: 1, name: 'Cadet', min_hours: 0, min_points: 0 }, { id: 2, name: 'FO', min_hours: 10, min_points: 100 },
    { id: 3, name: 'Captain', min_hours: 50, min_points: 0 }];
  assert.deepEqual(await rankOf({ hours: 0, points: 0 }, ranks), { rank: ranks[0], next: ranks[1] });
  assert.deepEqual(await rankOf({ hours: 10, points: 100 }, ranks), { rank: ranks[1], next: ranks[2] }, 'exactly on the threshold');
  assert.equal((await rankOf({ hours: 20, points: 50 }, ranks)).rank, ranks[0], 'hours without the points');
  assert.deepEqual(await rankOf({ hours: 60, points: 500 }, ranks), { rank: ranks[2], next: null }, 'highest wins');
  assert.deepEqual(await rankOf({ hours: 60, points: 500 }, []), { rank: null, next: null }, 'no ranks');
  assert.equal((await rankOf({ hours: 60, points: 50 }, ranks)).next, null, 'Captain (no points needed) held: FO below it is not "next"');
});

test('telemetry: a wild sim reading is stored as not recorded, never blocks filing', async () => {
  const { parseReport } = await import('../core/pireps.js');
  const r = await parseReport({ flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 85, landing_g: 12, touchdowns: 1.5, paused_s: -1,
    slew: 'maybe', fuel_out_kg: 'x', sim_rate_max: 2 }, { id: 1 });
  assert.deepEqual([r.landing_g, r.touchdowns, r.paused_s, r.slew, r.fuel_out_kg, r.sim_rate_max], [null, null, null, null, null, 2]);
});

test('rank roles: new rank role given, old ones taken away, nothing sent when the rank is unchanged', async () => {
  const { q } = await import('../core/db.js');
  const { discordPilot, syncRank } = await import('../core/external.js');
  await q("INSERT INTO ranks (name, min_hours, min_points, discord_role_id) VALUES ('Cadet', 0, 0, 'r-cadet'), ('FO', 1, 0, 'r-fo'), ('Plain', 0.5, 0, NULL)").run();
  await q(`INSERT INTO users (email, name, pass, apikey, created, discord_id, email_verified) VALUES ('rank@x.io', 'Ranky', 'none', 'rank-key', 1, '66', 1)`).run();
  const user = async () => await q("SELECT * FROM users WHERE email = 'rank@x.io'").get();
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push(`${opts.method} ${url.replace('https://discord.com/api/v10/guilds/guild/members/66', '')}`); return new Response(null, { status: 204 }); };
  const roleCalls = () => calls.filter((c) => /r-/.test(c));
  try {
    await discordPilot('66', await user());
    assert.deepEqual(roleCalls(), ['PUT /roles/r-cadet', 'DELETE /roles/r-fo']);
    calls.length = 0;
    await discordPilot('66', await user());
    assert.deepEqual(roleCalls(), [], 'unchanged rank: no role calls');
    await q("INSERT INTO pireps (user_id, flight, dep, arr, flight_time_min, network, status, created) VALUES (?, 'QFA1', 'YSSY', 'YMML', 90, 'Offline', 'accepted', 1)").run((await user()).id);
    calls.length = 0;
    await syncRank((await user()).id);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(calls, ['GET ', 'DELETE /roles/r-cadet', 'PUT /roles/r-fo'], 'promoted (after checking they are in the server): only rank roles, never the Pilot role or nickname');
    assert.equal((await user()).rank_id, (await q("SELECT id FROM ranks WHERE name = 'FO'").get()).id);
  } finally { globalThis.fetch = realFetch; }
});

test('rank roles: staff get the honorary Discord role on top of the earned one, whatever their Profile shows', async () => {
  const { q } = await import('../core/db.js');
  const { discordPilot } = await import('../core/external.js');
  await q("INSERT INTO ranks (name, min_hours, min_points, discord_role_id, honorary) VALUES ('Staff Team', 0, 0, 'r-staff', 1)").run();
  await q(`INSERT INTO users (email, name, pass, apikey, created, discord_id, email_verified, perms, show_honorary) VALUES ('staffy@x.io', 'Staffy', 'none', 'staffy-key', 1, '7731', 1, 'events', 1)`).run();
  const user = async () => await q("SELECT * FROM users WHERE email = 'staffy@x.io'").get();
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push(`${opts.method} ${url.replace('https://discord.com/api/v10/guilds/guild/members/7731', '')}`); return new Response(null, { status: 204 }); };
  const roleCalls = () => calls.filter((c) => /r-/.test(c));
  try {
    await discordPilot('7731', await user());
    assert.ok(roleCalls().includes('PUT /roles/r-staff'), 'staff get the honorary role');
    assert.ok(roleCalls().includes('PUT /roles/r-cadet'), 'and the earned one too');
    await q("UPDATE users SET show_honorary = 0, rank_id = NULL WHERE email = 'staffy@x.io'").run();
    calls.length = 0;
    await discordPilot('7731', await user());
    assert.ok(roleCalls().includes('PUT /roles/r-cadet') && roleCalls().includes('PUT /roles/r-staff'), 'switched off: the earned role too, and staff keep the honorary role');
    assert.ok(!roleCalls().includes('DELETE /roles/r-staff'), 'the honorary role is never taken from staff');
    await q("UPDATE users SET show_honorary = 1, perms = NULL, rank_id = NULL WHERE email = 'staffy@x.io'").run();
    calls.length = 0;
    await discordPilot('7731', await user());
    assert.ok(!roleCalls().includes('PUT /roles/r-staff'), 'not staff: never the honorary role');
    const { removeRankRole } = await import('../core/external.js');
    await removeRankRole('r-staff');
    assert.equal((await user()).rank_id, null, 'after a role removal everyone re-syncs (a login during it may have lost the role)');
  } finally {
    globalThis.fetch = realFetch;
    await q("DELETE FROM ranks WHERE name = 'Staff Team'").run();
  }
});

test('staff alert: says why a flight waits for review or was rejected, and links to Admin', async () => {
  const { staffAlert } = await import('../core/messages.js');
  const p = { id: 12, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', status: 'pending', review_reasons: 'Landing -720 fpm', reject_reason: '' };
  const [e] = staffAlert(p, 'Joe (QFA0007)').embeds;
  assert.equal(e.title, 'PIREP #12 QFA1 YSSY→YMML waits for review');
  assert.equal(e.description, 'Waits for review: Landing -720 fpm');
  assert.equal(e.url, 'http://localhost:3000/admin');
  assert.equal(e.fields[0].value, 'Joe (QFA0007)');
  assert.equal(staffAlert({ ...p, status: 'rejected', reject_reason: 'Crashed' }, 'Joe').embeds[0].description, 'Auto-rejected: Crashed');
});

test('landing post: pilot, route, time, aircraft, landing rate and network', async () => {
  const { flightLanded } = await import('../core/messages.js');
  const [e] = flightLanded({ flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738', flight_time_min: 85, landing_rate: -142.6, network: 'VATSIM' },
    'Joe (QFA0007)').embeds;
  assert.equal(e.title, '🛬 Joe (QFA0007) landed QFA1 · YSSY → YMML');
  assert.equal(e.fields[0].value, '1h 25m · B738 · landing -143 fpm · VATSIM');
  assert.equal(flightLanded({ flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 5, landing_rate: null, network: 'Offline' }, 'Joe')
    .embeds[0].fields[0].value, '0h 05m · Offline', 'missing details are left out');
});

test('sessions stored before hashing are converted once, so nobody is logged out by the upgrade', async () => {
  const { q, exec, hashOldSessions } = await import('../core/db.js');
  const { sha256 } = await import('../core/auth.js');
  const id = (await q("INSERT INTO users (email, name, pass, apikey, created) VALUES ('old-session@x.io', 'Old', 'none', 'key-old-session', 1)").run()).lastInsertRowid;
  const token = 'ab'.repeat(32); // a cookie value, stored as is by the old code
  await q('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)').run(token, id, Date.now() + 60e3);
  await q("DELETE FROM settings WHERE `key` = 'sessions_hashed'").run(); // a database from before the change
  assert.ok(await hashOldSessions() >= 1);
  assert.equal((await q('SELECT token FROM sessions WHERE user_id = ?').get(id)).token, sha256(token), 'the same cookie still finds it');
  assert.ok(await q("SELECT 1 AS x FROM settings WHERE `key` = 'sessions_hashed'").get(), 'marked as done');
  assert.equal(await hashOldSessions(), 0, 'only once: hashing a hash would log everyone out');
});

test('passwords: an unknown email or a Discord/Google account is hashed too, so a failed login takes as long', async () => {
  const { hashPassword, checkPassword, NO_PASSWORD } = await import('../core/auth.js');
  const stored = await hashPassword('right-password');
  assert.equal(await checkPassword('right-password', stored), true);
  assert.equal(await checkPassword('wrong-password', stored), false);
  const start = performance.now();
  assert.equal(await checkPassword('anything', NO_PASSWORD), false);
  assert.ok(performance.now() - start > 5, 'scrypt ran (it takes tens of milliseconds) instead of returning at once');
});

test('booking globe weather: numbers only, whatever the weather service sends', async () => {
  const { weatherGrid } = await import('../core/external.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify([{ current: { wind_speed_10m: 12, wind_direction_10m: '0deg)"><img src=x onerror=alert(1)>',
    wind_gusts_10m: 20, cloud_cover: 50, cloud_cover_low: 10, cloud_cover_mid: 'lots', cloud_cover_high: null, visibility: 24000 } }]));
  try {
    const [cell] = await weatherGrid();
    assert.equal(cell.dir, null, 'text never reaches the wind barb drawn into the page');
    assert.equal(cell.mid, null);
    assert.deepEqual([cell.wind, cell.gust, cell.low, cell.total, cell.vis], [12, 20, 10, 50, 24000]);
  } finally { globalThis.fetch = realFetch; }
});

test('pages: "are you sure?" questions and redirect pages are text, never code', async () => {
  const { postButton } = await import('../web/views.js');
  const { continuePage } = await import('../core/auth.js');
  const button = postButton('/x', { id: 1 }, 'Go', '', `Delete "it's" <b>?`).text;
  assert.ok(button.includes('data-confirm="Delete &#34;it&#39;s&#34; &#60;b&#62;?"'));
  assert.doesNotMatch(button, /onsubmit|confirm\(/);
  assert.doesNotMatch(continuePage('/x"><script>alert(1)</script>'), /<script>/);
  assert.match(continuePage('/dashboard'), /content="0;url=\/dashboard"><a href="\/dashboard">/);
});

test('password hashing budget: IP_HASHES per network in 15 minutes, then refused; other networks unaffected', async () => {
  const { hashAllowed, clientIp, IP_HASHES } = await import('../core/auth.js');
  const visitor = (address, forwardedFor) => ({ socket: { remoteAddress: address }, headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {} });
  assert.equal(clientIp(visitor('10.0.0.5')), '10.0.0.5');
  assert.equal(clientIp(visitor('10.0.0.5', '6.6.6.6, 203.0.113.50')), '203.0.113.50', 'the address the proxy added, not one the visitor wrote');
  const network = visitor('192.0.2.10');
  for (let i = 0; i < IP_HASHES; i++) assert.equal(await hashAllowed(network), true);
  assert.equal(await hashAllowed(network), false, 'budget used up');
  assert.equal(await hashAllowed(visitor('192.0.2.11')), true, 'another network');
});

test('inactivity reminders: off by default; once per quiet spell; flying again starts a new one', async () => {
  const { q } = await import('../core/db.js');
  const { remindInactive, inactivePilots, setSetting } = await import('../core/notify.js');
  const day = 86400e3, now = Date.now();
  const add = async (email, created, extra = {}) => Number((await q(`INSERT INTO users (email, name, pass, apikey, created, email_verified, welcomed, suspended)
    VALUES (?, 'Idle Ian', 'x', ?, ?, ?, 1, ?)`).run(email, `k-${email}`, created, extra.unverified ? null : created, extra.suspended ? 1 : 0)).lastInsertRowid);
  const idle = await add('idle@x.io', now - 40 * day), fresh = await add('fresh@x.io', now - 2 * day);
  const sus = await add('sus@x.io', now - 40 * day, { suspended: true }), unv = await add('unv@x.io', now - 40 * day, { unverified: true });
  await q('UPDATE users SET inactive_emailed = ? WHERE id < ?').run(now, idle); // other tests' pilots: already reminded
  const flew = await add('flew@x.io', now - 90 * day);
  await q(`INSERT INTO pireps (user_id, flight, dep, arr, flight_time_min, network, status, created) VALUES (?, 'QFA1', 'YSSY', 'YMML', 60, 'Offline', 'accepted', ?)`).run(flew, now - 5 * day);

  assert.equal(await remindInactive(now), 0, 'off until the CEO or DCEO turns it on');
  await setSetting('inactivity_enabled', 1); await setSetting('inactivity_days', 30);
  const ids = (await inactivePilots(30, now)).map((u) => u.id);
  assert.ok(ids.includes(idle) && !ids.includes(fresh) && !ids.includes(flew), 'only pilots quiet for 30 days');
  assert.ok(!ids.includes(sus) && !ids.includes(unv), 'suspended and unconfirmed pilots are skipped');
  assert.equal(await remindInactive(now), 1);
  assert.equal(await remindInactive(now + day), 0, 'not again for the same quiet spell');
  await q(`INSERT INTO pireps (user_id, flight, dep, arr, flight_time_min, network, status, created) VALUES (?, 'QFA1', 'YSSY', 'YMML', 60, 'Offline', 'accepted', ?)`).run(idle, now + 2 * day);
  assert.ok((await inactivePilots(30, now + 40 * day)).some((u) => u.id === idle), 'flew again, then went quiet again: reminded once more');
  assert.equal(await remindInactive(now + 40 * day), 3, 'with the others who have now gone quiet');
});

// A form with a file (the partner logo): read from the bytes, never from text, so the picture comes through whole.
test('multipart forms: text fields, a binary file kept byte for byte, an empty file box, and bad forms', async () => {
  const { parseMultipart } = await import('../core/lib.js');
  const every = Buffer.from(Array.from({ length: 256 }, (_, i) => i)); // every byte value
  const tricky = Buffer.concat([every, Buffer.from('\r\n--not-the-boundary\r\n\r\n--X-\r\n'), every]); // line breaks and boundary-like text inside the file
  const part = (head, data) => Buffer.concat([Buffer.from(`--XyZ\r\n${head}\r\n\r\n`), Buffer.from(data), Buffer.from('\r\n')]);
  const body = Buffer.concat([
    part('Content-Disposition: form-data; name="name"', 'Sim Club ✈'),
    part('Content-Disposition: form-data; name="description"', ''),
    part('Content-Disposition: form-data; name="logo"; filename="a.png"\r\nContent-Type: IMAGE/PNG', tricky),
    part('Content-Disposition: form-data; name="other"; filename=""\r\nContent-Type: application/octet-stream', ''),
    part('Content-Disposition: form-data; name="__proto__"', 'x'),
    Buffer.from('--XyZ--\r\n'),
  ]);
  const f = parseMultipart(body, 'multipart/form-data; boundary=XyZ');
  assert.equal(f.name, 'Sim Club ✈');
  assert.equal(f.description, '', 'an empty text field is an empty string');
  assert.deepEqual([f.logo.filename, f.logo.type], ['a.png', 'image/png']);
  assert.ok(f.logo.data.equals(tricky), 'the file is exactly what was sent');
  assert.ok(!('other' in f), 'a file box with nothing chosen is left out');
  assert.equal(Object.getPrototypeOf(f), Object.prototype, 'a field called __proto__ changes nothing');
  assert.deepEqual(parseMultipart(body, 'multipart/form-data; boundary="XyZ"').name, 'Sim Club ✈', 'a quoted boundary works too');
  assert.throws(() => parseMultipart(body, 'multipart/form-data'), { status: 400 }, 'no boundary');
  assert.throws(() => parseMultipart(body.subarray(0, 60), 'multipart/form-data; boundary=XyZ'), { status: 400 }, 'cut off in the middle');
  assert.deepEqual(parseMultipart(Buffer.from('--XyZ--\r\n'), 'multipart/form-data; boundary=XyZ'), {}, 'a form with nothing in it');
});

test('multipart forms: boundary text inside a file is data unless it starts a line and is followed by a line break or --', async () => {
  const { parseMultipart } = await import('../core/lib.js');
  const file = Buffer.from('PNG--XyZ\r\nstill the file\r\n--XyZx more and--XyZ'); // boundary-like text in four places, none a real delimiter
  const body = Buffer.concat([
    Buffer.from('--XyZ\r\nContent-Disposition: form-data; name="name"\r\n\r\nSim Club\r\n'),
    Buffer.from('--XyZ\r\nContent-Disposition: form-data; name="logo"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n'),
    file,
    Buffer.from('\r\n--XyZ--\r\n'),
  ]);
  const f = parseMultipart(body, 'multipart/form-data; boundary=XyZ');
  assert.equal(f.name, 'Sim Club');
  assert.equal(f.logo.filename, 'a.png');
  assert.deepEqual(f.logo.data, file, 'the whole file comes back, boundary text and all');
});

test('multipart forms: a chosen file that is empty is kept, so the page can refuse it; an empty file box is still left out', async () => {
  const { parseMultipart } = await import('../core/lib.js');
  const body = Buffer.from('--XyZ\r\nContent-Disposition: form-data; name="logo"; filename="empty.png"\r\nContent-Type: image/png\r\n\r\n\r\n'
    + '--XyZ\r\nContent-Disposition: form-data; name="other"; filename=""\r\nContent-Type: application/octet-stream\r\n\r\n\r\n--XyZ--\r\n');
  const f = parseMultipart(body, 'multipart/form-data; boundary=XyZ');
  assert.equal(f.logo.filename, 'empty.png');
  assert.equal(f.logo.data.length, 0);
  assert.equal(f.other, undefined, 'a file box with nothing chosen is left out');
});

test('custom review rules: a rule staff add tests one flight field, and deleting it stops it', async () => {
  const { q, user, base, only } = await ruleKit('custom@x.io');
  const { reviewReasons } = await import('../core/review.js');
  await only(null); // built-in rules off: only the custom ones decide
  await q("INSERT INTO review_custom_rules (label, field, op, value, percent, action) VALUES ('Late landing', 'landing_fpm', '>', '300', 100, 'review')").run();
  await q("INSERT INTO review_custom_rules (label, field, op, value, percent, action) VALUES ('B738 check', 'aircraft', '=', 'B738', 100, 'reject')").run();
  const hit = await reviewReasons(user, { ...base, rate: -400, aircraft: 'b738' }, 10, Date.now(), () => 0);
  assert.deepEqual(hit.map((x) => [x.text, x.reject]), [['Late landing', false], ['B738 check', true]]);
  assert.deepEqual(await reviewReasons(user, { ...base, rate: -200, aircraft: 'A320' }, 10, Date.now(), () => 0), [], 'under the limit, other type: accepted');
  await q('DELETE FROM review_custom_rules WHERE label = ?').run('Late landing');
  assert.deepEqual((await reviewReasons(user, { ...base, rate: -400, aircraft: 'A320' }, 10, Date.now(), () => 0)), [], 'a deleted rule no longer applies');
  await q('DELETE FROM review_custom_rules').run();
});

test('route map: a route across the date line is drawn the short way round, not across the whole map', async () => {
  const { routeSegments } = await import('../web/pages/members/profile.js');
  // Sydney (x about 331) to Dallas (x about 83): the short way crosses the date line, so two pieces meet the edges.
  const pieces = routeSegments([331, 60], [83, 40]);
  assert.equal(pieces.length, 2);
  assert.equal(pieces[0][0], 331); assert.equal(pieces[0][2], 360, 'first piece runs east to the right edge');
  assert.equal(pieces[1][0], 0, 'second piece starts at the left edge'); assert.equal(pieces[1][2], 83);
  const westward = routeSegments([83, 40], [331, 60]);
  assert.equal(westward[0][2], 0, 'Dallas to Sydney runs west to the left edge'); assert.equal(westward[1][0], 360);
  assert.equal(pieces[0][3], pieces[1][1], 'the two pieces meet at the same height');
  // A route inside the map is one straight line.
  assert.deepEqual(routeSegments([100, 50], [140, 60]), [[100, 50, 140, 60]]);
});

test('SimBrief link: alternate, cruise level and cost index from Admin > Routes, only when set', async () => {
  const { simbriefDispatchUrl } = await import('../core/external.js');
  const plain = new URL(simbriefDispatchUrl({ flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738,A330' }));
  assert.equal(plain.searchParams.get('type'), 'B738');
  assert.equal(plain.searchParams.has('altn'), false);
  const full = new URL(simbriefDispatchUrl({ flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738', alternate: 'YSCB', flight_level: 350, cost_index: 0 }));
  assert.equal(full.searchParams.get('altn'), 'YSCB');
  assert.equal(full.searchParams.get('fl'), '35000');
  assert.equal(full.searchParams.get('civalue'), '0', 'a cost index of 0 is still sent');
});

test('SimBrief route path: origin, waypoints, destination; bad or missing points dropped', async () => {
  const { routePath } = await import('../core/external.js');
  const o = { origin: { pos_lat: '-33.9', pos_long: '151.2' }, destination: { pos_lat: '-37.7', pos_long: '144.8' },
    navlog: { fix: [{ pos_lat: '-35', pos_long: '149' }, { pos_lat: 'x', pos_long: '1' }, { pos_lat: '95', pos_long: '0' }] } };
  assert.deepEqual(routePath(o), [[-33.9, 151.2], [-35, 149], [-37.7, 144.8]]);
  assert.deepEqual(routePath({ ...o, navlog: { fix: { pos_lat: '-35', pos_long: '149' } } }).length, 3, 'one waypoint comes as an object, not a list');
  assert.deepEqual(routePath({}), [], 'no plan data: no path');
});

test('network limits: IPv4 counts by address, IPv6 by its /64', async () => {
  const { networkOf } = await import('../core/auth.js');
  assert.equal(networkOf('203.0.113.9'), '203.0.113.9');
  assert.equal(networkOf('::ffff:203.0.113.9'), '203.0.113.9', 'IPv4 written as IPv6 is still that one visitor');
  for (const same of ['2001:db8:1:2::1', '2001:0db8:0001:0002:ffff:ffff:ffff:ffff', '2001:DB8:1:2:3::', '2001:db8:1:2:a:b:c:d%eth0']) {
    assert.equal(networkOf(same), '2001:db8:1:2::/64', same);
  }
  assert.notEqual(networkOf('2001:db8:1:3::1'), networkOf('2001:db8:1:2::1'));
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(networkOf('::1'), '0:0:0:0::/64');
  assert.equal(networkOf('::2:3:4:5:6:7:8'), '0:2:3:4::/64');
  assert.equal(networkOf('2001:db8:1::4:5:6:7'), '2001:db8:1:0::/64');
  assert.equal(networkOf('x'.repeat(500)).length, 64);
});

test('database: one statement per query, objects are only ever text, and long throttle keys fit', async () => {
  const { q } = await import('../core/db.js');
  const { reserveTry, loginSucceeded } = await import('../core/auth.js');
  await assert.rejects(q('SELECT 1; SELECT 2').all());
  assert.equal((await q('SELECT 1 AS found FROM users WHERE email = ?').get({ email: 1 })), undefined);
  const key = `code:${'a'.repeat(254)}`;
  assert.equal(await reserveTry(key, 1), true);
  assert.equal(await reserveTry(key, 1), false);
  await loginSucceeded(key);
  assert.equal(await reserveTry(key, 1), true);
  await loginSucceeded(key);
});
