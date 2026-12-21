// The admin table pages: the Routes form suggests the fleet's aircraft types, and saving a rank still works once its
// change (clearing every pilot's rank) is awaited before the redirect.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { useServer, dbFor } from './helpers.js';

const { base, ready, form, page, register, setup2fa, dbName } = useServer(4033);
let admin;

before(async () => {
  await ready;
  admin = await register('Admin', 'a@x.io');
  await setup2fa(admin); // the first account is admin, and staff must use 2FA
  await form('/admin/fleet', { type: 'B738', reg: 'VH-VXA' }, admin);
  await register('Pilot', 'p@x.io');
});

test("the Routes form suggests the fleet's aircraft types", async () => {
  assert.match(await page('/admin/routes', admin), /<datalist id="types"><option value="B738"><\/datalist>/);
});

test('saving a rank clears the pilots\' ranks, then redirects back to the list', async () => {
  await form('/admin/ranks', { name: 'First Officer', min_hours: '50', min_points: '0', discord_role_id: '' }, admin);
  const db = dbFor(dbName);
  const rank = await db.prepare('SELECT id FROM ranks WHERE name = ?').get('First Officer');
  const pilot = await db.prepare('SELECT id FROM users WHERE email = ?').get('p@x.io');
  await db.prepare('UPDATE users SET rank_id = ? WHERE id = ?').run(rank.id, pilot.id);
  const res = await form('/admin/ranks', { id: rank.id, name: 'First Officer', min_hours: '60', min_points: '0', discord_role_id: '' }, admin);
  assert.equal(res.headers.get('location'), '/admin/ranks');
  assert.equal((await db.prepare('SELECT rank_id FROM users WHERE id = ?').get(pilot.id)).rank_id, null);
});

test('several routes at once: one per line, every line checked first, the arrival can repeat', async () => {
  const db = dbFor(dbName);
  const bad = await form('/admin/routes/bulk', { lines: 'QFA1 YSSY YPAD B738\nQFA2 YMML YPAD, B738\nQFA3 Y YPAD B738' }, admin);
  assert.equal(bad.status, 400, 'a bad line refuses the whole box');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM routes').get()).n, 0, 'nothing saved from a box with a bad line');
  const ok = await form('/admin/routes/bulk', { lines: 'QFA1 YSSY YPAD B738\nQFA2 YMML YPAD, B738\n\nQFA3 YBBN YPAD B738' }, admin);
  assert.equal(ok.headers.get('location'), '/admin/routes');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM routes WHERE arr = ?').get('YPAD')).n, 3, 'three routes into Adelaide');
});

test('routes list in flight-number order: QFA2 before QFA19', async () => {
  assert.equal((await form('/admin/routes/bulk', { lines: 'QFA20 YSSY YMML B738\nQFA19 YSSY YBBN B738' }, admin)).status, 303);
  const text = await page('/admin/routes', admin);
  const at = (f) => text.indexOf(`>${f}<`);
  assert.ok(at('QFA2') > -1 && at('QFA2') < at('QFA19') && at('QFA19') < at('QFA20'), 'numeric order, not text order');
});

test('several aircraft of one type at once: the type once, then a registration per line', async () => {
  const db = dbFor(dbName);
  assert.equal((await form('/admin/fleet/bulk', { type: 'B738', lines: 'VH-VYA, Ruby\nVH-VYB' }, admin)).status, 303);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM aircraft WHERE type = ?').get('B738')).n, 3, 'the existing VH-VXA plus two');
  assert.equal((await form('/admin/fleet/bulk', { type: 'B738', lines: 'VH-VYA' }, admin)).status, 400, 'a registration already in the list is refused');
});

test('several airports at once: names may have spaces, a duplicate in the list adds nothing', async () => {
  const db = dbFor(dbName);
  await form('/admin/airports', { icao: 'YSSY', name: 'Sydney' }, admin);
  assert.equal((await form('/admin/airports/bulk', { lines: 'YPAD, Adelaide, Australia\nYPPH, Perth Airport\nYSSY, Sydney, Australia' }, admin)).status, 400, 'YSSY already exists');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM airports WHERE icao = ?').get('YPAD')).n, 0);
  assert.equal((await form('/admin/airports/bulk', { lines: 'YPAD, Adelaide, Australia\nYPPH, Perth Airport', hub: '1' }, admin)).status, 303);
  assert.equal((await db.prepare('SELECT hub FROM airports WHERE icao = ?').get('YPPH')).hub, 1, 'the hub box applies to every line');
});

test('several airports: a blank name is refused, never shifted into the name column', async () => {
  const db = dbFor(dbName);
  assert.equal((await form('/admin/airports/bulk', { lines: 'YPHO, , Australia' }, admin)).status, 400);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM airports WHERE icao = ?').get('YPHO')).n, 0);
});

test('a route can have several aircraft types: stored as a list, a bulk line takes them all', async () => {
  const db = dbFor(dbName);
  await form('/admin/routes', { flight: 'QFA9', dep: 'YSSY', arr: 'YPAD', aircraft: 'b738, a330' }, admin);
  assert.equal((await db.prepare('SELECT aircraft FROM routes WHERE flight = ?').get('QFA9')).aircraft, 'B738,A330');
  assert.equal((await form('/admin/routes', { flight: 'QFA8', dep: 'YSSY', arr: 'YPAD', aircraft: 'B738, TOOLONGX' }, admin)).status, 400);
  assert.equal((await form('/admin/routes/bulk', { lines: 'QFA7 YSSY YBBN B738 A330' }, admin)).status, 303);
  assert.equal((await db.prepare('SELECT aircraft FROM routes WHERE flight = ?').get('QFA7')).aircraft, 'B738,A330');
});

test('airspaces: the centre can be typed, and with neither a centre nor an FIR the save is refused', async () => {
  const db = dbFor(dbName);
  assert.equal((await form('/admin/airspaces', { name: 'Woomera', lat: '-31.2', lon: '136.8', radius_nm: '25' }, admin)).status, 303);
  assert.equal((await db.prepare('SELECT lat FROM airspaces WHERE name = ?').get('Woomera')).lat, -31.2);
  assert.equal((await form('/admin/airspaces', { name: 'Nowhere', radius_nm: '25' }, admin)).status, 400, 'no FIR and no centre');
  assert.equal((await form('/admin/airspaces', { name: 'Half', lat: '-31.2', radius_nm: '25' }, admin)).status, 400, 'a latitude without a longitude');
});

test('NOTAMs: shown only between their start and end, and hidden ones stay hidden', async () => {
  const add = (title, starts, ends = '') => form('/admin/notams', { title, airport: 'YSSY', starts, ends, body: 'Details here' }, admin);
  const day = 86400e3, at = (ms) => new Date(Date.now() + ms).toISOString().slice(0, 16);
  assert.equal((await add('Open ended notice', at(-day))).status, 303);
  assert.equal((await add('Current notice', at(-day), at(day))).status, 303);
  assert.equal((await add('Old notice', at(-3 * day), at(-day))).status, 303);
  assert.equal((await add('Future notice', at(day), at(2 * day))).status, 303);
  assert.equal((await form('/admin/notams', { title: 'Bad airport', airport: 'XX', starts: at(-day) }, admin)).status, 400);
  const text = await page('/notams', admin);
  assert.match(text, /Open ended notice/);
  assert.match(text, /Current notice/);
  assert.doesNotMatch(text, /Old notice/);
  assert.doesNotMatch(text, /Future notice/);
  assert.match(await (await fetch(`${base}/notams`)).text(), /Open ended notice/, 'public: no login needed');
});

test('resources: links grouped by category on a public page; only http(s) links', async () => {
  assert.equal((await form('/admin/resources/bulk', { lines: 'B738 livery, https://example.com/b738, Liveries\nA330 livery, https://example.com/a330, Liveries\nFree scenery, https://example.com/yssy' }, admin)).status, 303);
  assert.equal((await form('/admin/resources', { title: 'Bad', link: 'javascript:alert(1)', category: 'Other' }, admin)).status, 400);
  const text = await (await fetch(`${base}/resources`)).text();
  assert.match(text, /<h2>Liveries<\/h2>/);
  assert.match(text, /<h2>Other<\/h2>/, 'no category becomes Other');
  assert.match(text, /https:\/\/example\.com\/b738/);
  assert.doesNotMatch(text, /javascript:/);
});

test('an honorary rank can have a Discord role (given to staff who show it)', async () => {
  const db = dbFor(dbName);
  assert.equal((await form('/admin/ranks', { name: 'Staff Team', min_hours: '0', min_points: '0', discord_role_id: '123456789012345678', honorary: '1' }, admin)).status, 303);
  const row = await db.prepare("SELECT honorary, discord_role_id FROM ranks WHERE name = 'Staff Team'").get();
  assert.equal(row.honorary, 1);
  assert.equal(row.discord_role_id, '123456789012345678');
});

test("a rank can't use a staff department's Discord role (the rank sync would take the department away)", async () => {
  const db = dbFor(dbName);
  await db.prepare("INSERT INTO departments (name, discord_role_id) VALUES ('Flight Ops Test', '323456789012345678')").run();
  const res = await form('/admin/ranks', { name: 'Dept Role Rank', min_hours: '0', min_points: '0', discord_role_id: '323456789012345678', honorary: '1' }, admin);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /staff department/);
  assert.equal(await db.prepare("SELECT 1 AS x FROM ranks WHERE name = 'Dept Role Rank'").get(), undefined);
});
