// Admin > Review rules: which flights wait for staff and which are accepted straight away (rules in core/review.js).
// Built-in rules are switched on or off and given a limit. Staff can also add their own rules and delete them.
import { q } from '../../../core/db.js';
import { html, redirect, bad, num, sqlSafe, toId } from '../../../core/lib.js';
import { need } from '../../../core/auth.js';
import { RULES, CUSTOM_FIELDS, ruleSettings } from '../../../core/review.js';
import { postButton } from '../../views.js';
import { adminPage } from './sections.js';

const OP_WORDS = { '>': 'more than', '<': 'less than', '=': 'is' };
const OPS = { num: ['>', '<', '='], text: ['='] }; // text codes can only be "is"
const fieldLabel = (key) => CUSTOM_FIELDS.find((f) => f.key === key)?.label ?? key;

export default {
  'GET /admin/review': async (req, res, user) => {
    await need(user, 'pireps');
    const settings = await ruleSettings();
    const custom = await q('SELECT * FROM review_custom_rules ORDER BY id').all();
    return await adminPage(user, 'Review rules', html`<section class="card">
<p>A flight goes to the review queue if it matches a rule that's on. The percentage is the chance the rule is applied to a matching flight
(100% = always). A rule set to Reject rejects the flight straight away instead: the pilot gets the reason on Discord and can appeal with a ticket.
Flights that match nothing are accepted straight away. Manual claims are always reviewed, never rejected automatically.</p>
<p class="muted">Points: 10 per flight hour, plus 5 for a landing of 100 fpm or softer, or 2 for 250 fpm or softer. Only accepted flights count.</p>
<form method="post" action="/admin/review"><div class="scroll" role="region" tabindex="0" aria-label="Reports to review"><table>
<thead><tr><th>Rule</th><th>On</th><th>Action</th><th>Applied %</th><th>Limit</th></tr></thead><tbody>
${RULES.map((r) => { const s = settings.get(r.key); return html`<tr><td><b>${r.label}</b><br><small class="muted">${r.help}</small>
${r.key === 'airspace' ? html` <a href="/admin/airspaces">Edit airspaces</a>` : ''}</td>
<td><input type="checkbox" name="${r.key}_enabled" value="1" aria-label="${r.label} on"${s.enabled ? html` checked` : ''}></td>
<td><select name="${r.key}_action" aria-label="${r.label}: action"><option value="review">Review</option>
<option value="reject"${s.action === 'reject' ? html` selected` : ''}>Reject</option></select></td>
<td><input type="number" name="${r.key}_percent" value="${s.percent}" min="0" max="100" step="any" required aria-label="${r.label}: percent applied" style="width:6em"></td>
<td>${r.unit ? html`<input type="number" name="${r.key}_threshold" value="${s.threshold}" min="0" step="any" required aria-label="${r.label}: limit in ${r.unit}" style="width:7em"> ${r.unit}` : '–'}</td></tr>`; })}
</tbody></table></div><button>Save rules</button></form></section>

<section class="card"><h3>Your rules</h3>
<p class="muted">Each rule tests one thing about the flight. For example, "Landing rate" "more than" 300, or "Aircraft type" "is" B738. Numbers can use more than, less than or is;
codes must match exactly (type the ICAO airport code, e.g. YSSY). The rule's name is what the pilot and staff see as the reason. A rule with a matching flight
is applied at its percentage, like the built-in rules above.</p>
${custom.length ? html`<div class="scroll" role="region" tabindex="0" aria-label="Your review rules"><table>
<thead><tr><th>Name</th><th>Condition</th><th>Action</th><th>Applied %</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>
${custom.map((c) => html`<tr><td>${c.label}</td>
<td>${fieldLabel(c.field)} ${OP_WORDS[c.op] ?? c.op} ${c.value}</td>
<td>${c.action === 'reject' ? 'Reject' : 'Review'}</td><td>${c.percent}%</td>
<td>${postButton('/admin/review/custom/delete', { id: c.id }, 'Delete', 'small danger', 'Delete this rule?')}</td></tr>`)}
</tbody></table></div>` : html`<p class="empty">No rules of your own yet. Add one below.</p>`}
<form method="post" action="/admin/review/custom" class="row">
<label>Name <input name="label" required maxlength="80" placeholder="Late landing"></label>
<label>Flight field <select name="field" aria-label="Flight field">${CUSTOM_FIELDS.map((f) => html`<option value="${f.key}">${f.label}</option>`)}</select></label>
<label>Test <select name="op" aria-label="Test">${Object.entries(OP_WORDS).map(([op, words]) => html`<option value="${op}">${words}</option>`)}</select></label>
<label>Value <input name="value" required maxlength="64" placeholder="300"></label>
<label>Action <select name="action"><option value="review">Review</option><option value="reject">Reject</option></select></label>
<label>Applied % <input type="number" name="percent" value="100" min="0" max="100" step="any" required style="width:6em"></label>
<button>Add rule</button></form></section>`);
  },

  'POST /admin/review': async (req, res, user, f) => {
    await need(user, 'pireps');
    const rows = RULES.map((r) => [
      f[`${r.key}_enabled`] ? 1 : 0,
      num(f[`${r.key}_percent`], 0, 100) ?? bad(`${r.label}: the percentage must be 0 to 100.`),
      r.unit ? num(f[`${r.key}_threshold`], 0, 1e6) ?? bad(`${r.label}: enter a limit in ${r.unit}.`) : null,
      f[`${r.key}_action`] === 'reject' ? 'reject' : 'review',
      r.key,
    ]); // all checked before any is saved
    for (const row of rows) await q('UPDATE review_rules SET enabled = ?, percent = ?, threshold = ?, action = ? WHERE `key` = ?').run(...row);
    redirect(res, '/admin/review');
  },

  // Add one of your own rules. Checked in full before it is saved.
  'POST /admin/review/custom': async (req, res, user, f) => {
    await need(user, 'pireps');
    const label = String(f.label ?? '').trim().slice(0, 80) || bad('Give the rule a name.');
    const field = CUSTOM_FIELDS.find((x) => x.key === f.field) ?? bad('Pick a flight field from the list.');
    // Codes can only be "is": whatever the Test box says for them (its default is more than), they are stored as "is".
    const op = field.kind === 'text' ? '=' : OPS.num.includes(f.op) ? f.op : bad('Pick how to test the field.');
    const raw = String(f.value ?? '').trim();
    const value = field.kind === 'num'
      ? (Number.isFinite(Number(raw)) && raw !== '' ? String(Number(raw)) : bad(`Enter a number for ${field.label}.`))
      : (raw.toUpperCase().slice(0, 64) || bad(`Enter the code for ${field.label}.`));
    const percent = num(f.percent, 0, 100) ?? bad('The applied percentage must be 0 to 100.');
    const action = f.action === 'reject' ? 'reject' : 'review';
    await sqlSafe(async () => await q('INSERT INTO review_custom_rules (label, field, op, value, percent, action) VALUES (?, ?, ?, ?, ?, ?)')
      .run(label, field.key, op, value, percent, action));
    redirect(res, '/admin/review');
  },

  'POST /admin/review/custom/delete': async (req, res, user, f) => {
    await need(user, 'pireps');
    await q('DELETE FROM review_custom_rules WHERE id = ?').run(toId(f.id));
    redirect(res, '/admin/review');
  },
};
