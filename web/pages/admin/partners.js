// Admin > Partners (staff with the partners permission): the organisations shown on /partners, each with a website, a short
// description, an optional discount code and an optional logo. The logo is uploaded here (MAX_LOGO_BYTES, core/partners.js).
// The other sections are in tables.js; this one has its own page because of the upload.
import { q } from '../../../core/db.js';
import { html, bad, httpUrl, redirect, sqlSafe, toId, found } from '../../../core/lib.js';
import { need } from '../../../core/auth.js';
import { MAX_LOGO_BYTES, checkLogo, setLogo, removeLogo, logoUrl, sendLogo } from '../../../core/partners.js';
import { postButton, statusBadge } from '../../views.js';
import { adminPage, checkText } from './sections.js';

const short = (v) => (v ? (v.length > 60 ? `${v.slice(0, 60)}…` : v) : '–');

// Blank = no code. Shown to members as typed, so letters keep their case; no line breaks or invisible characters.
const discountCode = (v) => {
  const s = String(v ?? '').trim();
  if (s.length > 40 || /\p{C}/u.test(s)) bad('A discount code can be at most 40 characters, with no line breaks.');
  return s || null;
};

export default {
  // List + form. ?edit=<id> fills the form with that partner.
  'GET /admin/partners': async (req, res, user, f) => {
    await need(user, 'partners');
    const rows = await q(`SELECT p.id, p.name, p.link, p.description, p.discount_code, p.active, i.updated AS logo
      FROM partners p LEFT JOIN partner_images i ON i.partner_id = p.id ORDER BY p.name`).all();
    const editing = f.edit ? rows.find((r) => r.id === toId(f.edit)) : null;

    const form = html`<section class="card"><h3>${editing ? 'Edit' : 'Add'}</h3>
<form method="post" action="/admin/partners" enctype="multipart/form-data" class="stack narrow-form">
${editing ? html`<input type="hidden" name="id" value="${editing.id}">` : ''}
<label>Name <input name="name" required maxlength="80" value="${editing?.name ?? ''}"></label>
<label>Website <input name="link" type="url" maxlength="500" placeholder="https://" value="${editing?.link ?? ''}"></label>
<label>Description <textarea name="description" rows="3" maxlength="500">${editing?.description ?? ''}</textarea></label>
<label>Discount code (optional) <input name="discount_code" maxlength="40" placeholder="CREW10" value="${editing?.discount_code ?? ''}" autocomplete="off"></label>
<label>Logo (optional) <input type="file" name="logo" accept="image/png,image/jpeg,image/webp"></label>
<p class="muted">PNG, JPEG or WebP, up to ${MAX_LOGO_BYTES / 1024} KB. It is shown on a white background, so a logo with a transparent
or white background looks best. ${editing?.logo ? 'Choosing a file replaces the current logo.' : ''}</p>
${editing?.logo ? html`<p><img class="partner-logo" src="${logoUrl(editing.id, editing.logo, true)}" alt="Current logo of ${editing.name}"></p>
<label class="check"><input type="checkbox" name="remove_logo" value="1"> <span>Remove the current logo</span></label>` : ''}
<p><button>${editing ? 'Save' : 'Add'}</button>${editing ? html` <a href="/admin/partners">Cancel</a>` : ''}</p></form></section>`;

    const table = rows.length ? html`<div class="scroll" role="region" tabindex="0" aria-label="Partners"><table><thead><tr>
<th>Logo</th><th>Name</th><th>Website</th><th>Description</th><th>Discount code</th><th>Status</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>
${rows.map((p) => html`<tr><td>${p.logo ? html`<img class="thumb" src="${logoUrl(p.id, p.logo, true)}" alt="Logo of ${p.name}">` : '–'}</td>
<td>${p.name}</td><td>${short(p.link)}</td><td>${short(p.description)}</td><td>${p.discount_code ? html`<code>${p.discount_code}</code>` : '–'}</td>
<td>${statusBadge(p.active)}</td>
<td><div class="actions"><a class="btn small alt" href="/admin/partners?edit=${p.id}">Edit</a>
${postButton('/admin/partners/toggle', { id: p.id }, p.active ? 'Hide' : 'Show', 'small alt')}
${postButton('/admin/partners/delete', { id: p.id }, 'Delete', 'small danger', 'Delete this for good?')}</div></td></tr>`)}
</tbody></table></div>` : html`<p class="empty">Nothing here yet. Use the form above to add the first one.</p>`;

    return await adminPage(user, 'Partners', html`${form}<section class="card">${table}</section>`);
  },

  // Add a partner, or save an edit when the form has an id. Everything is checked before anything is saved.
  'POST /admin/partners': async (req, res, user, f) => {
    await need(user, 'partners');
    const values = [checkText(80)(f.name), httpUrl(f.link), checkText(500, false)(f.description), discountCode(f.discount_code)];
    const logo = f.logo?.data instanceof Buffer ? checkLogo(f.logo) : null; // a file box with nothing chosen isn't sent at all
    let id = toId(f.id);
    await sqlSafe(async () => {
      if (id) found((await q('UPDATE partners SET name = ?, link = ?, description = ?, discount_code = ? WHERE id = ?').run(...values, id)).changes, 'No such partner.');
      else id = Number((await q('INSERT INTO partners (name, link, description, discount_code) VALUES (?, ?, ?, ?)').run(...values)).lastInsertRowid);
    });
    if (logo) await setLogo(id, logo);
    else if (f.remove_logo) await removeLogo(id);
    redirect(res, '/admin/partners');
  },

  'POST /admin/partners/toggle': async (req, res, user, f) => {
    await need(user, 'partners');
    await q('UPDATE partners SET active = 1 - active WHERE id = ?').run(toId(f.id));
    redirect(res, '/admin/partners');
  },

  'POST /admin/partners/delete': async (req, res, user, f) => {
    await need(user, 'partners');
    await sqlSafe(async () => await q('DELETE FROM partners WHERE id = ?').run(toId(f.id))); // its logo goes with it (partner_images cascades)
    redirect(res, '/admin/partners');
  },

  // A logo for the admin page, including a hidden partner's (visitors only get a shown partner's, at /partners/image).
  'GET /admin/partners/image': async (req, res, user, f) => {
    await need(user, 'partners');
    await sendLogo(res, toId(f.id), true);
  },
};
