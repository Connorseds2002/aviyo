// Partners: an optional logo and discount code, added in Admin > Partners (web/pages/admin/partners.js) and shown on /partners.
// The uploads here are sent the way a browser sends them (FormData), so the form reader in core/lib.js is tested against a real encoder.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const { base, ready, form, get, page, register, setup2fa } = useServer(4012);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(30, 7)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([30, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(20, 1)]);
const file = (data, type = 'image/png', name = 'logo.png') => ({ data, type, name });

let admin, pilot;
before(async () => {
  await ready;
  admin = await register('Admin', 'a@x.io'); // the first account is admin, and staff must use 2FA
  await setup2fa(admin);
  pilot = await register('Pilot', 'p@x.io');
});

// Posts the Add / Edit form with a file in it, as a browser does.
const send = (fields, logo, cookie = admin) => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  if (logo) body.append('logo', new Blob([logo.data], { type: logo.type }), logo.name);
  return fetch(`${base}/admin/partners`, { method: 'POST', redirect: 'manual', headers: { cookie }, body });
};
const logoSrc = (html, name) => new RegExp(`<img class="partner-logo" src="(/partners/image\\?id=\\d+&#38;v=\\d+)" alt="${name} logo"`).exec(html)?.[1].replaceAll('&#38;', '&');
const message = async (res) => /<p>([^<]*)<\/p>/.exec(await res.text())?.[1] ?? '';

test('partners: a logo and a discount code are added, shown, and served', async () => {
  const res = await send({ name: 'Sim Club', link: 'https://simclub.example', description: 'Friendly group flights', discount_code: 'Vqfa10' }, file(PNG));
  assert.equal(res.status, 303);
  const html = await page('/partners');
  const src = logoSrc(html, 'Sim Club');
  assert.ok(src, 'the logo is on the page');
  assert.match(html, /<a href="https:\/\/simclub\.example" rel="noopener" tabindex="-1" aria-hidden="true"><img class="partner-logo"/, 'the logo links to their website');
  assert.match(html, /Discount code: <code data-copy="Vqfa10">Vqfa10<\/code>/, 'the code is shown exactly as typed');
  const picture = await get(src);
  assert.equal(picture.status, 200);
  assert.equal(picture.headers.get('content-type'), 'image/png');
  assert.match(picture.headers.get('cache-control'), /max-age=\d+/);
  assert.ok(Buffer.from(await picture.arrayBuffer()).equals(PNG), 'the picture comes back byte for byte');
  assert.match(await page('/admin/partners', admin), /alt="Logo of Sim Club"[\s\S]*<code>Vqfa10<\/code>/, 'staff see it in the list');
});

test('partners: a partner with no logo and no code shows neither', async () => {
  await send({ name: 'Plain Pal', description: 'Just a name' });
  const card = (await page('/partners')).split('<section class="card partner">').find((c) => c.includes('Plain Pal'));
  assert.ok(card && !card.includes('<img') && !card.includes('Discount code'), 'nothing extra is shown');
});

test('partners: a hidden partner\'s logo is not public, but staff can still see it', async () => {
  await form('/admin/partners/toggle', { id: 1 }, admin); // hide Sim Club
  assert.equal((await get('/partners/image?id=1')).status, 404, 'not for visitors');
  assert.ok(!(await page('/partners')).includes('Sim Club'));
  assert.equal((await get('/admin/partners/image?id=1', admin)).status, 200, 'staff still see it, to put it right');
  assert.equal((await get('/admin/partners/image?id=1')).status, 303, 'a visitor is sent to log in');
  assert.equal((await get('/admin/partners/image?id=1', pilot)).status, 403, 'a pilot without the permission is turned away');
  await form('/admin/partners/toggle', { id: 1 }, admin); // show again
  assert.equal((await get('/partners/image?id=1')).status, 200);
});

test('partners: only PNG, JPEG and WebP pictures of a sensible size are accepted', async () => {
  const svg = file(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml', 'logo.svg');
  assert.match(await message(await send({ name: 'Svg Co' }, svg)), /PNG, JPEG or WebP/);
  assert.match(await message(await send({ name: 'Fake Co' }, file(Buffer.from('not a picture at all'), 'image/png', 'logo.png'))), /PNG, JPEG or WebP/, 'a text file named .png');
  const big = Buffer.concat([PNG, Buffer.alloc(501 * 1024)]);
  assert.match(await message(await send({ name: 'Big Co' }, file(big))), /limit is 500 KB/);
  assert.match(await message(await send({ name: 'Empty Co' }, file(Buffer.alloc(0), 'image/png', 'logo.png'))), /is empty/, 'an empty file is refused, not called a bad picture');
  const admin_ = await page('/admin/partners', admin);
  assert.ok(!/Svg Co|Fake Co|Big Co|Empty Co/.test(admin_), 'nothing is saved when the logo is refused');
  assert.equal((await send({ name: 'Jpeg Co' }, file(JPEG, 'image/jpeg', 'a.jpg'))).status, 303);
  assert.equal((await send({ name: 'Webp Co' }, file(WEBP, 'image/webp', 'a.webp'))).status, 303);
  const html = await page('/partners');
  assert.equal((await get(logoSrc(html, 'Jpeg Co'))).headers.get('content-type'), 'image/jpeg');
  assert.equal((await get(logoSrc(html, 'Webp Co'))).headers.get('content-type'), 'image/webp');
  // The type is read from the file's own bytes, not from what the browser said it was.
  await send({ name: 'Liar Co' }, file(JPEG, 'image/png', 'logo.png'));
  assert.equal((await get(logoSrc(await page('/partners'), 'Liar Co'))).headers.get('content-type'), 'image/jpeg');
});

test('partners: a logo can be replaced, kept, and removed', async () => {
  const before = logoSrc(await page('/partners'), 'Sim Club');
  await send({ id: 1, name: 'Sim Club', link: 'https://simclub.example', description: 'Friendly group flights', discount_code: 'Vqfa10' }, file(JPEG, 'image/jpeg', 'new.jpg'));
  const replaced = logoSrc(await page('/partners'), 'Sim Club');
  assert.notEqual(replaced, before, 'a new logo has a new address, so browsers show it at once');
  assert.equal((await get(replaced)).headers.get('content-type'), 'image/jpeg');
  await send({ id: 1, name: 'Sim Club 2', link: '', description: '', discount_code: '' }); // no file chosen: the logo stays
  const kept = await page('/partners');
  assert.equal(logoSrc(kept, 'Sim Club 2'), replaced);
  assert.ok(!kept.includes('Vqfa10'), 'a blank discount code takes the code away');
  await send({ id: 1, name: 'Sim Club 2', remove_logo: 1 });
  assert.equal(logoSrc(await page('/partners'), 'Sim Club 2'), undefined);
  assert.equal((await get('/partners/image?id=1')).status, 404);
});

test('partners: discount codes are checked, and everything typed is shown as plain text', async () => {
  assert.match(await message(await send({ name: 'Long Co', discount_code: 'X'.repeat(41) })), /at most 40/);
  assert.match(await message(await send({ name: 'Break Co', discount_code: 'AB\nCD' })), /at most 40/, 'no line breaks');
  assert.match(await message(await send({ name: 'Zero Co', discount_code: 'AB​CD' })), /at most 40/, 'no invisible characters');
  await send({ name: 'Evil <b>Co</b>', description: '<script>alert(1)</script>', discount_code: 'A"><b>x</b>' }, file(PNG));
  const html = await page('/partners');
  assert.ok(!html.includes('<b>Co</b>') && !html.includes('<b>x</b>') && !html.includes('<script>alert'), 'typed text is escaped');
  assert.ok(html.includes('&#60;b&#62;x&#60;/b&#62;'), 'and shown as plain text');
});

test('partners: deleting a partner deletes its logo; only staff with the permission can change anything', async () => {
  await send({ name: 'Doomed Co' }, file(PNG));
  const row = (await page('/admin/partners', admin)).split('<tr>').find((r) => r.includes('Doomed Co'));
  const id = Number(/edit=(\d+)/.exec(row)[1]);
  assert.equal((await get(`/admin/partners/image?id=${id}`, admin)).status, 200);
  assert.equal((await send({ name: 'Nope' }, file(PNG), pilot)).status, 403, 'a pilot cannot upload');
  assert.equal((await form('/admin/partners/delete', { id }, pilot)).status, 403);
  await form('/admin/partners/delete', { id }, admin);
  assert.equal((await get(`/admin/partners/image?id=${id}`, admin)).status, 404);
  await send({ name: 'Newcomer Co' }); // takes the number that was just freed: it must not inherit the old logo
  assert.equal((await get(`/admin/partners/image?id=${id}`, admin)).status, 404, 'the logo left with its partner');
  assert.equal((await send({ id: 9999, name: 'Ghost' })).status, 404, 'editing a partner that is not there');
});
