import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrivalBriefing, flightLanded, staffAlert } from '../core/messages.js';

test('pilot names and flight numbers can\'t make links, bold text or pings on Discord', () => {
  const evil = '[Staff: verify](https://evil.example) **now** @everyone';
  const landed = flightLanded({ id: 7, flight: 'QFA*1', dep: 'YSSY', arr: 'YMML', flight_time_min: 90, aircraft: 'B738',
    landing_rate: -180, network: 'VATSIM' }, evil).embeds[0];
  assert.equal(landed.title, '🛬 \\[Staff: verify\\](https://evil.example) \\*\\*now\\*\\* @everyone landed QFA\\*1 · YSSY → YMML');
  const alert = staffAlert({ id: 7, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', status: 'pending', review_reasons: 'Landing -720 fpm' }, evil).embeds[0];
  assert.equal(alert.fields[0].value, '\\[Staff: verify\\](https://evil.example) \\*\\*now\\*\\* @everyone');
  assert.equal(alert.description, 'Waits for review: Landing -720 fpm', 'review reasons without markdown characters are unchanged');
  assert.ok(!/(?<!\\)\[/.test(landed.title + alert.fields[0].value), 'every [ is escaped, so no masked link can form');
});

test('arrival briefing identifies landing airport and includes its METAR and TAF', () => {
  const message = arrivalBriefing({
    callsign: 'QFA412', dep: 'KBOS', arr: 'KIAD', etaMinutes: 28, eta: '16:05Z',
    arrMetar: 'METAR KIAD 181520Z 24012KT 9999 SHRA SCT034 13/08 Q0989',
    arrTaf: 'TAF KIAD 181520Z 1818/1918 24010KT 9999 FEW025',
  });
  const [embed] = message.embeds;
  assert.equal(embed.title, '🛬 ARRIVAL WEATHER BRIEFING');
  assert.ok(embed.description.startsWith('**QFA412**  ·  KBOS → **KIAD**\n'), 'callsign, departure and arrival');
  assert.match(embed.fields.find((f) => f.name === 'ESTIMATED ARRIVAL').value, /28 min.*16:05Z/s);
  assert.ok(embed.fields.some((f) => f.name === 'LANDING AIRPORT' && /KIAD/.test(f.value)));
  assert.match(embed.fields.find((f) => f.name === 'LANDING AIRPORT · METAR · KIAD').value, /METAR KIAD/);
  assert.match(embed.fields.find((f) => f.name === 'LANDING AIRPORT · TAF · KIAD').value, /TAF KIAD/);
  assert.match(embed.footer.text, /vQFA Crew Centre/);
});

test('alternate airport is included with METAR only', () => {
  const embed = arrivalBriefing({
    callsign: 'QFA412', dep: 'KBOS', arr: 'KIAD', etaMinutes: 30, eta: '16:05Z',
    arrMetar: null, arrTaf: null, altn: 'KDCA', altnMetar: 'METAR KDCA',
  }).embeds[0];
  const alternate = embed.fields.find((f) => f.name === 'ALTERNATE AIRPORT · METAR · KDCA');
  assert.match(alternate.value, /METAR KDCA/);
  assert.ok(!embed.fields.some((f) => /ALTERNATE.*TAF/.test(f.name)));
});

test('IVAO ATC and ATIS fields only when given, and the ATIS block stays closed inside Discord\'s limit', () => {
  const base = { callsign: 'QFA412', dep: 'YSSY', arr: 'YMML', etaMinutes: 20, eta: '12:00Z', arrMetar: 'METAR YMML', arrTaf: 'TAF YMML' };
  const names = (m) => m.embeds[0].fields.map((f) => f.name);
  assert.ok(!names(arrivalBriefing(base)).some((n) => n.startsWith('IVAO')), 'no ATC: briefing unchanged');
  assert.ok(!names(arrivalBriefing({ ...base, atc: null })).some((n) => n.startsWith('IVAO')));
  const embed = arrivalBriefing({ ...base, atc: { atc: [{ callsign: 'YMML_TWR', position: 'TWR', frequency: '120.500' }],
    atis: { callsign: 'YMML_TWR', revision: null, lines: ['X'.repeat(3000)] } } }).embeds[0];
  assert.equal(embed.fields.find((f) => f.name === 'IVAO ATC ONLINE · YMML').value, 'TWR · **YMML_TWR** · 120.500');
  const atis = embed.fields.find((f) => f.name === 'IVAO ATIS · YMML_TWR').value;
  assert.ok(atis.length <= 1024 && atis.startsWith('```') && atis.endsWith('...```'), 'cut, and still a closed code block');
});
