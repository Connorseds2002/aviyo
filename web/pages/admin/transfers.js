// Admin > Transfers: pilots' requests to bring their hours and points over from vAMSYS (see web/pages/members/transfer.js).
// Staff with the "users" permission approve (and may correct the numbers), ask the pilot to change something, or reject.
// The pilot is told on their dashboard, by Discord DM if linked, and by email. Nobody reviews their own request.
import { VA_NAME } from '../../../core/brand.js';
import { DISCORD } from '../../../core/config.js';
import { q } from '../../../core/db.js';
import { html, redirect, bad, num, toId, when, isEmail } from '../../../core/lib.js';
import { need } from '../../../core/auth.js';
import { sendDiscordDm, syncRank } from '../../../core/external.js';
import { sendMail } from '../../../core/mail.js';
import { logError } from '../../../core/errors.js';
import { pilotId } from '../../../core/data.js';
import { transferReviewed } from '../../../core/messages.js';
import { transferEmail } from '../../../core/emails.js';
import { MAX_HOURS, MAX_POINTS } from '../members/transfer.js';
import { adminPage } from './sections.js';

// Discord DM (if linked) and email. Failures only go to the error log: the review itself is already saved.
// `revoked`: an approved transfer was taken back, so the message says the hours and points were removed.
async function tellPilot(transferId, revoked = false) {
  const t = { ...await q('SELECT t.*, u.discord_id, u.email, u.email_verified, u.name FROM transfers t JOIN users u ON u.id = t.user_id WHERE t.id = ?').get(transferId), revoked };
  if (t.discord_id && DISCORD.botToken) sendDiscordDm(t.discord_id, transferReviewed(t)).catch(async (e) => await logError(e, 'transfer review DM', t.user_id));
  if (t.email_verified && isEmail(t.email)) {
    const { subject, text, html: designed } = transferEmail(t);
    sendMail(t.email, subject, text, designed).catch(async (e) => await logError(e, 'transfer review email', t.user_id));
  }
}

const link = (url) => html`<a href="${url}" target="_blank" rel="noopener noreferrer">screenshot</a>`;

const pendingRow = (t, user) => html`<li><div>
<p><a href="/admin/user?id=${t.user_id}"><b>${t.name}</b></a> (${pilotId({ id: t.user_id })}) · vAMSYS ID ${t.old_id ?? '–'} · sent ${when(t.created)}</p>
<p>Asks for <b>${t.hours} hours</b> and <b>${t.points} points</b> · ${link(t.proof)}${t.note ? html` · "${t.note}"` : ''}</p>
${t.user_id === user.id ? html`<p class="muted">Your own request: another staff member reviews it.</p>` : html`<form method="post" action="/admin/transfers" class="row">
<input type="hidden" name="id" value="${t.id}">
<label>Hours to add <input name="hours" type="number" min="0" max="${MAX_HOURS}" step="0.1" value="${t.hours}" style="width:8em"></label>
<label>Points to add <input name="points" type="number" min="0" max="${MAX_POINTS}" step="1" value="${t.points}" style="width:8em"></label>
<label class="wide">Note to the pilot (needed to ask for a change or reject) <input name="note" maxlength="500"></label>
<button name="action" value="approve">Approve</button>
<button name="action" value="changes" class="alt">Ask for a change</button>
<button name="action" value="reject" class="alt">Reject</button></form>`}</div></li>`;

const STATUS = { approved: 'Approved', changes: 'Sent back for a change', rejected: 'Rejected' };
const doneRow = (t, user) => html`<li><div>
<p><a href="/admin/user?id=${t.user_id}"><b>${t.name}</b></a> (${pilotId({ id: t.user_id })}) · <span class="st-${t.status === 'approved' ? 'accepted' : t.status === 'rejected' ? 'rejected' : 'pending'}">${STATUS[t.status]}</span>
${t.reviewed ? html` ${when(t.reviewed)}` : ''}${t.reviewer ? html` by ${t.reviewer}` : ''}</p>
<p>Asked ${t.hours} h / ${t.points} pts${t.status === 'approved' ? html` · added ${t.approved_hours} h / ${t.approved_points} pts` : ''} · ${link(t.proof)}
${t.staff_note ? html` · note: "${t.staff_note}"` : ''}</p>
${t.status === 'approved' && t.user_id !== user.id ? html`<details><summary>Take this transfer back</summary>
<form method="post" action="/admin/transfers" class="row" data-confirm="Remove these hours and points from the pilot's record?"><input type="hidden" name="id" value="${t.id}">
<label class="wide">Reason, sent to the pilot <input name="note" required maxlength="500"></label>
<button name="action" value="reject" class="alt">Take back</button></form></details>` : ''}
</div></li>`;

export default {
  'GET /admin/transfers': async (req, res, user) => {
    await need(user, 'users');
    const rows = async (where, order, limit = '') => await q(`SELECT t.*, u.name, r.name reviewer FROM transfers t JOIN users u ON u.id = t.user_id
      LEFT JOIN users r ON r.id = t.reviewed_by WHERE ${where} ORDER BY ${order} ${limit}`).all();
    const pending = await rows("t.status = 'pending'", 't.id');
    const done = await rows("t.status != 'pending'", 't.reviewed DESC, t.id DESC', 'LIMIT 50');
    return await adminPage(user, 'vAMSYS transfers', html`<section class="card">
<p>Pilots who flew with ${VA_NAME} on vAMSYS ask here for their hours and points, with a screenshot of their vAMSYS profile.
Check the screenshot, then approve (correct the numbers first if needed), ask them to change something, or reject.
They're told on their dashboard, by Discord DM and by email. Approved hours and points count towards their rank straight away.</p>
<h3>Waiting (${pending.length})</h3>
${pending.length ? html`<ul class="list">${pending.map((t) => pendingRow(t, user))}</ul>` : html`<p class="muted">Nothing to review.</p>`}</section>
<section class="card"><h3>Reviewed recently</h3>
${done.length ? html`<ul class="list">${done.map((t) => doneRow(t, user))}</ul>` : html`<p class="muted">None yet.</p>`}</section>`);
  },

  'POST /admin/transfers': async (req, res, user, f) => {
    await need(user, 'users');
    const id = toId(f.id) ?? bad('Bad request');
    const wasApproved = (await q('SELECT status FROM transfers WHERE id = ?').get(id))?.status === 'approved';
    const note = String(f.note || '').trim().slice(0, 500) || null;
    const now = Date.now();
    let done;
    if (f.action === 'approve') {
      const hours = num(f.hours, 0, MAX_HOURS), points = num(f.points, 0, MAX_POINTS);
      if (hours === null || points === null) bad(`Hours must be 0 to ${MAX_HOURS} and points 0 to ${MAX_POINTS}.`);
      done = (await q(`UPDATE transfers SET status = 'approved', approved_hours = ?, approved_points = ?, staff_note = ?, reviewed_by = ?, reviewed = ?
                WHERE id = ? AND status = 'pending' AND user_id != ?`)
        .run(Math.round(hours * 10) / 10, Math.round(points), note, user.id, now, id, user.id)).changes;
    } else if (f.action === 'changes' || f.action === 'reject') {
      if (!note) bad(f.action === 'changes' ? 'Tell the pilot what to change.' : 'Give the pilot a reason.');
      // Rejecting also works on an approved transfer: that takes the hours and points back off their record.
      done = (await q(`UPDATE transfers SET status = ?, staff_note = ?, reviewed_by = ?, reviewed = ?
                WHERE id = ? AND status IN (${f.action === 'reject' ? "'pending', 'approved'" : "'pending'"}) AND user_id != ?`)
        .run(f.action === 'reject' ? 'rejected' : 'changes', note, user.id, now, id, user.id)).changes;
    } else bad('Bad action');
    if (!done) bad("This request was already reviewed, or it's your own (another staff member must review it).");
    await tellPilot(id, wasApproved && f.action === 'reject');
    await syncRank((await q('SELECT user_id FROM transfers WHERE id = ?').get(id)).user_id);
    redirect(res, '/admin/transfers');
  },
};
