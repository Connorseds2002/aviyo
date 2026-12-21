// FIR codes -> centre points (core/fir.js). The VATSpy file is faked here, so this needs no network and no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firCentre, centresOf, resetFirCache } from '../core/fir.js';

const geojson = { features: [
  { properties: { id: 'EGTT', label_lat: '52.5', label_lon: '-1.25' } },
  { properties: { id: 'EGTT', label_lat: '10', label_lon: '10' } }, // a second area with the same id: the first stays
  { properties: { id: 'BAD', label_lat: 'x', label_lon: '1' } },
] };
const fetchOk = async () => ({ ok: true, json: async () => geojson });

test('centres: the first area of an id, numbers only', () => {
  const m = centresOf(geojson);
  assert.deepEqual(m.get('EGTT'), { lat: 52.5, lon: -1.25 });
  assert.equal(m.has('BAD'), false);
});

test('an FIR code gives its centre, in any case; an unknown code says what to do instead', async () => {
  resetFirCache();
  assert.deepEqual(await firCentre('egtt', fetchOk), { lat: 52.5, lon: -1.25 });
  await assert.rejects(firCentre('YBBB', fetchOk), /latitude and longitude/);
});

test('when the data cannot be fetched, the message says so', async () => {
  resetFirCache();
  await assert.rejects(firCentre('EGTT', async () => ({ ok: false, status: 503 })), /Could not look up FIRs/);
  resetFirCache();
});
