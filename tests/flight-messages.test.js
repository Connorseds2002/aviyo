// Messages a pilot sends from ACARS during a flight: only while flying, a few at a time, staff see and reply to them, and the
// pilot sees the reply and the PIREP the messages went with. Also what the wrong people can't do.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const { ready, form, get, page, api, register, setup2fa, apiKey } = useServer(4011);
let admin, pilot, key, bookingId, msgId;

before(async () => {
  await ready;
  admin = await register('Admin', 'a@x.io');
  await setup2fa(admin); // the first account is admin, and staff must use 2FA
  await form('/admin/airports', { icao: 'YSSY', name: 'Sydney', hub: 1 }, admin);
  await form('/admin/airports', { icao: 'YMML', name: 'Melbourne' }, admin);
  await form('/admin/fleet', { type: 'B738', reg: 'VH-VXA' }, admin);
  await form('/admin/routes', { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738' }, admin);
  pilot = await register('Pilot', 'p@x.io');
  await form('/book', { route_id: 1 }, pilot);
  key = await apiKey(pilot);
  bookingId = (await (await api('/api/acars/bookings', key)).json()).bookings[0].id;
});

const send = (body) => api('/api/acars/message', key, body);
const mine = async () => (await (await api('/api/acars/messages', key)).json()).messages;
const fly = () => api('/api/acars/position', key, { callsign: 'QFA1', lat: -33.9, lon: 151.2, alt: 2000, gs: 150, hdg: 90, dep: 'YSSY', arr: 'YMML' });

test('a message is only sent for the flight being flown', async () => {
  assert.equal((await send({ kind: 'go_around', body: 'Go-around' })).status, 400, 'not flying yet');
  assert.equal((await fly()).status, 200);
});

test('a message needs a known kind and 1 to 500 characters; refused ones are not kept', async () => {
  for (const bad of [{ kind: 'hijack', body: 'x' }, { kind: 'other', body: '   ' }, { kind: 'other', body: 'x'.repeat(501) }, { body: 'no kind' }]) {
    assert.equal((await send(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.deepEqual(await mine(), []);
});

test('a pilot message reaches staff, and the pilot sees it with its status', async () => {
  const res = await send({ kind: 'go_around', body: '  Go-around at YMML,\n  turned back  ' });
  assert.equal(res.status, 201);
  msgId = (await res.json()).id;
  const [m] = await mine();
  assert.equal(m.body, 'Go-around at YMML, turned back', 'one line, spaces tidied');
  assert.equal(m.label, 'Go-around');
  assert.equal(m.staff_reply, null);
  assert.equal(m.pirep_id, null);
  assert.match(await page('/admin/messages', admin), /Go-around at YMML, turned back/, 'staff see it on the system');
});

test('only Flight Operations and admins see or answer messages; another pilot sees none of them', async () => {
  assert.equal((await get('/admin/messages', pilot)).status, 403);
  assert.equal((await form('/admin/messages/reply', { id: msgId, reply: 'no' }, pilot)).status, 403);
  const other = await register('Other', 'o@x.io');
  assert.deepEqual((await (await api('/api/acars/messages', await apiKey(other))).json()).messages, []);
});

test('a staff reply goes back to the pilot, in the app and on the dashboard', async () => {
  const res = await form('/admin/messages/reply', { id: msgId, reply: 'Copy. Diversion to YBBN approved.' }, admin);
  assert.equal(res.headers.get('location'), '/admin/messages');
  assert.equal((await mine())[0].staff_reply, 'Copy. Diversion to YBBN approved.');
  assert.match(await page('/dashboard', pilot), /Messages from your flights[\s\S]*Copy\. Diversion to YBBN approved\./);
  assert.equal((await form('/admin/messages/reply', { id: 999999, reply: 'x' }, admin)).status, 404, 'no such message');
});

test('aborting a flight closes its messages, so they never go with a later PIREP', async () => {
  assert.equal((await send({ kind: 'other', body: 'Aborting this attempt' })).status, 201);
  assert.equal((await api('/api/acars/abort', key, {})).status, 200);
  assert.equal((await send({ kind: 'other', body: 'between flights' })).status, 400, 'no flight after aborting');
  assert.equal((await api('/api/acars/flight/start', key, {})).status, 200); // the same route again, straight away
  assert.equal((await fly()).status, 200);
});

test('a pilot can send 10 messages in 15 minutes, then must wait', async () => {
  for (let i = 1; i < 9; i++) assert.equal((await send({ kind: 'other', body: `Note ${i}` })).status, 201); // 2 sent before
  assert.equal((await send({ kind: 'other', body: 'one too many' })).status, 429);
});

test('filing the flight attaches its messages to the PIREP; the pilot sees the number and no more flying', async () => {
  const filed = await api('/api/acars/pirep', key, { booking_id: bookingId, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738',
    flight_time_min: 85, fuel_kg: 4200, landing_rate: -140, landing_lat: -37.67, landing_lon: 144.84 });
  assert.equal(filed.status, 201);
  const { id } = await filed.json();
  const all = await mine();
  assert.equal(all.length, 10);
  assert.deepEqual(all.filter((m) => m.pirep_id === id).map((m) => m.body), [...Array(8)].map((_, i) => `Note ${8 - i}`), 'only this attempt\'s messages');
  assert.ok(all.filter((m) => m.pirep_id === null).every((m) => m.closed), 'the aborted attempt\'s messages stay off it');
  assert.match(await page('/admin/messages', admin), /Flight not filed/);
  assert.equal((await send({ kind: 'other', body: 'after landing' })).status, 400, 'no longer flying');
  assert.match(await page('/dashboard', pilot), new RegExp(`PIREP #${id}`));
});

test('the data export includes the messages, but not which staff member replied', async () => {
  const data = await (await get('/account/export', pilot)).json();
  assert.equal(data.flight_messages.length, 10);
  assert.ok(data.flight_messages.every((m) => !('replied_by' in m)));
});
