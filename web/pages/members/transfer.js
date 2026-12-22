// Bringing hours and points over from vAMSYS. There is no bulk import: vQFA may not export pilots' personal data from
// vAMSYS, so each pilot signs up as normal and asks for their own hours and points here, with a screenshot as proof.
// Staff check it at Admin > Transfers (web/pages/admin/transfers.js): approve (they may correct the numbers), ask the pilot
// to change something, or reject. The account works as normal the whole time; approved numbers count towards rank (totalsOf).
import { VA_NAME } from '../../../core/brand.js';
import { DISCORD, PREFIX } from '../../../core/config.js';
import { q, transaction } from '../../../core/db.js';
import { html, bad, num, httpUrl, when } from '../../../core/lib.js';
import { postWebhook } from '../../../core/external.js';
import { logError } from '../../../core/errors.js';
import { pilotId } from '../../../core/data.js';
import { transferRequested } from '../../../core/messages.js';

export const MAX_HOURS = 100000, MAX_POINTS = 10000000;

// The pilot's latest request, or null. Only one can be approved, ever.
export const latestTransfer = async (userId, run = q) => await run('SELECT * FROM transfers WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId) ?? null;

// Checks the form and saves it: a new request, or the one staff sent back for changes, which goes back to pending.
// Throws a 400 with a message for the pilot, and then nothing is saved.
export async function saveTransfer(user, f) {
  const hours = num(f.hours, 0, MAX_HOURS), points = f.points === '' || f.points == null ? 0 : num(f.points, 0, MAX_POINTS);
  if (hours === null) bad(`Enter your vAMSYS hours, 0 to ${MAX_HOURS}.`);
  if (points === null) bad('Enter your vAMSYS points, or 0.');
  if (!hours && !points) bad('Enter the hours or points you had on vAMSYS.');
  const proof = httpUrl(f.proof) ?? bad('Add a link to a screenshot of your vAMSYS profile showing your hours and points.');
  const oldId = String(f.old_id || '').trim().slice(0, 20) || null;
  const note = String(f.note || '').trim().slice(0, 500) || null;
  const t = { hours: Math.round(hours * 10) / 10, points: Math.round(points), proof, old_id: oldId, note };
  await transaction(async (tx) => { // requests sent at once take turns, so only one is saved
    await tx('SELECT id FROM users WHERE id = ? FOR UPDATE').get(user.id);
    const last = await latestTransfer(user.id, tx);
    if (last?.status === 'approved') bad('Your vAMSYS hours were already transferred.');
    if (last?.status === 'pending') bad('Your request is already waiting for staff. You can change it if they ask you to.');
    if (last?.status === 'changes') {
      await tx(`UPDATE transfers SET hours = ?, points = ?, proof = ?, old_id = ?, note = ?, status = 'pending', created = ?
         WHERE id = ? AND status = 'changes'`).run(t.hours, t.points, t.proof, t.old_id, t.note, Date.now(), last.id);
    } else {
      await tx('INSERT INTO transfers (user_id, hours, points, proof, old_id, note, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(user.id, t.hours, t.points, t.proof, t.old_id, t.note, Date.now());
    }
  });
  if (DISCORD.staffWebhook) {
    postWebhook(DISCORD.staffWebhook, transferRequested(t, `${user.name} (${pilotId(user)})`)).catch(async (e) => await logError(e, 'transfer request staff alert', user.id));
  }
}

const form = (typed = {}, error = '', button = 'Send for review') => html`${error ? html`<p class="error" role="alert">${error}</p>` : ''}
<form method="post" action="/transfer" class="row">
<label>vAMSYS hours <input name="hours" type="number" min="0" max="${MAX_HOURS}" step="0.1" required value="${typed.hours ?? ''}"></label>
<label>vAMSYS points <input name="points" type="number" min="0" max="${MAX_POINTS}" step="1" value="${typed.points ?? ''}" placeholder="0"></label>
<label>Old vAMSYS pilot ID <input name="old_id" maxlength="20" placeholder="${PREFIX}0123" value="${typed.old_id ?? ''}"></label>
<label class="wide">Screenshot of your vAMSYS profile (link) <input name="proof" type="url" required placeholder="https://" value="${typed.proof ?? ''}"></label>
<label class="wide">Note to staff (optional) <input name="note" maxlength="500" value="${typed.note ?? ''}"></label>
<button>${button}</button></form>`;

// Dashboard card. `typed` and `error` come back when a send didn't go through.
export async function transferSection(user, typed = null, error = '') {
  const t = await latestTransfer(user.id);
  const asked = t && html`${t.hours} hours and ${t.points} points, sent ${when(t.created)}`;
  const staffNote = t?.staff_note ? html`<p><b>From staff:</b> ${t.staff_note}</p>` : '';
  let body;
  if (!t) {
    body = html`<details${error ? html` open` : ''}><summary>Flew with ${VA_NAME} on vAMSYS? Bring your hours and points over</summary>
<p>Tell us what your vAMSYS profile showed and link a screenshot of it (for example on Discord or Imgur). Staff check it, then the
hours and points are added to your record and count towards your rank. You can fly as normal while you wait.</p>
${form(typed ?? {}, error)}</details>`;
  } else if (t.status === 'pending') {
    body = html`<p><span class="st-pending">Waiting for staff</span> You asked for ${asked}. You'll get a message when it's checked.</p>`;
  } else if (t.status === 'approved') {
    body = html`<p><span class="st-accepted">Approved</span> ${t.approved_hours} hours and ${t.approved_points} points from vAMSYS are on your record
(you asked for ${t.hours} hours and ${t.points} points).</p>${staffNote}`;
  } else if (t.status === 'changes') {
    body = html`<p><span class="st-pending">Needs a change</span> Staff looked at your request (${asked}) and need something fixed:</p>${staffNote}
<p>Change it below and send it again.</p>${form(typed ?? t, error, 'Send again')}`;
  } else {
    body = html`<p><span class="st-rejected">Not approved</span> Your request (${asked}) wasn't approved.</p>${staffNote}
<details${error ? html` open` : ''}><summary>Send a new request</summary>${form(typed ?? {}, error)}</details>`;
  }
  return html`<section class="card"><h2>Hours from vAMSYS</h2>${body}</section>`;
}
