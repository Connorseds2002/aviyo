// Add / edit / hide / delete pages for every section in TABLES (routes, fleet, airports, tours, events).
import { q, transaction } from '../../../core/db.js';
import { bad, html, HttpError, redirect, sqlSafe, toId } from '../../../core/lib.js';
import { need } from '../../../core/auth.js';
import { postButton, fieldInput, statusBadge } from '../../views.js';
import { TABLES, adminPage } from './sections.js';

const pages = {};

// Turns the "Add several" box into rows, one per line, in the order of t.fields. A shared field (one value typed above the
// lines, e.g. the fleet type) and a shared checkbox (e.g. hub) apply to every row. Every line is checked before anything is
// saved: one bad line (or an entry already in the list, or repeated in the box) adds nothing, and the error names the line.
async function bulkRows(t, text, form) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) bad('Write at least one line');
  if (lines.length > 200) bad('Add up to 200 at a time');
  const shared = (fld) => (fld.name === t.bulk.shared ? form[t.bulk.shared] : fld.name === t.bulk.checkbox ? Boolean(form[t.bulk.checkbox]) : undefined);
  const isShared = (fld) => fld.name === t.bulk.shared || fld.name === t.bulk.checkbox;
  const cols = t.fields.filter((fld) => !isShared(fld) && (!t.bulk.only || t.bulk.only.includes(fld.name))); // the parts of a line, in order (other fields are left blank)
  const rows = [];
  for (const [i, line] of lines.entries()) {
    // Blank parts in the middle stay (so "YSSY, , Australia" leaves the name blank and is refused); only trailing blanks go.
    const parts = line.split(t.bulk.split).map((p) => p.trim());
    while (parts.length && parts.at(-1) === '') parts.pop();
    // With `rest`, the parts from the last named field on are one field (the aircraft types), joined with commas.
    if (t.bulk.rest && parts.length > cols.length) parts.splice(cols.length - 1, parts.length, parts.slice(cols.length - 1).join(','));
    if (parts.length > cols.length) bad(`Line ${i + 1}: ${t.bulk.format}`);
    try {
      let values = t.fields.map((fld) => (isShared(fld) ? fld.check(shared(fld)) : fld.check(cols.includes(fld) ? parts[cols.indexOf(fld)] : undefined)));
      if (t.resolve) { // the same check as saving one row (e.g. Airspaces: the FIR's centre)
        const row = await t.resolve(Object.fromEntries(t.fields.map((fld, c) => [fld.name, values[c]])));
        values = t.fields.map((fld) => row[fld.name]);
      }
      rows.push(values);
    } catch (e) {
      if (e instanceof HttpError) bad(`Line ${i + 1}: ${e.message}`);
      throw e;
    }
  }
  if (t.bulk.unique) {
    const col = t.fields.findIndex((fld) => fld.name === t.bulk.unique);
    const taken = new Set((await q(`SELECT ${t.bulk.unique} AS v FROM ${t.table}`).all()).map((r) => r.v));
    rows.forEach((values, i) => {
      if (taken.has(values[col])) bad(`Line ${i + 1}: ${values[col]} is already in the list`);
      taken.add(values[col]);
    });
  }
  return rows;
}

// Fields in a row with the same group go in one box with that heading (like Route information, Flight details).
const groupsOf = (fields) => fields.reduce((gs, f) => {
  if (!gs.length || gs.at(-1).name !== (f.group ?? '')) gs.push({ name: f.group ?? '', fields: [] });
  gs.at(-1).fields.push(f);
  return gs;
}, []);

for (const [key, t] of Object.entries(TABLES)) {
  const columns = t.fields.map((f) => f.name);
  const valueFor = (f, row) => (row ? (f.edit ? f.edit(row[f.name]) : row[f.name]) : '');
  const cellFor = (f, row) => (f.show ? f.show(row[f.name]) : row[f.name] ?? '–');

  // List + form. ?edit=<id> fills the form with that row.
  pages[`GET /admin/${key}`] = async (req, res, user, f) => {
    await need(user, t.perm);
    const rows = await q(`SELECT * FROM ${t.table} ORDER BY ${t.order}`).all();
    if (t.sort) rows.sort(t.sort); // e.g. routes in flight-number order
    const editing = f.edit ? await q(`SELECT * FROM ${t.table} WHERE id = ?`).get(toId(f.edit)) : null;

    const saved = f.added && !editing ? html`<p class="muted" role="status">Saved. The form is clear for the next one.</p>` : '';
    const form = html`<section class="card"><h3>${editing ? 'Edit' : 'Add'}</h3>${saved}
<form method="post" action="/admin/${key}" class="admin-wrap">
${editing ? html`<input type="hidden" name="id" value="${editing.id}">` : ''}
${groupsOf(t.fields).map((g) => (g.name
    ? html`<fieldset class="form-group"><legend>${g.name}</legend><div class="admin-form">${g.fields.map((fld) => fieldInput(fld, valueFor(fld, editing)))}</div></fieldset>`
    : html`<div class="admin-form">${g.fields.map((fld) => fieldInput(fld, valueFor(fld, editing)))}</div>`))}
<div class="form-actions"><button>${editing ? 'Save' : 'Create'}</button>${editing ? html`<a href="/admin/${key}">Cancel</a>` : html`<button class="alt" name="again" value="1">Create &amp; create another</button>`}</div></form>
${t.extra ? await t.extra() : ''}</section>`;

    const bulk = t.bulk ? html`<section class="card"><h3>Add several</h3>
<form method="post" action="/admin/${key}/bulk" class="row">
${t.bulk.shared ? html`<label>${t.bulk.sharedLabel} <input name="${t.bulk.shared}" placeholder="${t.bulk.sharedPh}"></label>` : ''}
<label class="wide">${t.bulk.hint}<textarea name="lines" rows="6" placeholder="${t.bulk.ph}"></textarea></label>
${t.bulk.checkbox ? html`<label class="check"><input type="checkbox" name="${t.bulk.checkbox}" value="1"> ${t.bulk.checkboxLabel}</label>` : ''}
<button>Add all</button></form></section>` : '';

    const table = rows.length ? html`<div id="list" class="scroll" role="region" tabindex="0" aria-label="${key}"><table><thead><tr>
${t.fields.map((fld) => html`<th>${fld.label}</th>`)}${t.toggle ? html`<th>Status</th>` : ''}<th><span class="sr-only">Actions</span></th></tr></thead><tbody>
${rows.map((row) => html`<tr>${t.fields.map((fld) => html`<td>${cellFor(fld, row)}</td>`)}
${t.toggle ? html`<td>${statusBadge(row.active)}</td>` : ''}
<td><div class="actions"><a class="btn small alt" href="/admin/${key}?edit=${row.id}">Edit</a>
${t.toggle ? postButton(`/admin/${key}/toggle`, { id: row.id }, row.active ? 'Hide' : 'Show', 'small alt') : ''}
${postButton(`/admin/${key}/delete`, { id: row.id }, 'Delete', 'small danger', 'Delete this for good?')}</div></td></tr>`)}
</tbody></table></div>` : html`<p class="empty">Nothing here yet. Use the form above to add the first one.</p>`;

    return await adminPage(user, t.title, html`${form}${bulk}<section class="card">${table}</section>`);
  };

  // Add several rows from the "Add several" box.
  if (t.bulk) {
    pages[`POST /admin/${key}/bulk`] = async (req, res, user, f) => {
      await need(user, t.perm);
      const rows = await bulkRows(t, f.lines, f);
      await sqlSafe(async () => await transaction(async (tx) => {
        for (const values of rows) await tx(`INSERT INTO ${t.table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...values);
      }));
      await t.onChange?.();
      redirect(res, `/admin/${key}`);
    };
  }

  // Add a row, or save an edit when the form has an id.
  pages[`POST /admin/${key}`] = async (req, res, user, f) => {
    await need(user, t.perm);
    let values = t.fields.map((fld) => fld.check(f[fld.name]));
    const id = toId(f.id);
    if (t.resolve) { // a section that fills in or checks values that need a lookup (Airspaces: the FIR's centre); id: the row being edited
      const row = await t.resolve(Object.fromEntries(columns.map((c, i) => [c, values[i]])), id, user);
      values = columns.map((c) => row[c]);
    }
    if (id && t.beforeSave) await t.beforeSave(id, Object.fromEntries(columns.map((c, i) => [c, values[i]]))); // e.g. take a rank's Discord role off its pilots first
    await sqlSafe(async () => (id
      ? await q(`UPDATE ${t.table} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...values, id)
      : await q(`INSERT INTO ${t.table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...values)));
    await t.onChange?.();
    if (id) return redirect(res, `/admin/${key}`);
    // "Create": back to the list. "Create & create another": a clear form, ready for the next one.
    redirect(res, `/admin/${key}?added=1${f.again === '1' ? '' : '#list'}`);
  };

  pages[`POST /admin/${key}/delete`] = async (req, res, user, f) => {
    await need(user, t.perm);
    if (t.beforeDelete) await t.beforeDelete(toId(f.id)); // e.g. take a rank's Discord role off everyone first
    await sqlSafe(async () => await q(`DELETE FROM ${t.table} WHERE id = ?`).run(toId(f.id)));
    await t.onChange?.();
    redirect(res, `/admin/${key}`);
  };

  if (t.toggle) {
    pages[`POST /admin/${key}/toggle`] = async (req, res, user, f) => {
      await need(user, t.perm);
      await q(`UPDATE ${t.table} SET active = 1 - active WHERE id = ?`).run(toId(f.id));
      redirect(res, `/admin/${key}`);
    };
  }
}

export default pages;
