// Website tests: the pages pilots and staff use, logins (email codes, 2FA, passkeys, resets), admin, backups, policies.
// Boots the real server on its own port and temp database. JSON APIs are in api.test.js, pure logic in unit.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import mysql from 'mysql2/promise';
import { codeAt, stepNow } from '../core/totp.js';
import { createTestDb, dropTestDb, TEST_DB, useServer } from './helpers.js';

const { base, dir, dbName, form, get, page, jpost, sid, mailed, emailCode, register, setup2fa, apiKey, unlock } = useServer(3999, { RANK_CACHE_MS: '0' }); // no rank cache, so tests that change ranks in the database see it at once
// Reads and writes this test's database directly, the way staff would in phpMyAdmin.
const sqlDb = async (sql, params = []) => {
  const c = await mysql.createConnection({ ...TEST_DB(), database: dbName, ssl: { rejectUnauthorized: false } });
  try { return (await c.query(sql, params))[0]; } finally { await c.end(); }
};
// The same site as it runs live, at an https:// address behind the host's proxy. An https site must have SENDMAIL
// (core/mail.js); nothing is emailed in the tests that use this one.
const live = useServer(3997, { BASE_URL: 'https://crew.test', SENDMAIL: '/bin/true' });
let admin;

test('pilots, claims, tours and staff', async () => {
  admin = await register('Admin', 'a@x.io');
  assert.equal((await get('/dashboard', admin)).headers.get('location'), '/2fa/setup', 'first account is admin: 2FA forced');
  await setup2fa(admin);
  const pilot = await register('<script>alert(1)</script>', 'p@x.io');
  const staff = await register('Staff', 's@x.io');

  // access control
  assert.equal((await get('/admin', pilot)).status, 403);
  assert.equal((await get('/dashboard')).status, 303);
  assert.equal((await form('/login', { email: 'p@x.io', password: 'wrong' })).status, 200); // re-renders with error, no cookie

  // admin gives Staff only the pireps + users permissions
  assert.equal((await form('/admin/user', { id: 3, name: 'Staff', email: 's@x.io', perm_users: 1 }, admin)).status, 303);
  // reviewing flights comes with a Flight Operations position, not a permission
  assert.equal((await form('/admin/staff/position', { title: 'Flight Ops Officer', department_id: 2, level: 4, holder: 'QFA0003' }, admin)).status, 303);
  assert.equal((await get('/admin', staff)).headers.get('location'), '/2fa/setup', 'new staff must turn on 2FA first');
  await setup2fa(staff);
  assert.equal((await get('/admin', staff)).status, 200);
  assert.equal((await get('/admin/routes', staff)).status, 403);
  assert.equal((await form('/admin/user', { id: 1, name: 'Hacked', email: 'evil@x.io', password: 'takeover1' }, staff)).status, 403, 'staff cannot edit admin');

  // admin sets up airports, fleet, routes, tours, events
  await form('/admin/airports', { icao: 'yssy', name: 'Sydney', hub: 1 }, admin);
  await form('/admin/fleet', { type: 'B738', reg: 'VH-VXA' }, admin);
  assert.equal((await form('/admin/fleet', { type: 'B738', reg: 'VH-VXA' }, admin)).status, 400, 'duplicate rego');
  assert.equal((await form('/admin/routes', { flight: 'qfa1', dep: 'yssy', arr: 'ymml', aircraft: 'b738' }, admin)).status, 303);
  assert.equal((await form('/admin/routes', { flight: 'QFA2', dep: 'SYD', arr: 'YMML', aircraft: 'B738' }, admin)).status, 400);
  await form('/admin/routes', { id: 1, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', aircraft: 'B738' }, admin); // edit in place
  await form('/admin/tours', { name: 'East Coast', legs: 'YSSY-YMML\nYMML-YBBN' }, admin);
  await form('/admin/events', { name: 'Fly-in', starts: '2099-01-01T10:00', dep: 'YSSY' }, admin);
  assert.match(await page('/routes'), /QFA1[\s\S]*Sydney/);
  assert.match(await page('/events'), /Fly-in[\s\S]*2099-01-01 10:00Z/);
  await form('/admin/events', { name: 'Shuttle', starts: '2099-01-02T10:00', dep: 'YSSY', arr: 'YMML' }, admin);
  assert.match(await page('/events'), /Shuttle[\s\S]*Log in to book QFA1/, 'an event on a timetabled route can be booked');
  assert.match(await page('/events', pilot), /Book QFA1/);

  // partners: staff with the partners permission add them; visitors see only the shown ones
  assert.equal((await form('/admin/partners', { name: 'Nope' }, staff)).status, 403);
  await form('/admin/partners', { name: 'Sim Club', link: 'https://simclub.example', description: 'Friendly group flights' }, admin);
  await form('/admin/partners', { name: 'Old Pal' }, admin);
  await form('/admin/partners/toggle', { id: 2 }, admin); // hide
  const partners = await page('/partners');
  assert.match(partners, /href="https:\/\/simclub\.example"[^>]*>Sim Club[\s\S]*Friendly group flights/);
  assert.ok(!partners.includes('Old Pal'), 'hidden partners are left out');

  await form('/book', { route_id: 1 }, pilot);
  const dash = await page('/dashboard', pilot);
  assert.ok(!dash.includes('<script>alert'), 'pilot name must be escaped');
  assert.ok(dash.includes('&#60;script&#62;alert(1)'), 'and shown as plain text');
  assert.match(dash, /dispatch\.simbrief\.com\/options\/custom\?airline=QFA&#38;fltnum=1&#38;orig=YSSY/);

  // the first tour leg, claimed by hand
  await form('/claim', { flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 85, proof: 'https://imgur.com/w' }, pilot);

  // manual claim needs proof
  assert.equal((await form('/claim', { flight: 'QFA9', dep: 'YMML', arr: 'YBBN', flight_time_min: 120 }, pilot)).status, 400);
  assert.equal((await form('/claim', { flight: 'QFA9', dep: 'YMML', arr: 'YBBN', flight_time_min: 120, proof: 'https://imgur.com/x' }, pilot)).status, 303);

  // staff with pireps permission reviews both
  assert.match(await page('/admin', staff), /to review \(2\)[\s\S]*proof/);
  await form('/admin/pirep', { id: 1, status: 'accepted' }, staff);
  await form('/admin/pirep', { id: 2, status: 'accepted' }, staff);
  assert.match(await page('/dashboard', pilot), /st-accepted/);
  assert.match(await page('/tours', pilot), /Completed!/);

  // ranks (Admin > Ranks, users permission) and the members' leaderboard
  assert.equal((await form('/admin/ranks', { name: 'First Officer', min_hours: 1, discord_role_id: 'abc' }, staff)).status, 400, 'role IDs are digits');
  assert.equal((await form('/admin/ranks', { name: 'First Officer', min_hours: 1, discord_role_id: '111111111111111111' }, staff)).status, 400, 'the Pilot role: the bot would hand it to every pilot');
  assert.equal((await form('/admin/ranks', { name: 'First Officer', min_hours: 1 }, staff)).status, 303);
  const captain = { name: 'Captain', min_hours: 100, min_points: 500, discord_role_id: '123456789012345678' };
  assert.equal((await form('/admin/ranks', captain, staff)).status, 400, "only the owner sets a rank's Discord role");
  assert.equal((await form('/admin/ranks', captain, admin)).status, 303);
  assert.match(await page('/admin/ranks', staff), /First Officer[\s\S]*Captain[\s\S]*123456789012345678/);
  assert.match(await page('/dashboard', pilot), /<b>First Officer<\/b> · 3\.4 hours and 34 points[\s\S]*Next rank: Captain in 96\.6 more hours \(at 100 hours \/ 500 points\)/);
  assert.match(await page('/admin/user?id=2', staff), /Rank First Officer/);
  await form('/admin/ranks', { name: 'Staff Team', min_hours: 0, honorary: '1' }, staff);
  assert.match(await page('/admin/ranks', staff), /First Officer[\s\S]*Captain[\s\S]*Staff Team/, 'honorary ranks listed last');
  assert.equal((await get('/leaderboard')).headers.get('location'), '/login');
  assert.match(await page('/leaderboard', staff), /Hours this month[\s\S]*QFA0002<\/td><td>&#60;script&#62;alert\(1\)&#60;\/script&#62;<\/td><td>[^<]*<\/td><td>3\.4<\/td><td>34/);
  assert.match(await page('/leaderboard', pilot), /QFA0002<\/td><td>&#60;script&#62;alert\(1\)&#60;\/script&#62;<\/td><td>[^<]*<\/td><td>3\.4/, 'a member sees their own name');

  // staff suspends the pilot: they're logged out (the ACARS side is in api.test.js)
  await form('/admin/user', { id: 2, name: 'Pilot', email: 'p@x.io', suspended: 1 }, staff);
  assert.equal((await get('/dashboard', pilot)).status, 303);
});

test('security: login throttle and anti-framing headers', async () => {
  assert.equal((await get('/routes')).headers.get('x-frame-options'), 'DENY');
  await register('Victim', 'v@x.io');
  for (let i = 0; i < 10; i++) await form('/login', { email: 'v@x.io', password: 'guess' + i });
  // even the right password is refused while locked
  assert.match(await (await form('/login', { email: 'v@x.io', password: 'password1' })).text(), /Too many wrong passwords/);
  assert.equal((await form('/login', { email: 'a@x.io', password: 'password1' })).status, 303, 'other accounts unaffected');
});

test('backups: daily copy on start, download for full admins only', async () => {
  assert.equal(readdirSync(join(dir, 'backups')).filter((f) => f.endsWith('.sql')).length, 1, 'backup taken at start');
  assert.ok(!readdirSync(join(dir, 'backups')).includes('unfinished.part'), 'renamed once complete');
  assert.match(await page('/admin', admin), /Download a backup now/);
  const liveKey = await apiKey(admin);
  const file = await get('/admin/backup', admin);
  const text = Buffer.from(await file.arrayBuffer()).toString();
  assert.match(text, /^SET FOREIGN_KEY_CHECKS = 0;/, 'a copy of the database as SQL');
  assert.doesNotMatch(text, /INSERT INTO `(sessions|app_logins|app_connect|login_failures)`/, 'backup holds no live sessions or logins');
  assert.ok(!text.includes(createHash('sha256').update(liveKey).digest('hex')), 'backup holds no live ACARS keys');
  assert.match(text, /INSERT INTO `users`/);
  // the copy restores: into a new database it gives back the pilots
  const restored = `${dbName}_restore`;
  await createTestDb(restored);
  const c = await mysql.createConnection({ ...TEST_DB(), database: restored, multipleStatements: true, ssl: { rejectUnauthorized: false } });
  try {
    await c.query(text);
    const [[{ n }]] = await c.query('SELECT COUNT(*) AS n FROM users');
    assert.ok(n > 0, 'the pilots come back');
  } finally {
    await c.end();
    await dropTestDb(restored);
  }
  const staffer = await register('Backup Staff', 'bs@x.io');
  assert.equal((await get('/admin/backup', staffer)).status, 403);
});

test('a join or log-in that fails shows the name and email again, never the password', async () => {
  const joining = await (await form('/register', { name: 'Typo Name', email: 'typo@x.io', password: 'short', agree: 'on' })).text();
  assert.match(joining, /value="Typo Name"/, 'the name is kept');
  assert.match(joining, /value="typo@x\.io"/, 'the email is kept');
  assert.doesNotMatch(joining, /value="short"/, 'the password is not shown back');
  assert.match(await (await form('/login', { email: 'p@x.io', password: 'wrong' })).text(), /value="p@x\.io"/, 'log in keeps the email');
});

test('a profile save that fails keeps what was typed, and saves nothing', async () => {
  const cookie = await register('Keeps Typing', 'typing@x.io');
  const failed = await form('/profile', { name: 'Typed Name', email: 'typing2@x.io', current_password: 'wrong1234',
    vatsim: '1234567', ivao: '', simbrief: 'TYPEDUSER' }, cookie);
  const body = await failed.text();
  assert.equal(failed.status, 400);
  assert.match(body, /To change your email, enter your current password\./);
  for (const value of ['Typed Name', 'typing2@x.io', '1234567', 'TYPEDUSER']) assert.ok(body.includes(`value="${value}"`), `${value} is shown again`);
  assert.ok(!body.includes('wrong1234'), 'the password is never shown back');
  assert.match(await page('/dashboard', cookie), /Welcome, Keeps Typing/, 'nothing was saved');

  // An email another pilot already uses: refused, and the name sent with it is not saved either.
  const taken = await form('/profile', { name: 'Half Saved', email: 'p@x.io', current_password: 'password1' }, cookie);
  assert.match(await taken.text(), /already used by another pilot/);
  assert.ok(!(await page('/dashboard', cookie)).includes('Half Saved'), 'a refused email change saves nothing, not even the name');
});

test('a claim that does not save keeps what was typed and says why', async () => {
  const cookie = await register('Claims', 'claims@x.io');
  const missing = await form('/claim', { flight: 'QFA55', dep: 'YSSY', arr: 'YMML', flight_time_min: '80', aircraft: 'B738' }, cookie);
  const body = await missing.text();
  assert.equal(missing.status, 400);
  assert.match(body, /A proof link is required for claims/);
  assert.match(body, /value="QFA55"/, 'the flight is kept');
  assert.match(body, /<details open>/, 'the claim form stays open');
});

test('every page has a skip link to the main content (keyboard users skip the menu)', async () => {
  for (const path of ['/', '/login', '/register', '/privacy', '/terms']) {
    const body = await page(path);
    assert.match(body, /<body><a class="skip" href="#main">Skip to content<\/a><header>/, `${path}: skip link comes first`);
    assert.match(body, /<main id="main" tabindex="-1">/, `${path}: where the link goes`);
  }
});

test('policies, consent on join, and deleting your own account', async () => {
  assert.match(await page('/privacy'), /Privacy policy[\s\S]*Cloudflare Turnstile/);
  assert.match(await page('/terms'), /not affiliated/);
  assert.match(await page('/routes'), /href="\/privacy"/, 'footer links on every page');
  assert.match(await (await form('/register', { name: 'NoAgree', email: 'na@x.io', password: 'password1' })).text(), /agree to the terms/);

  assert.doesNotMatch(await page('/map'), /cdnjs.cloudflare.com/, 'map code loads only after "Show map"');

  const leaver = await register('Leaver', 'leave@x.io');
  assert.doesNotMatch(await page('/dashboard', leaver), /I agree to the terms/, 'agreed at join, no banner');
  assert.equal((await get('/account/export', leaver)).status, 400, 'the export needs account settings opened first');
  await unlock(leaver);
  const mine = await (await get('/account/export', leaver)).json();
  assert.equal(mine.profile.email, 'leave@x.io');
  assert.ok(mine.profile.terms_accepted > 0 && !('pass' in mine.profile), 'consent recorded, no password hash');
  assert.ok(!('totp_secret' in mine.profile) && !('email_code' in mine.profile), 'no login secrets in the export');
  await sqlDb("UPDATE sessions SET unlocked = NULL WHERE user_id = (SELECT id FROM users WHERE email = 'leave@x.io')");
  assert.equal((await form('/account/delete', {}, leaver)).status, 400, 'deleting needs the password first');
  assert.equal((await form('/account', { password: 'wrong-one' }, leaver)).status, 400, 'a wrong password does not open account settings');
  assert.equal((await form('/account', { password: 'password1' }, leaver)).status, 303);
  assert.match(await page('/account', leaver), /Delete my account/);
  assert.equal((await form('/account/delete', {}, leaver)).status, 303);
  assert.equal((await get('/dashboard', leaver)).status, 303, 'session gone');
  assert.equal((await form('/login', { email: 'leave@x.io', password: 'password1' })).status, 200, 'account gone');

  await unlock(admin);
  assert.equal((await form('/account/delete', {}, admin)).status, 400, 'last admin cannot delete themselves');
});

test('login steps: email code, 2FA app code, email change', async () => {
  // a new account can't use the site until the emailed code is entered
  const c = sid(await form('/register', { name: 'New', email: 'n@x.io', password: 'password1', agree: 'on' }));
  assert.equal((await get('/dashboard', c)).headers.get('location'), '/verify');
  const code = await emailCode(c, 'n@x.io');
  assert.match(await (await form('/verify', { code: code === '000000' ? '111111' : '000000' }, c)).text(), /code is wrong/);
  await form('/verify', { code }, c);
  assert.equal((await get('/dashboard', c)).status, 200, 'pilots: 2FA optional');

  // pilot turns 2FA on; next login asks for the app code, and a used code is refused
  assert.equal((await get('/2fa/setup', c)).headers.get('location'), '/account', 'turning 2FA on by choice needs account settings opened first');
  assert.equal((await form('/2fa/setup', { secret: 'A'.repeat(32), code: '000000' }, c)).headers.get('location'), '/account');
  const secret = await setup2fa(c);
  const used = codeAt(secret, stepNow());
  const again = sid(await form('/login', { email: 'n@x.io', password: 'password1' }));
  assert.equal((await get('/dashboard', again)).headers.get('location'), '/verify');
  assert.match(await (await form('/verify', { code: used }, again)).text(), /already used/);
  await form('/verify', { code: codeAt(secret, stepNow() + 1) }, again);
  assert.equal((await get('/dashboard', again)).status, 200);
  assert.equal((await get('/dashboard', c)).status, 200, 'the session that turned 2FA on stays logged in');

  // changing email sends them back to confirm the new address
  assert.match(await (await form('/profile', { name: 'New', email: 'thief@x.io' }, again)).text(), /current password/, 'a session alone cannot change the email');
  assert.match(await (await form('/profile', { name: 'New', email: 'thief@x.io', current_password: 'wrong1234' }, again)).text(), /current password/);
  assert.match(await (await form('/profile', { name: 'New', email: 'n2@x.io', current_password: 'password1' }, again)).text(), /open account settings first/, '2FA on: the password alone is not enough');
  assert.equal((await form('/profile', { name: 'New', email: 'n2@x.io', current_password: 'password1' }, c)).status, 303, 'account settings are open in this one');
  assert.equal((await get('/dashboard', again)).headers.get('location'), '/verify');
  await form('/verify', { code: await emailCode(again, 'n2@x.io') }, again);
  assert.equal((await get('/dashboard', again)).status, 200);

  assert.equal((await form('/register/oauth', { token: 'nope', name: 'X', email: 'x@x.io', agree: 'on' })).status, 400, 'OAuth sign-up needs a real token');
  assert.match(await (await form('/register', { name: 'Many', email: 'a@evil.io,b@x.io', password: 'password1', agree: 'on' })).text(),
    /valid email/, 'one address only, so sendmail cannot be used to mail many people');
});

test("staff can only send a reset link or clear someone else's 2FA", async () => {
  const id = /\/admin\/user\?id=(\d+)/.exec(await page('/admin/users?q=n2@x.io', admin))[1];

  // staff can't set a password or change someone else's email: those fields are ignored
  await form('/admin/user', { id, name: 'New', email: 'evil@x.io', password: 'staffpicked1' }, admin);
  assert.equal((await form('/login', { email: 'n2@x.io', password: 'staffpicked1' })).status, 200, 'password unchanged');
  assert.match(await page(`/admin/user?id=${id}`, admin), /Email: n2@x\.io/);

  // they send a reset link; the pilot picks the password; the link works once
  const token = await mailed('n2@x.io', /reset\?token=([a-f0-9]{64})/, () => form('/admin/user/reset', { id }, admin));
  assert.match(await page(`/reset?token=${token}`), /New password/);
  assert.match(await (await form('/reset', { token, password: 'mychoice1' })).text(), /Password changed/);
  assert.match(await (await form('/reset', { token, password: 'again1234' })).text(), /expired or was already used/);
  const back = sid(await form('/login', { email: 'n2@x.io', password: 'mychoice1' }));
  assert.equal((await get('/dashboard', back)).headers.get('location'), '/verify', 'a reset does not skip 2FA');

  // an admin can't clear their own 2FA, but can clear a pilot's
  await form('/admin/user', { id: 1, name: 'Admin', email: 'a@x.io', reset_2fa: 1 }, admin);
  await unlock(admin);
  assert.match(await page('/account', admin), /Staff accounts must keep 2FA on/);
  await form('/admin/user', { id, name: 'New', reset_2fa: 1 }, admin);
  const after = sid(await form('/login', { email: 'n2@x.io', password: 'mychoice1' }));
  assert.equal((await get('/dashboard', after)).status, 200, '2FA cleared');
  assert.equal((await form('/admin/user/reset', { id: 1 }, admin)).status, 400, 'own password: use Forgot password');

  assert.match(await (await form('/forgot', { email: 'nobody@x.io' })).text(), /If that email has an account/);
});

test('staff cannot review their own flights, except the owner (QFA0001) and the only reviewer', async () => {
  // a Flight Operations reviewer who isn't the owner claims a flight: not in their queue, and they can't accept it
  const rev = await register('Rex Reviewer', 'rex@x.io');
  const revId = (await sqlDb("SELECT id FROM users WHERE email = 'rex@x.io'"))[0].id;
  await form('/admin/staff/position', { title: 'Reviewer', department_id: 2, level: 4, holder: `QFA${String(revId).padStart(4, '0')}` }, admin);
  await setup2fa(rev);
  await form('/claim', { flight: 'QFA7', dep: 'YMML', arr: 'YSSY', flight_time_min: 90, proof: 'https://imgur.com/y' }, rev);
  const [queue, mine] = (await page('/admin', rev)).split('Your own flights waiting for review');
  assert.doesNotMatch(queue, /QFA7/, 'not in their review queue');
  assert.match(mine ?? '', /^ \(1\)[\s\S]*another Flight Operations reviewer decides these[\s\S]*QFA7/, 'but listed apart, so the "to review" count adds up');
  assert.doesNotMatch(mine, /value="accepted"/, 'with no Accept button');
  assert.match(mine, /Who can: [\s\S]*\(owner\)[\s\S]*>Staff<\/a> \(holds a Flight Operations position\)/, 'and says who the other reviewers are, and why');
  const own = (await sqlDb("SELECT id FROM pireps WHERE flight = 'QFA7' AND user_id = ?", [revId]))[0];
  assert.equal((await form('/admin/pirep', { id: own.id, status: 'accepted' }, rev)).status, 400);
  // Staff outside Flight Operations are told why they see a count but no flights.
  const usersOnly = await register('Users Admin', 'ua@x.io');
  await sqlDb("UPDATE users SET perms = 'users' WHERE email = 'ua@x.io'");
  await setup2fa(usersOnly);
  assert.match(await page('/admin', usersOnly), /waiting for review\. Reviewing flights is for Flight Operations staff/);
  // The owner may decide their own flights, and change their own decisions, even with other reviewers about
  await form('/claim', { flight: 'QFA8', dep: 'YMML', arr: 'YSSY', flight_time_min: 90, proof: 'https://imgur.com/o' }, admin);
  const ownerFlight = (await sqlDb("SELECT id FROM pireps WHERE flight = 'QFA8' AND user_id = 1"))[0];
  assert.match(await page('/admin', admin), /You&#39;re the owner|You're the owner/);
  assert.equal((await form('/admin/pirep', { id: ownerFlight.id, status: 'rejected', reason: 'Test claim' }, admin)).status, 303);
  assert.equal((await form('/admin/overturn', { id: ownerFlight.id, note: 'Second look' }, admin)).status, 303);
  assert.equal((await form('/admin/pirep/change', { id: ownerFlight.id, status: 'rejected', note: 'Test claim after all' }, admin)).status, 303);
  // ...and only the owner changes the owner's account
  assert.equal((await form('/admin/user', { id: 1, name: 'Hacked' }, usersOnly)).status, 403);
  // The only reviewer (nobody else, not even the owner, about) decides their own flights too
  const others = (await sqlDb('SELECT id FROM users WHERE id != ? AND suspended = 0', [revId])).map((u) => u.id);
  await sqlDb('UPDATE users SET suspended = 1 WHERE id IN (?)', [others]);
  try {
    assert.match(await page('/admin', rev), /You(&#39;|')re the only flight reviewer[\s\S]*QFA7/);
    assert.equal((await form('/admin/pirep', { id: own.id, status: 'rejected', reason: 'Test claim' }, rev)).status, 303);
    assert.equal((await form('/admin/overturn', { id: own.id, note: 'Second look: fine.' }, rev)).status, 303, 'even an appeal of their own rejection');
    assert.equal((await form('/admin/pirep/change', { id: own.id, status: 'rejected', note: 'Test claim after all' }, rev)).status, 303);
  } finally { await sqlDb('UPDATE users SET suspended = 0 WHERE id IN (?)', [others]); }
  assert.equal((await form('/admin/overturn', { id: own.id, note: 'Not alone now' }, rev)).status, 400, 'with other reviewers back, the usual rules');
});

test('error log page: search by code, full admins only', async () => {
  assert.match(await page('/admin/errors?code=abc123', admin), /No error with that code/);
  const staffer = sid(await form('/login', { email: 's@x.io', password: 'password1' }));
  assert.notEqual((await get('/admin/errors', staffer)).status, 200);
});

test('passkeys: add one, log in with it (counts as 2FA), replays and forgeries refused', async () => {
  const { generateKeyPairSync, createHash, sign } = await import('node:crypto');
  const sha = (d) => createHash('sha256').update(d).digest();
  // A pretend phone: what navigator.credentials would send, signed with its own key.
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  let counter = 0;
  const answer = (type, challenge, key = privateKey) => {
    const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge, origin: base }));
    const authData = Buffer.concat([sha('localhost'), Buffer.from([0x05]), Buffer.alloc(4)]); // site hash, user present+verified, counter
    authData.writeUInt32BE(++counter, 33);
    return { clientDataJSON: clientDataJSON.toString('base64url'), authenticatorData: authData.toString('base64url'),
      signature: sign('sha256', Buffer.concat([authData, sha(clientDataJSON)]), key).toString('base64url') };
  };

  // a pilot with 2FA on adds a passkey
  const pilot = await register('Passkey Pilot', 'pk@x.io');
  await setup2fa(pilot);
  await sqlDb('UPDATE sessions SET unlocked = NULL WHERE user_id = (SELECT id FROM users WHERE email = ?)', ['pk@x.io']); // locked again: setting 2FA up unlocked it
  assert.equal((await jpost('/api/passkey/add-options', {}, pilot)).status, 400, 'adding a passkey needs account settings opened first');
  await unlock(pilot);
  const add = await (await jpost('/api/passkey/add-options', {}, pilot)).json();
  assert.equal((await jpost('/api/passkey/add', { id: 'cred-1-abcdefghijkl', alg: -7, name: 'Phone',
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), ...answer('webauthn.create', add.challenge) }, pilot)).status, 200);
  await unlock(pilot);
  assert.match(await page('/account', pilot), /<b>Phone<\/b>/);

  // logging in with it skips the 2FA app code
  const { challenge } = await (await jpost('/api/passkey/login-options', {})).json();
  const signed = { id: 'cred-1-abcdefghijkl', ...answer('webauthn.get', challenge) };
  const res = await jpost('/api/passkey/login', signed);
  assert.equal(res.status, 200);
  assert.equal((await get('/dashboard', sid(res))).status, 200, 'passkey login counts as two-factor');

  assert.match(await (await jpost('/api/passkey/login', signed)).text(), /took too long/, 'the same answer cannot be used twice');
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const c2 = (await (await jpost('/api/passkey/login-options', {})).json()).challenge;
  assert.equal((await jpost('/api/passkey/login', { id: 'cred-1-abcdefghijkl', ...answer('webauthn.get', c2, other) })).status, 400, 'wrong key refused');
});

test('Content Security Policy: only listed scripts run, and no page has inline script for it to block', async () => {
  const res = await get('/routes');
  const csp = res.headers.get('content-security-policy');
  const scriptSrc = /script-src ([^;]+)/.exec(csp)[1];
  assert.match(scriptSrc, /^'self' /);
  assert.doesNotMatch(scriptSrc, /unsafe-inline|unsafe-eval|\*/, 'no inline or eval-ed code, no wildcards');
  for (const rule of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"]) assert.ok(csp.includes(rule), rule);
  assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
  assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(res.headers.get('strict-transport-security'), null, 'no HSTS for a plain-http address (local testing)');

  // Every outside file the browser scripts load is allowed by its exact address: a CDN version bump must update server.js too.
  for (const file of ['web/assets/map.js', 'web/assets/book.js']) {
    for (const [url] of readFileSync(file, 'utf8').matchAll(/https:\/\/[^'"`\s]+/g)) {
      assert.ok(csp.includes(url.includes('{') ? new URL(url.split('{')[0]).origin : url), `${file}: ${url} is allowed by the CSP`);
    }
  }

  // No inline <script>, onclick="..." or javascript: link anywhere: as a visitor, mid-login, as a pilot and as an admin.
  const pilot = await register('CSP Pilot', 'csp@x.io');
  await unlock(pilot);
  const halfway = sid(await form('/register', { name: 'Halfway', email: 'halfway@x.io', password: 'password1', agree: 'on' }));
  const admin_ = ['routes', 'fleet', 'airports', 'tours', 'events', 'airspaces', 'ranks', 'partners'].map((key) => `/admin/${key}`);
  const visits = [
    [null, ['/', '/map', '/routes', '/tours', '/events', '/partners', '/acars', '/login', '/register', '/forgot', '/reset?token=x',
      '/privacy', '/terms', '/no-such-page']],
    [halfway, ['/verify']],
    [pilot, ['/dashboard', '/book', '/leaderboard', '/acars/connect', '/account', '/2fa/setup']], // 2FA setup and account settings need the unlock
    [admin, ['/admin', '/admin/users', '/admin/user?id=1', '/admin/review', '/admin/errors', ...admin_]],
  ];
  for (const [cookie, paths] of visits) {
    for (const path of paths) {
      const html = await page(path, cookie);
      assert.match(html, /<script src="\/site.js" defer><\/script>/, `${path}: shared script`);
      assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/i, `${path}: inline <script>`);
      assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=/i, `${path}: inline event handler`);
      assert.doesNotMatch(html, /javascript:/i, `${path}: javascript: link`);
    }
  }

  // What used to be inline now lives in /site.js: "are you sure?" prompts and the 2FA QR code.
  await unlock(pilot);
  const dash = await page('/account', pilot);
  assert.match(dash, /action="\/account\/delete"\s+class="inline" data-confirm="Delete your account/);
  assert.doesNotMatch(dash, /id="apikey"/, 'the API key is never shown on the dashboard: only once, when it is made');
  assert.match(await page('/2fa/setup', pilot), /id="qr" data-link="otpauth:\/\/[\s\S]*<script src="\/qrcode.js"><\/script>/);
  const js = await get('/site.js');
  assert.equal(js.headers.get('content-type'), 'text/javascript');
  assert.match(await js.text(), /dataset\?\.confirm[\s\S]*data-back[\s\S]*createSvgTag/);
});

test('CSRF: forms sent from another website are refused, the login form included', async () => {
  const post = (path, from, cookie) => fetch(base + path, { method: 'POST', redirect: 'manual',
    body: new URLSearchParams({ email: 'a@x.io', password: 'password1' }),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': from, ...(cookie && { cookie }) } });
  assert.equal((await post('/login', 'cross-site')).status, 403, 'another site logging the visitor into an account it chose');
  assert.equal((await post('/logout', 'same-site', admin)).status, 403, 'a neighbouring subdomain counts as another website');
  assert.equal((await get('/dashboard', admin)).status, 200, 'still logged in');
  assert.equal((await post('/login', 'same-origin')).status, 303, "the site's own forms work");
  assert.equal((await fetch(`${base}/routes`, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 200, 'links from other sites still open pages');
});

test('sessions: the database keeps only a hash of the login cookie', async () => {
  const cookie = await register('Hash Check', 'hash@x.io');
  const token = cookie.slice('sid='.length);
  const stored = (await sqlDb('SELECT token FROM sessions')).map((r) => r.token);
  assert.ok(!stored.includes(token), 'a copy of the database is no way in');
  assert.ok(stored.includes(createHash('sha256').update(token).digest('hex')));
  assert.equal((await get('/dashboard', cookie)).status, 200);
  await form('/logout', {}, cookie);
  assert.equal((await get('/dashboard', cookie)).status, 303, 'logging out still ends it');
});

test('staff change their own email on the dashboard (current password needed), not in the admin panel', async () => {
  assert.doesNotMatch(await page('/admin/user?id=1', admin), /name="email"/);
  assert.equal((await form('/admin/user', { id: 1, name: 'Admin', email: 'stolen@x.io' }, admin)).status, 400, 'refused for your own account');
  assert.equal((await sqlDb('SELECT email FROM users WHERE id = 1'))[0].email, 'a@x.io', 'the email is unchanged');
  assert.equal((await get('/dashboard', admin)).status, 200, 'no new address waiting to be confirmed');
});

test('https site: http visitors are sent to https, browsers are told to stay there, cookies are https-only', async () => {
  const viaProxy = (path, proto) => fetch(live.base + path, { redirect: 'manual', headers: { 'x-forwarded-proto': proto } });
  const plain = await viaProxy('/routes?q=YSSY', 'http');
  assert.equal(plain.status, 308);
  assert.equal(plain.headers.get('location'), 'https://crew.test/routes?q=YSSY');
  assert.equal((await viaProxy('//evil.example/x', 'http')).headers.get('location'), 'https://crew.test/x', 'only ever to our own address');
  const secure = await viaProxy('/routes', 'https');
  assert.equal(secure.status, 200);
  assert.equal(secure.headers.get('strict-transport-security'), 'max-age=31536000');
  // Secure from BASE_URL alone, even when the proxy doesn't say the request was https
  const joined = await live.form('/register', { name: 'Live', email: 'live@x.io', password: 'password1', agree: 'on' });
  assert.match(joined.headers.get('set-cookie'), /^sid=[a-f0-9]{64}; .*; Secure$/);
});

test('password checks per network: a stream of made-up emails cannot keep the server hashing', async () => {
  const from = (ip, path, data) => fetch(base + path, { method: 'POST', redirect: 'manual', body: new URLSearchParams(data),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip } }).then((r) => r.text());
  const busy = /Too many attempts from your network/;
  // each login is counted against its network, whatever the email
  assert.match(await from('198.51.100.8', '/login', { email: 'made-up-1@x.io', password: 'password1' }), /Wrong email or password/);
  assert.equal((await sqlDb("SELECT count FROM login_failures WHERE email = 'hash:198.51.100.8'"))[0].count, 1);
  // a network that has used its budget (100 in 15 minutes) is refused before any hashing: log in, join and reset alike
  await sqlDb('REPLACE INTO login_failures (email, count, `until`) VALUES (?, 100, ?)', ['hash:198.51.100.7', Date.now() + 60e3]);
  assert.match(await from('198.51.100.7', '/login', { email: 'made-up-2@x.io', password: 'password1' }), busy);
  assert.match(await from('198.51.100.7', '/register', { name: 'Bot', email: 'bot@x.io', password: 'password1', agree: 'on' }), busy);
  assert.match(await from('198.51.100.7', '/reset', { token: 'a'.repeat(64), password: 'password1' }), busy);
  assert.match(await from('198.51.100.9', '/login', { email: 'a@x.io', password: 'wrong-one' }), /Wrong email or password/, 'other networks unaffected');
});

test('overview: shows when a backup was last downloaded, and warns when none has been', async () => {
  await sqlDb("DELETE FROM settings WHERE `key` = 'backup_downloaded'");
  assert.match(await page('/admin', admin), /No copy has been downloaded yet/);
  assert.equal((await get('/admin/backup', admin)).status, 200);
  const text = await page('/admin', admin);
  assert.match(text, /Last downloaded \d{4}-\d\d-\d\d/);
  assert.doesNotMatch(text, /No copy has been downloaded yet/);
});

test('live map: two layers, network traffic and ACARS, each with its own tick box and list', async () => {
  const text = await page('/map', admin);
  for (const id of ['show-net', 'show-acars', 'flights-net', 'flights-acars']) assert.match(text, new RegExp(`id="${id}"`), id);
  assert.match(text, /Network traffic/);
  assert.match(text, /Pilots flying with vQFA ACARS/);
});

test('staff cannot change their own account in the admin panel, only from their dashboard', async () => {
  const me = (await sqlDb('SELECT id, name FROM users WHERE email = ?', ['a@x.io']))[0] ?? (await sqlDb('SELECT id, name FROM users ORDER BY id LIMIT 1'))[0];
  const text = await page(`/admin/user?id=${me.id}`, admin);
  assert.match(text, /Staff can't change their own details/);
  assert.doesNotMatch(text, /Save pilot/, 'no save button on your own record');
  assert.equal((await form('/admin/user', { id: me.id, name: 'Renamed Myself' }, admin)).status, 400);
  assert.equal((await sqlDb('SELECT name FROM users WHERE id = ?', [me.id]))[0].name, me.name, 'nothing changed');
});

test('profile: statistics, logbook and a page for each flight, only ever your own', async () => {
  const other = (await sqlDb('SELECT id FROM users WHERE id != 1 ORDER BY id LIMIT 1'))[0].id;
  const add = async (user, flight, status, extra = {}) => (await sqlDb(
    'INSERT INTO pireps (user_id, flight, dep, arr, aircraft, flight_time_min, landing_rate, network, status, created, points, review_reasons) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    [user, flight, 'YSSY', 'YMML', 'B738', 90, -180, 'VATSIM', status, Date.now(), 12, extra.reasons ?? null])).insertId;
  const mine = await add(1, 'QFA901', 'accepted', { reasons: 'Landing -720 fpm' });
  await add(1, 'QFA902', 'pending');
  const theirs = await add(other, 'QFA777', 'accepted');
  const text = await page('/profile', admin);
  assert.match(text, /Statistics/);
  assert.match(text, /Flight centre/);
  assert.match(text, /B738/);
  assert.match(text, /YSSY–YMML/);
  assert.match(await page('/logbook', admin), /QFA901/);
  assert.doesNotMatch(await page('/logbook', admin), /QFA777/, 'another pilot\'s flight is not in your logbook');
  const detail = await page(`/pirep?id=${mine}`, admin);
  assert.match(detail, /Sent to staff review: Landing -720 fpm/);
  assert.match(detail, /Filed at/);
  assert.match(detail, /Route tags/);
  assert.equal((await get(`/pirep?id=${theirs}`, admin)).status, 404, 'not another pilot\'s flight');
  assert.equal((await fetch(`${base}/profile`, { redirect: 'manual' })).status, 303, 'login needed');
});

test('scores page: explains statuses and what causes review, with no limits or numbers from the rules', async () => {
  const text = await page('/scores', admin);
  for (const word of ['Accepted', 'In review', 'Rejected', 'Needs a reply', 'Processing', 'landing bonus']) assert.match(text, new RegExp(word), word);
  assert.doesNotMatch(text, /\b(600|1\.5|300 seconds)\b|fpm/, 'no thresholds are given away');
  assert.equal((await fetch(`${base}/scores`, { redirect: 'manual' })).status, 303, 'login needed');
});

test('Discord nickname: only the pilot chooses it on their profile, once Discord is linked; the site default is the CEO/DCEO\'s', async () => {
  const nickPilot = await register('Nina Nick', 'nn@x.io');
  assert.doesNotMatch(await page('/profile', nickPilot), /Discord nickname/, 'not until Discord is linked');
  await sqlDb("UPDATE users SET discord_id = '998877665544332211' WHERE email = 'nn@x.io'");
  const profile = await page('/profile', nickPilot);
  assert.match(profile, /Discord nickname[\s\S]*Default \(set by the airline\)[\s\S]*Nina Nick - QFA\d{4}[\s\S]*Nina - QFA\d{4}/);
  assert.doesNotMatch(profile, /First name and staff position/, 'the staff option is only for position holders');
  assert.equal((await form('/profile/preferences', { ofp_format: 'summary', discord_nick: 'first' }, nickPilot)).status, 303);
  assert.equal((await sqlDb("SELECT discord_nick FROM users WHERE email = 'nn@x.io'"))[0].discord_nick, 'first');
  assert.equal((await form('/profile/preferences', { ofp_format: 'summary', discord_nick: 'full' }, nickPilot)).status, 400, 'one change a minute (each one calls Discord)');
  assert.equal((await sqlDb("SELECT discord_nick FROM users WHERE email = 'nn@x.io'"))[0].discord_nick, 'first');
  // TEMPORARY, for testing: full admins can set it on the pilot's admin page too
  const nnId = (await sqlDb("SELECT id FROM users WHERE email = 'nn@x.io'"))[0].id;
  assert.match(await page(`/admin/user?id=${nnId}`, admin), /Discord nickname \(temporary, for testing\)/);
  assert.equal((await form('/admin/user', { id: nnId, name: 'Nina Nick', discord_nick: 'full' }, admin)).status, 303);
  assert.equal((await sqlDb("SELECT discord_nick FROM users WHERE email = 'nn@x.io'"))[0].discord_nick, 'full');
  assert.match(await page('/admin/settings', admin), /Discord nicknames[\s\S]*Staff: first name and staff position/);
  assert.equal((await form('/admin/settings', { inactivity_days: 30, jumpseat: 'bases', nicknames: 'staff' }, admin)).status, 303);
  assert.equal((await sqlDb("SELECT value FROM settings WHERE `key` = 'staff_nicknames'"))[0].value, '1');
  await form('/admin/settings', { inactivity_days: 30, jumpseat: 'bases', nicknames: 'pilot' }, admin);
});

test('honorary rank: staff get it automatically, can switch it off, the earned rank is never replaced for pilots', async () => {
  await sqlDb('DELETE FROM ranks');
  await sqlDb("INSERT INTO ranks (name, min_hours, min_points, honorary) VALUES ('Cadet', 0, 0, 0), ('Staff Team', 0, 0, 1)");
  await sqlDb('UPDATE users SET show_honorary = 1 WHERE id = 1');
  const headerOf = async (path) => (await page(path, admin)).match(/<summary>[\s\S]*?<\/summary>/)[0];
  assert.match(await headerOf('/profile'), /Staff Team/, 'staff see the honorary rank in the header');
  assert.match(await headerOf('/profile'), /QFA0001/, 'and their pilot ID');
  assert.match(await page('/leaderboard', admin), /Staff Team/, 'and on the leaderboard');
  assert.equal((await form('/profile/honorary', { show: '0' }, admin)).status, 303);
  const off = await headerOf('/profile');
  assert.match(off, /Cadet/, 'switched off: the earned rank');
  assert.doesNotMatch(off, /Staff Team/);
  assert.doesNotMatch(await page('/leaderboard', admin), /Staff Team/);
  // The leaderboard finds staff in batches: another pilot with an admin permission shows the honorary rank, one without does not.
  const staffer = (await sqlDb("SELECT id, perms FROM users WHERE id = 3"))[0];
  await sqlDb('UPDATE users SET suspended = 0, show_honorary = 1 WHERE id = 3');
  await sqlDb("INSERT INTO pireps (user_id, flight, dep, arr, flight_time_min, network, status, created, points) VALUES (3, 'QFA303', 'YSSY', 'YMML', 60, 'VATSIM', 'accepted', ?, 10)", [Date.now()]);
  await sqlDb("UPDATE users SET perms = 'routes' WHERE id = 3");
  assert.match(await page('/leaderboard', admin), /QFA0003<\/td><td>[^<]*<\/td><td>Staff Team</, 'a pilot with a staff permission shows the honorary rank');
  await sqlDb('UPDATE users SET suspended = 0, show_honorary = 1 WHERE id = 2'); // a pilot with accepted flights and no staff role
  assert.match(await page('/leaderboard', admin), /QFA0002<\/td><td>[^<]*<\/td><td>(?!Staff Team)[^<]*</, 'and a pilot without one does not');
  await sqlDb("UPDATE users SET perms = 'pireps' WHERE id = 2"); // 'pireps' without Flight Operations is not a working permission
  assert.match(await page('/leaderboard', admin), /QFA0002<\/td><td>[^<]*<\/td><td>(?!Staff Team)[^<]*</, 'only pireps, not in Flight Operations: not staff');
  await sqlDb('UPDATE users SET perms = NULL WHERE id = 2');
  await sqlDb('UPDATE users SET perms = ? WHERE id = 3', [staffer.perms]);
});

test('profile: preferences, holidays, network request, route map, account settings gate', async () => {
  const c = await register('Prefs Pilot', 'prefs@x.io');
  assert.match(await page('/profile', c), /Destination map[\s\S]*Preferences[\s\S]*Use imperial units[\s\S]*Holidays[\s\S]*0<\/b> of 75 days used/);
  // The destination map: a real world map (same-origin outline), the routes from the pilot's airport in red
  const routes = await sqlDb("SELECT DISTINCT dep, arr FROM routes WHERE active = 1");
  const codes = [...new Set(routes.flatMap((r) => [r.dep, r.arr]))];
  for (const [i, code] of codes.entries()) await sqlDb('INSERT IGNORE INTO places (icao, name, lat, lon) VALUES (?, ?, ?, ?)', [code, code, -30 + i * 3, 140 + i * 4]);
  if (routes.length) {
    await sqlDb("UPDATE users SET location = ? WHERE email = 'prefs@x.io'", [routes[0].dep]);
    const map = await page('/profile', c);
    assert.match(map, /<svg class="route-map"[\s\S]*href="\/world\.svg"[\s\S]*class="mine" d="M[\s\S]*Blue: the routes from/);
  }
  const world = await get('/world.svg');
  assert.equal(world.headers.get('content-type'), 'image/svg+xml');
  assert.doesNotMatch(await page('/dashboard', c), /Generate new key|Delete my account|Add a passkey/, 'the sensitive cards moved to account settings');
  assert.equal((await form('/profile/preferences', { imperial: '1', pref_network: 'IVAO', ofp_format: 'full' }, c)).status, 303);
  const row = (await sqlDb("SELECT imperial, pref_network, ofp_format FROM users WHERE email = 'prefs@x.io'"))[0];
  assert.deepEqual({ ...row }, { imperial: 1, pref_network: 'IVAO', ofp_format: 'full' });
  await form('/profile/preferences', { pref_network: 'Nonsense' }, c);
  assert.equal((await sqlDb("SELECT pref_network FROM users WHERE email = 'prefs@x.io'"))[0].pref_network, null, 'only the listed networks are kept');
  // holidays: 75 days a year, no more, and only your own can be cancelled
  assert.equal((await form('/profile/holiday', { starts: '2031-03-01', days: '70' }, c)).status, 303);
  assert.equal((await form('/profile/holiday', { starts: '2031-06-01', days: '6' }, c)).status, 400, '76 days in 2031 is too many');
  assert.equal((await form('/profile/holiday', { starts: 'soon', days: '3' }, c)).status, 400);
  assert.equal((await form('/profile/holiday', { starts: '2031-06-01', days: '5' }, c)).status, 303);
  const other = await register('Other Pilot', 'other@x.io');
  const id = (await sqlDb('SELECT id FROM holidays ORDER BY id LIMIT 1'))[0].id;
  await form('/profile/holiday/delete', { id }, other);
  assert.equal((await sqlDb('SELECT COUNT(*) n FROM holidays'))[0].n, 2, "someone else cannot cancel your holiday");
  await form('/profile/holiday/delete', { id }, c);
  assert.equal((await sqlDb('SELECT COUNT(*) n FROM holidays'))[0].n, 1);
  // two requests sent at once: the 75-day limit still holds (only one of the two 40-day holidays can be booked)
  const [r1, r2] = await Promise.all([form('/profile/holiday', { starts: '2033-01-01', days: '40' }, c), form('/profile/holiday', { starts: '2033-03-01', days: '40' }, c)]);
  assert.deepEqual([r1.status, r2.status].sort(), [303, 400], 'the limit holds when two requests race');
  assert.equal(Number((await sqlDb("SELECT COALESCE(SUM(days),0) n FROM holidays WHERE user_id = (SELECT id FROM users WHERE email = 'prefs@x.io') AND YEAR(starts) = 2033"))[0].n), 40);
  // asking for a missing network
  assert.equal((await form('/profile/network-request', { network: 'PilotEdge' }, c)).status, 303);
  await form('/profile/network-request', { network: 'PilotEdge' }, c);
  assert.equal((await sqlDb('SELECT COUNT(*) n FROM network_requests'))[0].n, 1, 'asking twice is one request');
  // account settings are locked until the password is typed again
  assert.match(await page('/account', c), /Enter your password[\s\S]*Open account settings/);
  assert.doesNotMatch(await page('/account', c), /Generate new key/);
  assert.equal((await form('/account', { password: 'password1' }, c)).status, 303);
  assert.match(await page('/account', c), /Generate new key[\s\S]*Delete my account/);
  const exported = await (await get('/account/export', c)).json();
  assert.ok(exported.holidays.some((h) => h.starts === '2031-06-01' && h.days === 5), 'the export includes holidays');
  assert.ok(exported.network_requests.some((n) => n.network === 'PilotEdge'), 'and network requests');
  assert.equal((await form('/passkeys/delete', { id: 'x' }, other)).status, 400, 'passkeys: also locked');
  // deleting the account removes its network requests too
  await unlock(c);
  assert.equal((await form('/account/delete', {}, c)).status, 303);
  assert.equal((await sqlDb("SELECT COUNT(*) n FROM network_requests WHERE network = 'PilotEdge'"))[0].n, 0, 'the request goes with the account');
});

test('resources: airport and aircraft pages', async () => {
  const a = await register('Resource Admin', 'ra@x.io');
  await sqlDb("INSERT IGNORE INTO airports (icao, name, country, hub) VALUES ('YSSY', 'Sydney', 'Australia', 1), ('YPAD', 'Adelaide', 'Australia', 0)");
  await sqlDb("INSERT INTO routes (flight, dep, arr, aircraft) VALUES ('QFA801', 'YSSY', 'YPAD', 'B738')");
  await sqlDb("INSERT INTO aircraft (type, reg, name, simbrief) VALUES ('B738', 'VH-ZZA', 'Ruby', 'https://www.simbrief.com/x'), ('B738', 'VH-ZZB', NULL, NULL)");
  assert.match(await page('/airport'), /YSSY[\s\S]*Sydney[\s\S]*hub/);
  const ap = await page('/airport?icao=ypad');
  assert.match(ap, /Adelaide[\s\S]*QFA801[\s\S]*from <a href="\/airport\?icao=YSSY">YSSY[\s\S]*metar-taf\.com\/YPAD/);
  assert.match(ap, /IVAO feed isn't available right now|Nobody is online at this airport on IVAO|Online on IVAO now/, 'the ATC card says one of its three states, never a blank');
  const ac = await page('/aircraft');
  assert.match(ac, /B738[\s\S]*VH-ZZA[\s\S]*Ruby[\s\S]*SimBrief profile[\s\S]*VH-ZZB/);
  await sqlDb("INSERT INTO aircraft (type, reg, name, simbrief) VALUES ('A330', 'VH-ZZC', NULL, 'PROFILE-42')");
  assert.match(await page('/aircraft'), /VH-ZZC[\s\S]*SimBrief: PROFILE-42/, 'a plain SimBrief ID shows as text and does not break the page');
  assert.equal((await get('/aircraft')).status, 200);
  assert.match(await page('/resources'), /href="\/airport"[\s\S]*href="\/aircraft"/);
  assert.ok(a);
});
