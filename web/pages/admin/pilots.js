// Staff tools for pilot accounts: search, edit profile, suspend, email a password reset, turn off 2FA, staff permissions.
// Staff never set passwords or 2FA for anyone: they can only send a reset link or clear someone else's 2FA.
import { PERMS } from '../../../core/config.js';
import { isExec, isOwner } from '../../../core/staff.js';
import { q } from '../../../core/db.js';
import { html, redirect, HttpError, bad, found, networkId, toId } from '../../../core/lib.js';
import { permsOf, need, sendPasswordReset, endAppLogins } from '../../../core/auth.js';
import { reportTable, postButton } from '../../views.js';
import { adminPage, checkText } from './sections.js';
import { syncPilot } from '../../../core/external.js';
import { pilotId, totalsOf, rankOf, round1 } from '../../../core/data.js';

const findPilot = async (id) => found(await q('SELECT * FROM users WHERE id = ?').get(toId(id)), 'Pilot not found');

// Only full admins see this part: staff permissions for someone else.
const permissionsFieldset = (pilot) => {
  const manual = new Set((pilot.perms || '').split(','));
  return html`<fieldset><legend>Staff permissions</legend>
<label class="check"><input type="checkbox" name="admin" value="1"${pilot.admin ? html` checked` : ''}>
 Full admin (all permissions, can manage staff; only the owner can change this)</label>
${PERMS.filter((p) => p !== 'pireps').map((p) => html`<label class="check"><input type="checkbox" name="perm_${p}" value="1"${manual.has(p) ? html` checked` : ''}> ${p}</label>`)}
<p class="muted">Staff access is set here and in Staff structure only: Discord roles never grant it.</p>
<p class="muted">Reviewing flights isn't a permission here: it comes with a Flight Operations position (<a href="/admin/staff">Staff structure</a>).</p></fieldset>`;
};

// TEMPORARY, for testing: full admins set a pilot's Discord nickname style here. To be removed: then only the pilot chooses (Profile).
const tempNickField = (pilot) => html`<fieldset><legend>Discord nickname (temporary, for testing)</legend>
<label>Style <select name="discord_nick">${[['', 'Default (site setting)'], ['full', 'Name and pilot ID'], ['first', 'First name and pilot ID'], ['staff', 'First name and staff position']]
    .map(([v, l]) => html`<option value="${v}"${(pilot.discord_nick ?? '') === v ? html` selected` : ''}>${l}</option>`)}</select></label></fieldset>`;

// Otherwise a staffer could suspend, demote or clear the 2FA of someone above them and lock them out. The owner may edit anyone.
// Everyone else: never the owner, a full admin, the CEO or the DCEO; staff only if they're a full admin; and someone holding a
// position only from a position above it (a smaller level number), as in Staff structure.
const topLevel = async (id) => (await q('SELECT MIN(level) l FROM staff_positions WHERE user_id = ?').get(id)).l;
async function canEdit(user, pilot) {
  if (isOwner(user) || pilot.id === user.id) return;
  if (isOwner(pilot)) throw new HttpError(403, "Only the owner can change the owner's account.");
  if (pilot.admin || await isExec(pilot)) throw new HttpError(403, 'Only the owner can change a full admin, the CEO or the DCEO.');
  if (!user.admin && (await permsOf(pilot)).size) throw new HttpError(403, 'Only admins can edit staff accounts.');
  const theirs = await topLevel(pilot.id);
  if (theirs != null) { const mine = await topLevel(user.id); if (mine == null || theirs <= mine) throw new HttpError(403, 'You can only change staff below your own position.'); }
}

export default {
  'POST /admin/user/reset': async (req, res, user, f) => {
    await need(user, 'users');
    const pilot = await findPilot(f.id);
    await canEdit(user, pilot);
    if (pilot.id === user.id) bad('Use "Forgot password" on the login page for your own account.');
    await sendPasswordReset(pilot);
    redirect(res, `/admin/user?id=${pilot.id}`);
  },

  'GET /admin/users': async (req, res, user, f) => {
    await need(user, 'users');
    const search = `%${String(f.q || '').trim()}%`;
    const byId = Number(/^\s*[A-Z]*0*(\d{1,9})\s*$/i.exec(f.q || '')?.[1] ?? 0); // "QFA0007", "qfa7" or "7"
    const pilots = await q(`SELECT * FROM users WHERE id = ? OR name LIKE ? OR email LIKE ? OR vatsim LIKE ? OR ivao LIKE ?
                      ORDER BY id LIMIT 200`).all(byId, search, search, search, search);
    const withPerms = await Promise.all(pilots.map(async (p) => ({ p, perms: await permsOf(p) })));
    return await adminPage(user, 'Pilots', html`<form method="get" action="/admin/users" class="row">
<label>Search <input name="q" value="${f.q}" placeholder="Pilot ID, name, email, CID or VID"></label><button>Search</button></form>
<section class="card"><div class="scroll" role="region" tabindex="0" aria-label="Pilots"><table><thead><tr>
<th>Pilot ID</th><th>Name</th><th>Email</th><th>Discord</th><th>VATSIM</th><th>IVAO</th><th>Staff</th><th>Status</th><th></th></tr></thead><tbody>
${withPerms.map(({ p, perms }) => html`<tr><td>${pilotId(p)}</td><td>${p.name}</td><td>${p.email}</td><td>${p.discord_id ? 'linked' : '–'}</td><td>${p.vatsim ?? '–'}</td><td>${p.ivao ?? '–'}</td>
<td>${p.admin ? 'admin' : [...perms].join(', ') || '–'}</td><td>${p.suspended ? 'suspended' : 'active'}</td>
<td><a class="btn small alt" href="/admin/user?id=${p.id}">Edit</a></td></tr>`)}</tbody></table></div></section>`);
  },

  'GET /admin/user': async (req, res, user, f) => {
    await need(user, 'users');
    const pilot = await findPilot(f.id);
    const isSelf = pilot.id === user.id;
    const pireps = await q('SELECT * FROM pireps WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(pilot.id);
    const totals = await totalsOf(pilot.id);
    const transfer = await q("SELECT approved_hours, approved_points FROM transfers WHERE user_id = ? AND status = 'approved'").get(pilot.id);
    return await adminPage(user, `Edit ${pilot.name}`, html`<section class="card"><p>Pilot ID <b>${pilotId(pilot)}</b> · Rank ${(await rankOf(totals)).rank?.name ?? 'none'}
· ${round1(totals.hours)} hours · ${totals.points} points${transfer ? html` (incl. ${transfer.approved_hours} h / ${transfer.approved_points} pts from <a href="/admin/transfers">vAMSYS</a>)` : ''} · Discord ${pilot.discord_id ? 'linked' : 'not linked'}</p>
${isSelf ? html`<p class="muted">This is your own account. Staff can't change their own details in the admin panel: use your <a href="/dashboard">dashboard</a>, like any pilot.</p>
<p>Name: <b>${pilot.name}</b> · VATSIM CID: ${pilot.vatsim || 'none'} · IVAO VID: ${pilot.ivao || 'none'} · SimBrief: ${pilot.simbrief || 'none'}</p></section>`
: html`<form method="post" action="/admin/user" class="stack">
<input type="hidden" name="id" value="${pilot.id}">
<label>Name <input name="name" value="${pilot.name}" required maxlength="60"></label>
<p>Email: ${pilot.email} <span class="muted">(only the pilot can change it, from their dashboard${isSelf ? html`: <a href="/dashboard">yours is there</a>` : ''})</span></p>
<label>VATSIM CID <input name="vatsim" value="${pilot.vatsim}" inputmode="numeric"></label>
<label>IVAO VID <input name="ivao" value="${pilot.ivao}" inputmode="numeric"></label>
<label>SimBrief username <input name="simbrief" value="${pilot.simbrief}"></label>
${!isSelf && (pilot.totp_secret || await q('SELECT 1 FROM passkeys WHERE user_id = ?').get(pilot.id)) ? html`<label class="check"><input type="checkbox" name="reset_2fa" value="1">
 Turn off 2FA and remove their passkeys (they lost their phone; staff must set it up again at next login)</label>` : ''}
${isSelf ? '' : html`<label class="check"><input type="checkbox" name="suspended" value="1"${pilot.suspended ? html` checked` : ''}>
 Suspended (cannot log in or use ACARS)</label>`}
${user.admin && !isSelf ? html`${permissionsFieldset(pilot)}${tempNickField(pilot)}` : ''}
<button>Save pilot</button></form></section>`}
${isSelf ? '' : html`<section class="card"><h3>Password</h3><p>Emails ${pilot.email} a link to choose a new password themselves.</p>
${postButton('/admin/user/reset', { id: pilot.id }, 'Send password reset email', 'alt')}</section>`}
<section class="card"><h3>Recent PIREPs</h3>${pireps.length ? await reportTable(pireps, false, undefined, false, '/admin/pirep') : html`<p class="muted">None.</p>`}</section>`);
  },

  'POST /admin/user': async (req, res, user, f) => {
    await need(user, 'users');
    const pilot = await findPilot(f.id);
    const isSelf = pilot.id === user.id;
    if (isSelf) bad("You can't change your own account in the admin panel. Use your dashboard, like any pilot.");
    await canEdit(user, pilot);

    // Emails change only from the pilot's own dashboard, which asks for the current password (or a fresh Discord/Google login):
    // staff changing someone's email and then sending a reset link would be a takeover, and a staff member's own email
    // changed here would skip that check, so a stolen staff session could take the account over the same way.
    const suspended = !isSelf && f.suspended ? 1 : 0;
    const simbrief = String(f.simbrief || '').trim().slice(0, 40) || null;

    await q('UPDATE users SET name = ?, vatsim = ?, ivao = ?, simbrief = ?, suspended = ? WHERE id = ?')
      .run(checkText(60)(f.name), networkId(f.vatsim), networkId(f.ivao), simbrief, suspended, pilot.id);
    if (user.admin && !isSelf) {
      const perms = PERMS.filter((p) => f[`perm_${p}`]).join(',') || null;
      await q('UPDATE users SET perms = ? WHERE id = ?').run(perms, pilot.id);
      // Making someone a full admin (whom only the owner can then change): owner only
      if (isOwner(user)) await q('UPDATE users SET admin = ? WHERE id = ?').run(f.admin ? 1 : 0, pilot.id);
      // TEMPORARY (tempNickField): the nickname style; syncPilot below applies it
      if ('discord_nick' in f) await q('UPDATE users SET discord_nick = ? WHERE id = ?').run(['full', 'first', 'staff'].includes(f.discord_nick) ? f.discord_nick : null, pilot.id);
    }
    const reset2fa = f.reset_2fa && !isSelf;
    if (reset2fa) {
      await q('UPDATE users SET totp_secret = NULL, totp_last = NULL WHERE id = ?').run(pilot.id);
      await q('DELETE FROM passkeys WHERE user_id = ?').run(pilot.id); // the lost phone may hold one
    }
    if (suspended || reset2fa) { await q('DELETE FROM sessions WHERE user_id = ?').run(pilot.id); await endAppLogins(pilot.id); } // log them out everywhere, ACARS apps too
    await syncPilot(pilot.id); // suspended: Pilot role removed; name: new nickname
    redirect(res, `/admin/user?id=${pilot.id}`);
  },
};
