// Admin > Pilot messages: what pilots sent from vQFA ACARS during a flight (go-around, diversion, maintenance...), and the reply
// that goes back to them. Flight Operations (and full admins) only, like the review rules.
import { VA_NAME } from '../../../core/brand.js';
import { html, redirect, toId, when } from '../../../core/lib.js';
import { need } from '../../../core/auth.js';
import { pilotId } from '../../../core/data.js';
import { staffMessages, replyToMessage } from '../../../core/flight-messages.js';
import { adminPage } from './sections.js';

export default {
  'GET /admin/messages': async (req, res, user) => {
    await need(user, 'pireps');
    const rows = await staffMessages();
    return await adminPage(user, 'Pilot messages', html`<section class="card">
<p>Messages pilots sent from ${VA_NAME} ACARS during a flight. Your reply shows in the app and on the pilot's dashboard. Each new message is also posted to the staff channel on Discord, if that's set up.</p>
${rows.length ? html`<div class="scroll" role="region" tabindex="0" aria-label="Pilot messages"><table>
<thead><tr><th>Sent</th><th>Pilot</th><th>Flight</th><th>About</th><th>Message</th><th>Reply</th></tr></thead><tbody>
${rows.map((m) => html`<tr><td>${when(m.created)}</td>
<td>${m.name}<br><small class="muted">${pilotId({ id: m.user_id })}</small></td>
<td>${m.dep} → ${m.arr}${m.pirep_id ? html`<br><small>PIREP #${m.pirep_id}</small>` : html`<br><small class="muted">${m.closed ? 'Flight not filed' : 'Not filed yet'}</small>`}</td>
<td>${m.label}</td><td>${m.body}</td>
<td><form method="post" action="/admin/messages/reply">
<input type="hidden" name="id" value="${m.id}">
<label>Reply to ${m.name}<br><textarea name="reply" maxlength="500" rows="2" required>${m.staff_reply ?? ''}</textarea></label>
<button class="small">${m.staff_reply ? 'Change reply' : 'Send reply'}</button></form>${m.replied ? html`<small class="muted">Replied ${when(m.replied)}</small>` : ''}</td></tr>`)}
</tbody></table></div>` : html`<p class="muted">No messages from pilots yet.</p>`}</section>`);
  },

  'POST /admin/messages/reply': async (req, res, user, f) => {
    await need(user, 'pireps');
    await replyToMessage(toId(f.id), user, f.reply);
    redirect(res, '/admin/messages');
  },
};
