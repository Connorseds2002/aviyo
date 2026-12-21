// vAMSYS hours and points transfers: a pilot asks on the dashboard, staff approve / ask for a change / reject at Admin > Transfers.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const { ready, form, page, register, setup2fa, mailed, unlock } = useServer(3988);
let admin, pilot;
const proof = 'https://i.imgur.com/vamsys.png';

before(async () => {
  await ready;
  admin = await register('Admin', 'a@x.io');
  await setup2fa(admin);
  pilot = await register('Pilot', 'p@x.io'); // QFA0002
});

test('a pilot asks for vAMSYS hours; staff ask for a change, then approve with corrected numbers', async () => {
  let dash = await page('/dashboard', pilot);
  assert.match(dash, /Bring your hours and points over/);
  assert.match(dash, /0 hours and 0 points from accepted flights\./);

  // bad input: nothing saved, what was typed comes back
  let res = await form('/transfer', { hours: '120', points: '', proof: 'javascript:alert(1)' }, pilot);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Links must start with http/);
  assert.equal((await form('/transfer', { hours: '-1', proof }, pilot)).status, 400);
  assert.equal((await form('/transfer', { hours: '0', points: '0', proof }, pilot)).status, 400);

  res = await form('/transfer', { hours: '120.25', points: '', old_id: 'QFA0123', proof, note: 'Flew since 2023 <b>' }, pilot);
  assert.equal(res.status, 303);
  assert.match(await page('/dashboard', pilot), /Waiting for staff[^]*120\.3 hours and 0 points/);
  assert.equal((await form('/transfer', { hours: '5', proof }, pilot)).status, 400, 'one request at a time');

  let queue = await page('/admin/transfers', admin);
  assert.match(queue, /Asks for <b>120\.3 hours<\/b> and <b>0 points<\/b>/);
  assert.match(queue, /Flew since 2023 &#60;b&#62;/, 'escaped');
  assert.match(await page('/admin', admin), /1 pilot asked for their vAMSYS hours/);
  const id = /name="id" value="(\d+)"/.exec(queue)[1];

  // asking for a change needs a note; the pilot is emailed and sees it, edits and sends again
  assert.equal((await form('/admin/transfers', { id, action: 'changes' }, admin)).status, 400);
  const told = await mailed('p@x.io', /(quick update|Action needed)/, () => form('/admin/transfers', { id, action: 'changes', note: 'Screenshot shows 1200 points too' }, admin));
  assert.equal(told, 'Action needed');
  dash = await page('/dashboard', pilot);
  assert.match(dash, /Needs a change[^]*Screenshot shows 1200 points too[^]*Send again/);
  assert.match(dash, /name="hours"[^>]*value="120\.3"/, 'form keeps what they sent');
  assert.equal((await form('/transfer', { hours: '120.3', points: '1200', proof }, pilot)).status, 303);
  queue = await page('/admin/transfers', admin);
  assert.equal(/name="id" value="(\d+)"/.exec(queue)[1], id, 'same request goes back to pending');

  // approved with corrected hours: counts towards the totals, can't be reviewed twice, no second request
  await mailed('p@x.io', /(vAMSYS hours are now on your vQFA record)/, () => form('/admin/transfers', { id, action: 'approve', hours: '118', points: '1200' }, admin));
  assert.equal((await form('/admin/transfers', { id, action: 'approve', hours: '1', points: '1' }, admin)).status, 400);
  dash = await page('/dashboard', pilot);
  assert.match(dash, /118 hours and 1200 points from accepted flights and your vAMSYS transfer/);
  assert.match(dash, /Approved<\/span> 118 hours and 1200 points/);
  assert.equal((await form('/transfer', { hours: '5', proof }, pilot)).status, 400, 'only one approved transfer');
  assert.match(await page('/admin/user?id=2', admin), /incl\. 118 h \/ 1200 pts/);
  assert.equal((await form('/admin/transfers', { id, action: 'nope' }, admin)).status, 400);

  // taken back: needs a reason, the hours come off, and the pilot can ask again
  assert.equal((await form('/admin/transfers', { id, action: 'reject' }, admin)).status, 400);
  await mailed('p@x.io', /(Hours removed: 118 hrs)/, () => form('/admin/transfers', { id, action: 'reject', note: 'Wrong account' }, admin));
  dash = await page('/dashboard', pilot);
  assert.match(dash, /0 hours and 0 points from accepted flights\./);
  assert.match(dash, /Not approved[^]*Wrong account[^]*Send a new request/);
  assert.equal((await form('/transfer', { hours: '5', proof }, pilot)).status, 303);
});

test('staff cannot review their own request, and pilots cannot open the admin page', async () => {
  assert.equal((await form('/transfer', { hours: '10', proof }, admin)).status, 303);
  const queue = await page('/admin/transfers', admin);
  assert.match(queue, /Your own request: another staff member reviews it/);
  const own = [...queue.matchAll(/name="id" value="(\d+)"/g)].map((m) => m[1]);
  assert.match(await page('/dashboard', admin), /Waiting for staff/);
  // the admin's own request has no form, so its id isn't listed; try the next id directly
  const ownId = String(Math.max(...own.map(Number)) + 1);
  assert.equal((await form('/admin/transfers', { id: ownId, action: 'approve', hours: '10', points: '0' }, admin)).status, 400);
  assert.equal((await page('/admin/transfers', pilot)).includes('vAMSYS transfers'), false);
  assert.equal((await form('/admin/transfers', { id: ownId, action: 'approve', hours: '10', points: '0' }, pilot)).status, 403);
});

test('the export includes transfer requests', async () => {
  await unlock(pilot); // the data download needs account settings opened first
  const data = JSON.parse(await page('/account/export', pilot));
  assert.equal(data.vamsys_transfers.length, 2);
  assert.equal(data.vamsys_transfers[0].status, 'rejected');
});
