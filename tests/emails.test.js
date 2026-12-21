// Designed emails (core/emails.js): every status renders, typed text is escaped, and the plain-text version says the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transferEmail } from '../core/emails.js';

const base = { id: 7, name: 'Joe <b>Bloggs</b>', hours: 120.3, points: 1200, approved_hours: 118, approved_points: 1200 };

test('transfer emails: one per outcome, escaped, with a plain-text twin', () => {
  for (const status of ['approved', 'changes', 'rejected']) {
    const e = transferEmail({ ...base, status, staff_note: 'Use the <script>x</script> screenshot\nthanks' });
    assert.match(e.html, /^<!doctype html>/);
    assert.ok(!e.html.includes('<script>') && !e.html.includes('<b>Bloggs'), `${status}: typed text escaped`);
    assert.match(e.html, /QFA-TR0007/);
    assert.match(e.text, /QFA-TR0007/);
    assert.match(e.text, /Use the <script>x<\/script> screenshot/, 'plain text keeps the note as typed');
    assert.doesNotMatch(e.subject, /[^\x20-\x7e]/, 'subject is plain ASCII (no header encoding needed)');
  }
  assert.match(transferEmail({ ...base, status: 'approved' }).html, /118 hrs/);
  const back = transferEmail({ ...base, status: 'rejected', revoked: true, staff_note: 'x' });
  assert.match(back.subject, /taken back/);
  assert.match(back.text, /Hours removed: 118 hrs/);
  assert.doesNotMatch(back.text, /not affected and you can keep flying as normal\. You can send a new request[^]*Requested/);
  assert.doesNotMatch(transferEmail({ ...base, status: 'approved', staff_note: null }).text, /A note from staff/, 'no empty note box');
});

test('welcome, PIREP and inactivity emails: escaped, plain-text twin, ASCII subjects', async () => {
  const { welcomeEmail, pirepReviewEmail, pirepOutcomeEmail, inactivityEmail } = await import('../core/emails.js');
  const u = { name: '<img src=x> Joe', created: 0 }, p = { id: 9, flight: 'QFA1', dep: 'YSSY', arr: 'YMML', flight_time_min: 75, aircraft: '<b>B738', landing_rate: -150, points: 17 };
  const all = [welcomeEmail(u, 'QFA0009'), pirepReviewEmail(p, u.name), pirepOutcomeEmail({ ...p, status: 'accepted' }, u.name),
    pirepOutcomeEmail({ ...p, status: 'rejected', reject_reason: 'Bad <i>' }, u.name), pirepOutcomeEmail({ ...p, status: 'accepted' }, u.name, { appeal: true, note: 'ok' }),
    inactivityEmail({ ...u, last_flight: null }, 'QFA0009', 30)];
  for (const e of all) {
    assert.ok(!/<img src=x|<b>B738|<i>/.test(e.html), e.subject);
    assert.doesNotMatch(e.subject, /[^\x20-\x7e]/);
    assert.ok(e.text.includes('Blue skies'));
  }
  assert.match(all[0].subject, /QFA0009/);
  assert.match(all[0].html, /QFA0009/);
  assert.match(all[3].text, /Reason: Bad <i>/);
  assert.match(all[2].text, /1h 15m/);
});

test('mail subjects: names with accents are encoded, line breaks removed', async () => {
  const { encodeSubject } = await import('../core/mail.js');
  assert.equal(encodeSubject('Welcome to vQFA, Joe!'), 'Welcome to vQFA, Joe!');
  assert.equal(encodeSubject('Welcome, Zoë'), `=?UTF-8?B?${Buffer.from('Welcome, Zoë').toString('base64')}?=`);
  assert.equal(encodeSubject('Hi\r\nBcc: x@y.z'), 'Hi Bcc: x@y.z');
  const long = `Welcome to vQFA, ${'Zoë'.repeat(20)}! Your pilot ID is QFA0001`;
  const words = encodeSubject(long).split('\n ');
  assert.ok(words.length > 1 && words.every((w) => w.length <= 75 && /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(w)), 'split into legal words');
  assert.equal(words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join(''), long, 'nothing lost');
});
