// The Discord bot's read-only pilot lookup (/api/bot/pilots): its own key, and only the fields HR needs.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dbFor, useServer } from './helpers.js';

const KEY = 'b'.repeat(48);
const { ready, dir, dbName, get, register, setup2fa } = useServer(3996, { BOT_API_KEY: KEY });
const short = useServer(3993, { BOT_API_KEY: 'too-short' });
const bot = (query, key = KEY) => fetch(`http://localhost:3996/api/bot/pilots?q=${encodeURIComponent(query)}`,
  { headers: key ? { authorization: `Bearer ${key}` } : {} });

before(async () => {
  await ready;
  await setup2fa(await register('Admin Person', 'a@x.io')); // QFA0001
  await register('Jane 100% Smith', 'jane@x.io'); // QFA0002
  await register('Joe Bloggs', 'joe@x.io'); // QFA0003
  const db = dbFor(dbName);
  await db.prepare("UPDATE users SET discord_id = '123456789012345678' WHERE id = 3").run(); // as if Joe linked Discord
  // Flights: Joe 3h this week, Jane 1h this week and 5h a month ago, one pending flight that doesn't count.
  const pirep = db.prepare(`INSERT INTO pireps (user_id, flight, dep, arr, flight_time_min, network, status, created)
                            VALUES (?, 'QFA1', 'YSSY', 'YMML', ?, 'Offline', ?, ?)`);
  const now = Date.now();
  await pirep.run(3, 120, 'accepted', now - 3600e3);
  await pirep.run(3, 60, 'accepted', now - 86400e3);
  await pirep.run(2, 60, 'accepted', now - 2 * 86400e3);
  await pirep.run(2, 300, 'accepted', now - 30 * 86400e3);
  await pirep.run(2, 600, 'pending', now - 3600e3);
  db.close();
});

test('bot lookup: needs the bot key, never a pilot login', async () => {
  assert.equal((await bot('QFA0002', null)).status, 401);
  assert.equal((await bot('QFA0002', 'x'.repeat(48))).status, 401);
  const viaBrowser = await get('/api/bot/pilots?q=QFA0002');
  assert.equal(viaBrowser.status, 401, 'a browser without the key is refused, not sent to /login');
  assert.equal((await fetch('http://localhost:3996/api/bot/pilots', { method: 'POST', headers: { authorization: `Bearer ${KEY}` } })).status, 404);
});

test('bot lookup: off when the key is unset or too short', async () => {
  await short.ready;
  assert.equal((await fetch('http://localhost:3993/api/bot/pilots?q=1', { headers: { authorization: 'Bearer too-short' } })).status, 404);
});

test('bot lookup: by pilot ID, Discord ID or name, without private data', async () => {
  for (const id of ['QFA0002', 'qfa2', '2']) {
    const { pilots } = await (await bot(id)).json();
    assert.deepEqual(pilots.map((p) => p.pilot_id), ['QFA0002'], id);
  }
  const [jane] = (await (await bot('QFA0002')).json()).pilots;
  assert.equal(jane.name, 'Jane 100% Smith');
  assert.equal(jane.status, 'active');
  assert.equal(jane.flights, 2, 'accepted flights only');
  assert.equal(jane.hours, 6);
  assert.equal(jane.discord_id, null);
  assert.deepEqual(Object.keys(jane).sort(),
    ['discord_id', 'flights', 'hours', 'joined', 'location', 'name', 'pilot_id', 'points', 'rank', 'staff', 'status'],
    'no email, password, API key or 2FA fields');
  assert.equal((await (await bot('QFA0001')).json()).pilots[0].staff, true, 'the first account is admin');

  assert.deepEqual((await (await bot('123456789012345678')).json()).pilots.map((p) => p.pilot_id), ['QFA0003'], 'by linked Discord');
  assert.deepEqual((await (await bot('bloggs')).json()).pilots.map((p) => p.pilot_id), ['QFA0003'], 'part of a name, any case');
  assert.deepEqual((await (await bot('100%')).json()).pilots.map((p) => p.pilot_id), ['QFA0002'], '% is a character, not a wildcard');
  assert.deepEqual((await (await bot('_')).json()).pilots, [], '_ is a character, not a wildcard');
  assert.deepEqual((await (await bot('QFA0099')).json()).pilots, []);
  assert.deepEqual((await (await bot('a@x.io')).json()).pilots, [], 'emails are not searched');
  assert.equal((await bot('')).status, 400);
  assert.equal((await bot('x'.repeat(61))).status, 400);
});

const call = (path, key = KEY) => fetch(`http://localhost:3996${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {} });

test('bot linked list: every linked pilot, key required', async () => {
  assert.equal((await call('/api/bot/linked', null)).status, 401);
  assert.deepEqual((await (await call('/api/bot/linked')).json()).pilots,
    [{ pilot_id: 'QFA0003', discord_id: '123456789012345678', suspended: false }]);
});

test('bot top pilots: accepted hours in the window only', async () => {
  assert.equal((await call('/api/bot/top', null)).status, 401);
  const week = await (await call('/api/bot/top')).json();
  assert.equal(week.days, 7);
  assert.deepEqual(week.top.map((t) => [t.pilot_id, t.hours, t.flights]), [['QFA0003', 3, 2], ['QFA0002', 1, 1]], 'pending and old flights left out');
  assert.equal(week.top[0].discord_id, '123456789012345678');
  assert.deepEqual(week.totals, { flights: 3, hours: 4, pilots: 2 });
  const month = await (await call('/api/bot/top?days=31')).json();
  assert.deepEqual(month.top.map((t) => t.pilot_id), ['QFA0002', 'QFA0003']);
  for (const days of ['0', '32', '1.5', 'x']) assert.equal((await call(`/api/bot/top?days=${days}`)).status, 400, days);
});

test('bot live flights: needs the bot key; our ACARS flights with pilot ID and name, nothing private', async () => {
  const live = (key = KEY) => fetch('http://localhost:3996/api/bot/live', { headers: key ? { authorization: `Bearer ${key}` } : {} });
  assert.equal((await live(null)).status, 401);
  assert.equal((await live('x'.repeat(48))).status, 401);
  assert.equal((await get('/api/bot/live')).status, 401, 'not for browsers');
  assert.equal((await fetch('http://localhost:3993/api/bot/live', { headers: { authorization: 'Bearer too-short' } })).status, 404, 'off without a key');

  const db = dbFor(dbName);
  await db.prepare("INSERT INTO positions (user_id, callsign, lat, lon, alt, gs, hdg, dep, arr, updated) VALUES (2, 'QFA12', -35.1, 147.3, 35000, 460, 220, 'YSSY', 'YMML', ?)").run(Date.now());
  await db.prepare("INSERT INTO positions (user_id, callsign, lat, lon, alt, gs, hdg, dep, arr, updated) VALUES (3, 'QFA99', -30, 150, 1000, 100, 0, 'YSSY', 'YBBN', ?)").run(Date.now() - 10 * 60e3); // stale: landed or quit
  db.close();
  const res = await live();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const { flights } = await res.json();
  const ours = flights.filter((f) => f.src === 'ACARS'); // VATSIM / IVAO also appear when their feeds are reachable
  assert.deepEqual(ours, [{ callsign: 'QFA12', dep: 'YSSY', arr: 'YMML', alt: 35000, gs: 460, hdg: 220, lat: -35.1, lon: 147.3,
    src: 'ACARS', pilot_id: 'QFA0002', name: 'Jane 100% Smith' }]);
});
