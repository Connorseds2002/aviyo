// Emails to pilots (welcome, PIREP review and outcome), Flight Operations-only review, the staff structure and hierarchy,
// and the CEO/DCEO-only settings. Inactivity reminders are tested in unit.test.js.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const { ready, form, get, page, api, sid, mailed, notMailed, emailCode, register, setup2fa, apiKey, unlock } = useServer(3987);
let admin, staff, pilot, key;

before(async () => {
  await ready;
  admin = await register('Admin', 'a@x.io'); // QFA0001
  await setup2fa(admin);
});

test('a new pilot gets a welcome email with their pilot ID once their email is confirmed', async () => {
  const cookie = sid(await form('/register', { name: 'Penny Pilot', email: 'p@x.io', password: 'password1', agree: 'on' }));
  const code = await emailCode(cookie, 'p@x.io');
  const subject = await mailed('p@x.io', /(Welcome to vQFA, Penny! Your pilot ID is QFA\d{4})/, () => form('/verify', { code }, cookie));
  assert.equal(subject, 'Welcome to vQFA, Penny! Your pilot ID is QFA0002');
  pilot = cookie;
  key = await apiKey(pilot);
});

test('a pilot who confirms their email with a password-reset link is welcomed too', async () => {
  await form('/register', { name: 'Rita Reset', email: 'r@x.io', password: 'password1', agree: 'on' });
  const token = await mailed('r@x.io', /reset\?token=([a-f0-9]{64})/, () => form('/forgot', { email: 'r@x.io' }));
  assert.match(await mailed('r@x.io', /(Your pilot ID is QFA\d{4})/, () => form('/reset', { token, password: 'password2' })), /QFA0003/);
});

test('review is for Flight Operations only; other staff cannot see it', async () => {
  staff = await register('Harry HR', 'h@x.io'); // QFA0004
  await form('/admin/user', { id: 4, name: 'Harry HR', perm_users: 1, perm_pireps: 1 }, admin);
  await setup2fa(staff);
  const menu = await page('/admin', staff);
  assert.doesNotMatch(menu, /Review rules|to review \(/, 'a pireps tick alone does nothing');
  assert.equal((await get('/admin/review', staff)).status, 403);
  assert.equal((await get('/admin/airspaces', staff)).status, 403);
  assert.equal((await form('/admin/pirep', { id: 1, status: 'accepted' }, staff)).status, 403);
  assert.equal((await get('/admin/staff', staff)).status, 403, 'only admins, CEO and DCEO change the structure');

  // a position in a Flight Operations department (set on the website) gives review
  assert.match(await page('/admin/staff', admin), /Flight Operations/);
  assert.equal((await form('/admin/staff/position', { title: 'Flight Ops Officer', department_id: 2, level: 4, holder: 'QFA0004' }, admin)).status, 303);
  assert.match(await page('/admin', staff), /Review rules/);
  assert.equal((await get('/admin/review', staff)).status, 200);
});

test('PIREP emails: sent for review, then the outcome', async () => {
  const filed = async () => (await api('/api/acars/pirep', key, { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 60 })).json();
  let p;
  await mailed('p@x.io', /(is with our staff for review)/, async () => { p = await filed(); });
  assert.equal(p.status, 'pending');
  const why = await mailed('p@x.io', /(PIREP not accepted: #\d+)/, () => form('/admin/pirep', { id: p.id, status: 'rejected', reason: 'Wrong aircraft' }, staff));
  assert.equal(why, `PIREP not accepted: #${p.id}`);
  // the appeal, by another Flight Ops member (the admin): after the first decision no more emails (the pilot is answered in their ticket)
  assert.equal((await notMailed('p@x.io', () => form('/admin/overturn', { id: p.id, note: 'Checked: fine' }, admin))).status, 303);
  assert.match(await page(`/pirep?id=${p.id}`, pilot), /vQFA staff<\/b>[\s\S]*Accepted<\/span>[\s\S]*Checked: fine/, 'the note is on the flight\'s page');
});

test('PIREP pages: details, comments, the note with a decision in the email, and changing a decision without another email', async () => {
  const { id } = await (await api('/api/acars/pirep', key, { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 60 })).json();
  // Every PIREP list links to the flight's page: the pilot's own, or the admin centre's
  assert.ok((await page('/dashboard', pilot)).includes(`<a href="/pirep?id=${id}">QFA1</a>`));
  assert.ok((await page('/admin', staff)).includes(`<a href="/admin/pirep?id=${id}">QFA1</a>`));
  // The pilot comments; staff see it on the flight's page and on the overview
  assert.equal((await form('/pirep/comment', { id, body: '  ' }, pilot)).status, 400, 'not empty');
  assert.equal((await form('/pirep/comment', { id, body: 'Diverted for weather <b>, see the log.' }, pilot)).status, 303);
  const flight = await page(`/admin/pirep?id=${id}`, staff);
  assert.match(flight, /PIREP #\d+: QFA1 YSSY → YMML[\s\S]*Penny Pilot<\/b>[\s\S]*Diverted for weather &#60;b&#62;, see the log\./, 'named and escaped');
  assert.match(await page('/admin', staff), /Latest comments from pilots[\s\S]*Diverted for weather/);
  // Staff reply; the pilot sees "vQFA staff", not who
  assert.equal((await form('/admin/pirep/comment', { id, body: 'Thanks, checking it now.' }, staff)).status, 303);
  const mine = await page(`/pirep?id=${id}`, pilot);
  assert.match(mine, /<b>vQFA staff<\/b>[\s\S]*Thanks, checking it now\./);
  assert.doesNotMatch(mine, /Harry HR/);
  // Accepted with a note: in the email (with a link to the flight's page) and on the flight's page
  const email = await mailed('p@x.io', /(PIREP accepted[^|]*\|.*)/, () => form('/admin/pirep', { id, status: 'accepted', note: 'Nice diversion handling.', back: 'pirep' }, staff));
  assert.match(email, /Nice diversion handling\./);
  assert.match(email, new RegExp(`/pirep\\?id=${id}`));
  assert.match(await page(`/pirep?id=${id}`, pilot), /Accepted<\/span>[\s\S]*Nice diversion handling\./);
  // Changed to rejected later: a reason is needed, and no email goes out (they could have a ticket open)
  assert.equal((await form('/admin/pirep/change', { id, status: 'rejected' }, staff)).status, 400);
  assert.equal((await notMailed('p@x.io', () => form('/admin/pirep/change', { id, status: 'rejected', note: 'Wrong aircraft for this route.' }, staff))).status, 303);
  const after = await page(`/pirep?id=${id}`, pilot);
  assert.match(after, /Rejected[\s\S]*Why it was rejected<\/th><td>Wrong aircraft for this route\./);
  assert.match(after, /Rejected<\/span>[\s\S]*Wrong aircraft for this route\./, 'and the reason in the comments');
  assert.equal((await form('/admin/pirep/change', { id, status: 'rejected', note: 'again' }, staff)).status, 400, 'only an accepted flight is changed to rejected');
  // Only the pilot comments on their flight, only staff open it in the admin centre
  const other = await register('Olive Other', 'o@x.io');
  assert.equal((await form('/pirep/comment', { id, body: 'Not mine' }, other)).status, 404);
  assert.equal((await get(`/admin/pirep?id=${id}`, other)).status, 403);
  assert.equal((await get(`/admin/pirep?id=${id}`, pilot)).status, 403);
  // The pilot's data export has the comments, without who on staff wrote them
  await unlock(pilot);
  const exported = (await (await get('/account/export', pilot)).json()).pirep_comments.filter((c) => c.pirep_id === id);
  assert.deepEqual(exported.map((c) => [c.staff, c.action, c.body]), [[0, null, 'Diverted for weather <b>, see the log.'], [1, null, 'Thanks, checking it now.'],
    [1, 'accepted', 'Nice diversion handling.'], [1, 'rejected', 'Wrong aircraft for this route.']]);
  assert.ok(exported.every((c) => !('user_id' in c)), 'who on staff wrote them stays private');
});

test('staff hierarchy: positions by level on /staff for members; CEO and DCEO roles only by the owner; nobody changes their own or a higher position', async () => {
  const list = await page('/staff', pilot);
  assert.match(list, /Chief Executive Officer \(CEO\)[^]*Vacant[^]*Flight Ops Officer[^]*Harry HR/);
  assert.equal((await get('/staff')).headers.get('location'), '/login', 'members only');
  assert.equal((await form('/admin/staff/department', { name: 'Training', discord_role_id: 'abc' }, admin)).status, 400);
  assert.equal((await form('/admin/staff/department', { name: 'Training', discord_role_id: '111111111111111111' }, admin)).status, 400, 'not the Pilot role: every pilot would join');
  assert.equal((await form('/admin/ranks', { name: 'Role Test Rank', min_hours: '99999', min_points: '0', discord_role_id: '333333333333333333' }, admin)).status, 303);
  assert.equal((await form('/admin/staff/department', { name: 'Training', discord_role_id: '333333333333333333' }, admin)).status, 400, "not a rank's role");
  // Harry has the "users" permission: they edit ranks, but only the owner picks the Discord role
  const rank = { id: /Role Test Rank[^]*?edit=(\d+)/.exec(await page('/admin/ranks', staff))[1], name: 'Role Test Rank', min_hours: '88888', min_points: '0' };
  assert.equal((await form('/admin/ranks', { ...rank, discord_role_id: '555555555555555555' }, staff)).status, 400);
  assert.equal((await form('/admin/ranks', { ...rank, discord_role_id: '' }, staff)).status, 400);
  assert.equal((await form('/admin/ranks', { name: 'Mine', min_hours: '0', discord_role_id: '555555555555555555' }, staff)).status, 400);
  assert.equal((await form('/admin/ranks', { ...rank, discord_role_id: '333333333333333333', honorary: '1' }, staff)).status, 400, 'honorary decides who gets the role');
  assert.equal((await form('/admin/ranks', { ...rank, discord_role_id: '333333333333333333' }, staff)).status, 303, 'the rest they can change');
  assert.equal((await form('/admin/ranks', { name: 'Second Role Rank', min_hours: '99999', min_points: '0', discord_role_id: '333333333333333333' }, admin)).status, 400, 'one role per rank: another rank already has it');
  assert.equal((await form('/admin/staff/department', { name: 'Training', sort: 5 }, admin)).status, 303);
  assert.match(await page('/admin/staff', admin), /<td>Training<\/td>/);
  assert.equal((await form('/admin/staff/position', { title: 'Boss', level: 1, role: 'ceo', holder: 'QFA0004' }, admin)).status, 400, 'one CEO');
  assert.equal((await form('/admin/staff/position', { title: 'Nobody', level: 1, holder: 'QFA9999' }, admin)).status, 400, 'unknown pilot');

  // with no CEO or DCEO yet, a full admin stands in for settings; once the CEO is named, only they can (and the owner, QFA0001)
  assert.equal((await get('/admin/settings', admin)).status, 200);
  assert.equal((await form('/admin/staff/position', { id: 1, title: 'Chief Executive Officer (CEO)', level: 1, role: 'ceo', holder: 'QFA0004', department_id: 1 }, admin)).status, 303);
  assert.equal((await get('/admin/settings', admin)).status, 200, 'the owner always can');
  assert.match(await page('/admin/settings', staff), /Inactivity reminder emails/);
  assert.equal((await form('/admin/settings', { inactivity_enabled: 1, inactivity_days: 3 }, staff)).status, 400, 'at least 7 days');
  assert.equal((await form('/admin/settings', { inactivity_enabled: 1, inactivity_days: 21 }, staff)).status, 303);
  assert.match(await page('/admin/settings', staff), /value="21"/);
  // only the owner (account 1) hands out the CEO and DCEO roles, even once they're filled (and may take one themselves)
  assert.equal((await form('/admin/staff/position', { id: 1, title: 'CEO', level: 1, role: 'ceo', holder: 'QFA0001' }, admin)).status, 303);
  assert.equal((await form('/admin/staff/position', { id: 1, title: 'Chief Executive Officer (CEO)', level: 1, role: 'ceo', holder: 'QFA0004', department_id: 1 }, admin)).status, 303);
  // a position can have its own Discord role, given to whoever holds it; not a rank's role
  assert.equal((await form('/admin/staff/position', { id: 1, title: 'Chief Executive Officer (CEO)', level: 1, role: 'ceo', holder: 'QFA0004', department_id: 1, discord_role_id: '333333333333333333' }, admin)).status, 400, "not a rank's role");
  assert.equal((await form('/admin/staff/position', { id: 1, title: 'Chief Executive Officer (CEO)', level: 1, role: 'ceo', holder: 'QFA0004', department_id: 1, discord_role_id: '444444444444444444' }, admin)).status, 303);
  assert.match(await page('/admin/staff', admin), /Chief Executive Officer \(CEO\)<\/b>[\s\S]*?Discord role 444444444444444444/);
  assert.equal((await form('/admin/ranks', { name: 'Clash Rank', min_hours: '99999', min_points: '0', discord_role_id: '444444444444444444' }, admin)).status, 400, "a rank can't take a position's role");
  // the CEO (QFA0004, level 1) can't hand out the DCEO role, change their own position, or touch one at their level; below it, yes
  const dceo = { id: 2, title: 'Deputy Chief Executive Officer (DCEO)', level: 2, role: 'dceo', holder: 'QFA0002', department_id: 1 };
  assert.equal((await form('/admin/staff/position', dceo, staff)).status, 400, 'only the owner gives the DCEO role');
  assert.equal((await form('/admin/staff/position', { id: 1, title: 'Boss', level: 1, role: 'ceo', holder: 'QFA0004', department_id: 1 }, staff)).status, 400, 'not their own position');
  assert.equal((await form('/admin/staff/position', { title: 'Co-boss', level: 1 }, staff)).status, 400, 'not a position at their level or above');
  assert.equal((await form('/admin/staff/position', { title: 'Events Lead', level: 3, holder: 'QFA0003' }, staff)).status, 303, 'below them: fine');
  assert.equal((await form('/admin/staff/position', { title: 'Me too', level: 6, holder: 'QFA0004' }, staff)).status, 400, "can't put themselves in a position");
  // a DCEO with no other staff permission must still turn on 2FA, and sees the Admin link
  assert.equal((await form('/admin/staff/position', dceo, admin)).status, 303);
  assert.equal((await get('/admin/settings', pilot)).headers.get('location'), '/2fa/setup');
  await setup2fa(pilot);
  assert.match(await page('/dashboard', pilot), /<a href="\/admin">Admin<\/a>/);
  assert.equal((await get('/admin/settings', pilot)).status, 200);
  assert.equal((await form('/2fa/off', { code: '000000' }, pilot)).status, 400, 'the DCEO must keep 2FA on');
  // a staff member with only the Pilots permission can't suspend or reset the DCEO
  const hr = await register('Hilda HR', 'hr@x.io'); // QFA0005
  await form('/admin/user', { id: 5, name: 'Hilda HR', perm_users: 1 }, admin);
  await setup2fa(hr);
  assert.equal((await form('/admin/user', { id: 2, name: 'Penny Pilot', suspended: 1 }, hr)).status, 403);
  // a second full admin (not the owner) can't lock out the owner, another admin, the CEO or the DCEO, or change departments and staff roles
  const second = await register('Second Admin', 'sa@x.io'); // QFA0007
  assert.equal((await form('/admin/user', { id: 7, name: 'Second Admin', admin: 1 }, admin)).status, 303);
  await setup2fa(second);
  assert.equal((await form('/admin/user', { id: 1, name: 'Admin', suspended: 1 }, second)).status, 403, 'not the owner');
  assert.equal((await form('/admin/user', { id: 4, name: 'Harry HR', suspended: 1 }, second)).status, 403, 'not the CEO');
  assert.equal((await form('/admin/user', { id: 2, name: 'Penny Pilot', suspended: 1 }, second)).status, 403, 'not the DCEO');
  assert.equal((await form('/admin/staff/department', { name: 'Shadow Ops', flight_ops: 1 }, second)).status, 400, 'departments: owner only');
  assert.equal((await form('/admin/staff/department/delete', { id: 2 }, second)).status, 400);
  assert.match(await page('/admin/staff', admin), /Flight Operations/, 'still there');
  assert.equal((await form('/admin/user', { id: 6, name: 'Olive Other', admin: 1 }, second)).status, 303);
  assert.doesNotMatch(await page('/admin/users?q=qfa0006', admin), /<td>admin<\/td>/, 'only the owner makes full admins');
});
